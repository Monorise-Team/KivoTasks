/**
 * Testy zadania w tle cykli (`cycles-job.ts`) na prawdziwym PostgreSQL z RLS:
 * scenariusz zespołu MAG (zamknięcie 2 z 3, przeniesienie niedokończonego zadania z wpisem systemowym
 * bez wpisów w skrzynce), pominięte okresy, idempotentność, awaria Core i izolacja firm.
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`).
 */
import type { Authenticated, Session } from "@monorise-team/auth/next";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { setTransactionOrganization } from "@kivotasks/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as cycleByIdRoute from "@/app/api/v1/cycles/[cycleId]/route";
import * as inboxRoute from "@/app/api/v1/inbox/route";
import * as issueActivityRoute from "@/app/api/v1/issues/[issueId]/activity/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as teamCycleSettingsRoute from "@/app/api/v1/teams/[teamId]/cycle-settings/route";
import * as teamCyclesRoute from "@/app/api/v1/teams/[teamId]/cycles/route";
import * as statesRoute from "@/app/api/v1/teams/[teamId]/states/route";
import * as teamsRoute from "@/app/api/v1/teams/route";
import { getAuth } from "@/server/auth";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryNamesCache } from "@/server/core-directory";
import {
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { runCyclesJobOnce } from "@/server/cycles-job";
import { getDb } from "@/server/db";
import {
  invalidateOrganizationTimeZoneCache,
  setCyclesNowForTests,
  setOrganizationTimeZoneCoreForTests,
  type OrganizationTimeZoneCoreClient,
} from "@/server/organization-time-zone";
import { invalidatePermissionCache } from "@/server/permissions";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.cycles-job.test";
const CLIENT_ID = "kivotasks-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
type TestEnvelope = { data: any; meta: any; error: any };

function call<P>(
  handler: (request: NextRequest, context: { params: Promise<P> }) => Promise<Response>,
  path: string,
  init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {},
  params = {} as P,
) {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { host: "kivo.localhost:3500", ...init.headers };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.token) {
    headers.authorization = `Bearer ${init.token}`;
  } else if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers.origin ??= API;
  }
  const request = new NextRequest(`${BASE}${path}`, {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return handler(request, { params: Promise.resolve(params) }).then(async (response) => ({
    status: response.status,
    body:
      response.status === 204
        ? ({ data: null, meta: null, error: null } as TestEnvelope)
        : ((await response.json()) as TestEnvelope),
  }));
}

let fakeCore: FakeCore;
let createdOrgIds: string[] = [];
let currentNow: Date;
const orgTimeZones = new Map<string, string | Error>();

const stubTimeZoneCore: OrganizationTimeZoneCoreClient = {
  async getProductDirectoryOrganization({ query }) {
    const configured = orgTimeZones.get(query.organizationId) ?? "Europe/Warsaw";
    if (configured instanceof Error) {
      throw configured;
    }
    return {
      id: query.organizationId,
      name: "Firma testowa",
      status: "ACTIVE",
      timeZone: configured,
      defaultWorkSchedule: { 1: 8, 2: 8, 3: 8, 4: 8, 5: 8 },
    };
  },
};

async function cleanupOrganization(organizationId: string): Promise<void> {
  const db = getDb();
  await db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    await tx.$executeRaw`DELETE FROM "public"."issue_attachments"`;
    await tx.$executeRaw`DELETE FROM "public"."inbox_items"`;
    await tx.$executeRaw`DELETE FROM "public"."comment_reactions"`;
    await tx.$executeRaw`DELETE FROM "public"."comment_mentions"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_comments"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_events"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"`;
    await tx.issueRelation.deleteMany({});
    await tx.issueLabel.deleteMany({});
    await tx.issue.updateMany({ where: { parentId: { not: null } }, data: { parentId: null } });
    await tx.issue.deleteMany({});
    await tx.cycle.deleteMany({});
    await tx.label.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  await db.cycleOrganization.deleteMany({ where: { organizationId } });
}

async function setupSession(org: FakeOrganizationBuilder, employee: CreatedEmployeeWithAccount) {
  const coreToken = await org.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: org.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-cycles-job-test",
    authzRevision: employee.account.authzRevision,
    methods: [],
    mfa: false,
    clientId: CLIENT_ID,
    scopes: ["openid", "profile", "email", "offline_access"],
    expiresAt: new Date(currentNow.getTime() + 5 * 60_000),
  };
  const session: Session = {
    context,
    mfa: false,
    profile: { email: employee.account.email, name: `${employee.firstName} ${employee.lastName}` },
    expiresAt: new Date(currentNow.getTime() + 30 * 24 * 60 * 60_000),
    accessToken: async () => coreToken,
    setCookies: [],
  };
  const authenticated: Authenticated = { context, via: "session", session, setCookies: [] };
  const spy = vi.spyOn(getAuth(), "authenticate").mockResolvedValue(authenticated);
  return () => spy.mockRestore();
}

async function createOrgWithTeam(name: string, domain: string, teamKey: string) {
  const org = fakeCore.organization({ name, domain });
  org.grantEntitlement("kivotasks");
  createdOrgIds.push(org.id);

  const unitId = org.addUnit({ name: "Magazyn", type: "TEAM" }).id;
  const memberRoleId = org.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
  }).id;
  const owner = org.addEmployee({ firstName: "Ola", lastName: "Właścicielka", isOwner: true, unitIds: [unitId] });
  const anna = org.addEmployee({ firstName: "Anna", lastName: "Nowak", products: ["kivotasks"], unitIds: [unitId] });
  org.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId } });

  const restore = await setupSession(org, owner);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId, key: teamKey } });
  restore();

  const ownerToken = await org.signUserToken(owner.accountId, { audience: API });
  const annaToken = await org.signUserToken(anna.accountId, { audience: API });
  return { org, unitId, owner, anna, ownerToken, annaToken };
}

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "kivotasks",
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        scopes: [
          CORE_PERMISSIONS_REGISTER_SCOPE,
          CORE_PERMISSIONS_READ_SCOPE,
          CORE_DIRECTORY_READ_SCOPE,
          CORE_EVENTS_READ_SCOPE,
          CORE_NOTIFICATIONS_SEND_SCOPE,
          CORE_EVENTS_PUBLISH_SCOPE,
        ],
      },
    ],
  });
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  process.env.KIVOTASKS_APP_URL = "http://kivotasks.localhost:3500";
  delete process.env.KIVOTASKS_CORE_JWKS;
});

beforeEach(() => {
  fakeCore.reset();
  setCoreRetryForTests(false);
  invalidatePermissionCache();
  invalidateDirectoryNamesCache();
  invalidateOrganizationTimeZoneCache();
  resetMachineCoreTokenCache();
  createdOrgIds = [];
  orgTimeZones.clear();

  currentNow = new Date("2026-12-07T09:00:00.000Z");
  setCyclesNowForTests(() => currentNow);
  setOrganizationTimeZoneCoreForTests(stubTimeZoneCore);
  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));
});

afterEach(async () => {
  for (const orgId of createdOrgIds) {
    await cleanupOrganization(orgId);
  }
  setCyclesNowForTests(null);
  setOrganizationTimeZoneCoreForTests(null);
  invalidateOrganizationTimeZoneCache();
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("zadanie w tle cykli (runCyclesJobOnce)", () => {
  it("scenariusz zespołu MAG: zamyka cykl 1 z wynikiem 2 z 3, przenosi 3. zadanie do cyklu 2 z wpisem systemowym bez skrzynki i jest idempotentne", async () => {
    const { org, unitId, anna, ownerToken, annaToken } = await createOrgWithTeam("Acme", "acme.test", "MAG");
    orgTimeZones.set(org.id, "Europe/Warsaw");

    // Poniedziałek 2026-12-07: włączenie cykli 2-tygodniowych od poniedziałku
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitId },
    );

    const activeBefore = (
      await call(teamCyclesRoute.GET, `/teams/${unitId}/cycles?status=active`, { token: annaToken }, { teamId: unitId })
    ).body.data as { id: string; number: number; startsOn: string; endsOn: string }[];
    expect(activeBefore.map((c) => [c.number, c.startsOn, c.endsOn])).toEqual([
      [1, "2026-12-07", "2026-12-20"],
      [2, "2026-12-21", "2027-01-03"],
      [3, "2027-01-04", "2027-01-17"],
    ]);
    const cycle1 = activeBefore[0]!;
    const cycle2 = activeBefore[1]!;

    const states = (await call(statesRoute.GET, `/teams/${unitId}/states`, { token: annaToken }, { teamId: unitId }))
      .body.data.states as { id: string; category: string }[];
    const doneState = states.find((s) => s.category === "COMPLETED")!;

    // Anna wpisuje 3 zadania do Cyklu 1 i kończy 2 z nich do 20.12
    const i1 = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: {
          teamId: unitId,
          title: "Zadanie 1",
          cycleId: cycle1.id,
          stateId: doneState.id,
          assigneeAccountId: anna.accountId,
        },
        token: annaToken,
      })
    ).body.data;
    const i2 = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: {
          teamId: unitId,
          title: "Zadanie 2",
          cycleId: cycle1.id,
          stateId: doneState.id,
          assigneeAccountId: anna.accountId,
        },
        token: annaToken,
      })
    ).body.data;
    const i3 = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: {
          teamId: unitId,
          title: "Zadanie 3 niedokończone",
          cycleId: cycle1.id,
          assigneeAccountId: anna.accountId,
        },
        token: annaToken,
      })
    ).body.data;

    // W nocy na 21.12 w Europe/Warsaw (2026-12-20T23:15:00Z = 2026-12-21 00:15 CET)
    const nightOfDec21 = new Date("2026-12-20T23:15:00.000Z");
    currentNow = nightOfDec21;
    const firstRun = await runCyclesJobOnce({
      now: nightOfDec21,
      core: stubTimeZoneCore,
      organizationIds: [org.id],
    });
    expect(firstRun).toMatchObject({
      organizationsProcessed: 1,
      organizationsSkipped: 0,
      teamsSynced: 1,
      teamsFailed: 0,
    });

    // Cykl 1 zamknięty z wynikiem 2 z 3 i 1 przeniesionym
    const closedCycle1 = (
      await call(cycleByIdRoute.GET, `/cycles/${cycle1.id}`, { token: annaToken }, { cycleId: cycle1.id })
    ).body.data;
    expect(closedCycle1).toMatchObject({
      id: cycle1.id,
      number: 1,
      status: "COMPLETED",
      completedAt: nightOfDec21.toISOString(),
      rolledOverCount: 1,
      progress: { total: 3, completed: 2, canceled: 0, percent: 67 },
    });

    // Aktywne cykle to teraz Cykl 2 (CURRENT), Cykl 3 (UPCOMING) i nowy Cykl 4 (UPCOMING)
    const activeAfter = (
      await call(teamCyclesRoute.GET, `/teams/${unitId}/cycles?status=active`, { token: annaToken }, { teamId: unitId })
    ).body.data as { id: string; number: number; status: string; startsOn: string; endsOn: string }[];
    expect(activeAfter.map((c) => [c.number, c.status, c.startsOn, c.endsOn])).toEqual([
      [2, "CURRENT", "2026-12-21", "2027-01-03"],
      [3, "UPCOMING", "2027-01-04", "2027-01-17"],
      [4, "UPCOMING", "2027-01-18", "2027-01-31"],
    ]);

    // Ukończone zadania zostały w Cyklu 1, a niedokończone przeniosło się do Cyklu 2
    expect(
      (await call(issueByIdRoute.GET, `/issues/${i1.id}`, { token: annaToken }, { issueId: i1.id })).body.data.cycle.id,
    ).toBe(cycle1.id);
    expect(
      (await call(issueByIdRoute.GET, `/issues/${i2.id}`, { token: annaToken }, { issueId: i2.id })).body.data.cycle.id,
    ).toBe(cycle1.id);
    expect(
      (await call(issueByIdRoute.GET, `/issues/${i3.id}`, { token: annaToken }, { issueId: i3.id })).body.data.cycle.id,
    ).toBe(cycle2.id);

    // Wpis historii CYCLE_CHANGED na i3 jest systemowy (actorAccountId: null, actorName: null)
    const activity = (
      await call(issueActivityRoute.GET, `/issues/${i3.id}/activity`, { token: annaToken }, { issueId: i3.id })
    ).body.data as {
      kind: string;
      event?: {
        type: string;
        actorAccountId: string | null;
        actorName: string | null;
        before: unknown;
        after: unknown;
      };
    }[];
    const systemRolloverEvents = activity.filter(
      (item) => item.kind === "event" && item.event?.type === "CYCLE_CHANGED",
    );
    expect(systemRolloverEvents).toHaveLength(1);
    expect(systemRolloverEvents[0]?.event).toMatchObject({
      actorAccountId: null,
      actorName: null,
      before: { id: cycle1.id, number: 1, name: null },
      after: { id: cycle2.id, number: 2, name: null },
    });

    // Brak powiadomień w skrzynce dla Anny z tytułu systemowego przeniesienia
    const inbox = await call(inboxRoute.GET, "/inbox", { token: annaToken });
    expect(inbox.status).toBe(200);
    expect(inbox.body.data).toEqual([]);

    // Idempotentność: ponowne uruchomienie tego samego dnia niczego nie zmienia
    const secondRun = await runCyclesJobOnce({
      now: new Date("2026-12-21T06:00:00.000Z"),
      core: stubTimeZoneCore,
      organizationIds: [org.id],
    });
    expect(secondRun).toMatchObject({ organizationsProcessed: 1, teamsSynced: 1 });
    const activeAfterSecond = (
      await call(teamCyclesRoute.GET, `/teams/${unitId}/cycles?status=active`, { token: annaToken }, { teamId: unitId })
    ).body.data as { number: number }[];
    expect(activeAfterSecond.map((c) => c.number)).toEqual([2, 3, 4]);
    const activityAfterSecond = (
      await call(issueActivityRoute.GET, `/issues/${i3.id}/activity`, { token: annaToken }, { issueId: i3.id })
    ).body.data as { kind: string; event?: { type: string } }[];
    expect(
      activityAfterSecond.filter((item) => item.kind === "event" && item.event?.type === "CYCLE_CHANGED"),
    ).toHaveLength(1);
  });

  it("pomija puste okresy w przeszłości, gdy zadanie w tle nie działało przez kilka miesięcy", async () => {
    const { org, unitId, ownerToken, annaToken } = await createOrgWithTeam("Acme", "acme.test", "MAG");
    orgTimeZones.set(org.id, "Europe/Warsaw");

    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitId },
    );

    const initialCycles = (
      await call(teamCyclesRoute.GET, `/teams/${unitId}/cycles?status=active`, { token: annaToken }, { teamId: unitId })
    ).body.data as { id: string; number: number }[];
    const cycle1 = initialCycles[0]!;

    const issue = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitId, title: "Zaległe zadanie", cycleId: cycle1.id },
        token: annaToken,
      })
    ).body.data;

    // Skok o 3 miesiące do środy 2027-03-10 -> brak pustych cykli pomiędzy 17.01 a 08.03
    const marchNow = new Date("2027-03-10T08:00:00.000Z");
    currentNow = marchNow;
    await runCyclesJobOnce({ now: marchNow, core: stubTimeZoneCore, organizationIds: [org.id] });

    const active = (
      await call(teamCyclesRoute.GET, `/teams/${unitId}/cycles?status=active`, { token: annaToken }, { teamId: unitId })
    ).body.data as { id: string; number: number; status: string; startsOn: string; endsOn: string }[];
    expect(active.map((c) => [c.number, c.status, c.startsOn, c.endsOn])).toEqual([
      [4, "CURRENT", "2027-03-08", "2027-03-21"],
      [5, "UPCOMING", "2027-03-22", "2027-04-04"],
      [6, "UPCOMING", "2027-04-05", "2027-04-18"],
    ]);

    const completed = (
      await call(
        teamCyclesRoute.GET,
        `/teams/${unitId}/cycles?status=completed`,
        { token: annaToken },
        { teamId: unitId },
      )
    ).body.data as { number: number }[];
    expect(completed.map((c) => c.number)).toEqual([3, 2, 1]);

    // Zaległe zadanie trafiło do nowego bieżącego Cyklu 4
    const updatedIssue = (
      await call(issueByIdRoute.GET, `/issues/${issue.id}`, { token: annaToken }, { issueId: issue.id })
    ).body.data;
    expect(updatedIssue.cycle.id).toBe(active[0]!.id);
  });

  it("pomija firmę z błędem Core (console.warn), nadal przetwarza drugą firmę i zachowuje izolację firm", async () => {
    const acmeOrg = await createOrgWithTeam("Acme", "acme.test", "MAG");
    const betaOrg = await createOrgWithTeam("Beta", "beta.test", "BET");
    orgTimeZones.set(acmeOrg.org.id, "Europe/Warsaw");
    orgTimeZones.set(betaOrg.org.id, "Europe/Warsaw");

    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${acmeOrg.unitId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 1 },
        token: acmeOrg.ownerToken,
      },
      { teamId: acmeOrg.unitId },
    );
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${betaOrg.unitId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 1 },
        token: betaOrg.ownerToken,
      },
      { teamId: betaOrg.unitId },
    );

    const betaCycle1Id = (
      await call(
        teamCyclesRoute.GET,
        `/teams/${betaOrg.unitId}/cycles?status=active`,
        { token: betaOrg.annaToken },
        { teamId: betaOrg.unitId },
      )
    ).body.data[0].id as string;

    // Acme nie może odczytać cyklu Bety -> 404 (RLS + brak dostępu)
    const crossOrgRead = await call(
      cycleByIdRoute.GET,
      `/cycles/${betaCycle1Id}`,
      { token: acmeOrg.ownerToken },
      { cycleId: betaCycle1Id },
    );
    expect(crossOrgRead.status).toBe(404);

    // Wyłączamy Core tylko dla Acme, czyścimy pamięć strefy i przesuwamy datę na 2026-12-21
    invalidateOrganizationTimeZoneCache();
    orgTimeZones.set(acmeOrg.org.id, new Error("Core 503 dla Acme"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const dec21 = new Date("2026-12-21T08:00:00.000Z");
    currentNow = dec21;
    const summary = await runCyclesJobOnce({
      now: dec21,
      core: stubTimeZoneCore,
      organizationIds: [acmeOrg.org.id, betaOrg.org.id],
    });
    expect(summary).toEqual({
      organizationsProcessed: 1,
      organizationsSkipped: 1,
      teamsSynced: 1,
      teamsFailed: 0,
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Beta zamknęła swój cykl 1 i ma nowy cykl 3; Acme pozostało bez zmian (cykl 1 nadal otwarty)
    const betaCompleted = (
      await call(
        teamCyclesRoute.GET,
        `/teams/${betaOrg.unitId}/cycles?status=completed`,
        { token: betaOrg.annaToken },
        { teamId: betaOrg.unitId },
      )
    ).body.data as { number: number }[];
    expect(betaCompleted.map((c) => c.number)).toEqual([1]);

    const acmeCompleted = (
      await call(
        teamCyclesRoute.GET,
        `/teams/${acmeOrg.unitId}/cycles?status=completed`,
        { token: acmeOrg.annaToken },
        { teamId: acmeOrg.unitId },
      )
    ).body.data as { number: number }[];
    expect(acmeCompleted).toEqual([]);
  });
});
