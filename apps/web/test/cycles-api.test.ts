/**
 * Testy tras cykli zespołów, ustawień cykli oraz integracji z zadaniami i historią (etap 3c-1, ADR-0103)
 * na prawdziwych handlerach Next.js z atrapą `createFakeCore` na prawdziwym PostgreSQL z RLS.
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
const FAKE_CORE_URL = "http://core.cycles.test";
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
let acme: FakeOrganizationBuilder;
let createdOrgIds: string[] = [];

let unitMagazynId: string;
let unitFinanseId: string;

let owner: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount; // magazyn: issues.read + issues.write (bez teams.manage)
let goscMagazyn: CreatedEmployeeWithAccount; // magazyn: tylko issues.read
let beata: CreatedEmployeeWithAccount; // finanse: issues.read + issues.write (poza magazynem)

let ownerToken: string;
let annaToken: string;
let goscMagazynToken: string;
let beataToken: string;

let currentNow: Date;
let stubTimeZone: string;
let failTimeZoneCore: boolean;

const stubTimeZoneCore: OrganizationTimeZoneCoreClient = {
  async getProductDirectoryOrganization({ query }) {
    if (failTimeZoneCore) {
      throw new Error("Core unavailable");
    }
    return {
      id: query.organizationId,
      name: "Acme",
      status: "ACTIVE",
      timeZone: stubTimeZone,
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
    sessionId: "sesja-cycles-test",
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

beforeEach(async () => {
  fakeCore.reset();
  setCoreRetryForTests(false);
  invalidatePermissionCache();
  invalidateDirectoryNamesCache();
  invalidateOrganizationTimeZoneCache();
  resetMachineCoreTokenCache();
  createdOrgIds = [];

  currentNow = new Date("2026-12-07T09:00:00.000Z"); // poniedziałek 07.12.2026 w Europe/Warsaw
  stubTimeZone = "Europe/Warsaw";
  failTimeZoneCore = false;
  setCyclesNowForTests(() => currentNow);
  setOrganizationTimeZoneCoreForTests(stubTimeZoneCore);

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  createdOrgIds.push(acme.id);

  unitMagazynId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;
  unitFinanseId = acme.addUnit({ name: "Finanse", type: "TEAM" }).id;

  const memberRoleId = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
  }).id;
  const guestRoleId = acme.addRole({
    name: "Gość",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"]],
  }).id;

  owner = acme.addEmployee({
    firstName: "Ola",
    lastName: "Właścicielka",
    isOwner: true,
    unitIds: [unitMagazynId, unitFinanseId],
  });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Nowak",
    products: ["kivotasks"],
    unitIds: [unitMagazynId],
  });
  goscMagazyn = acme.addEmployee({
    firstName: "Gość",
    lastName: "Magazynowy",
    products: ["kivotasks"],
    unitIds: [unitMagazynId],
  });
  beata = acme.addEmployee({
    firstName: "Beata",
    lastName: "Bilans",
    products: ["kivotasks"],
    unitIds: [unitFinanseId],
  });

  acme.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitMagazynId } });
  acme.assignRole({
    accountId: goscMagazyn.accountId,
    roleId: guestRoleId,
    scope: { type: "UNIT", unitId: unitMagazynId },
  });
  acme.assignRole({ accountId: beata.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitFinanseId } });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(acme, owner);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitMagazynId, key: "MAG" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitFinanseId, key: "FIN" } });
  restore();

  ownerToken = await acme.signUserToken(owner.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  goscMagazynToken = await acme.signUserToken(goscMagazyn.accountId, { audience: API });
  beataToken = await acme.signUserToken(beata.accountId, { audience: API });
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

describe("ustawienia cykli zespołu i uprawnienia", () => {
  it("włączenie cykli tworzy bieżący i 2 przyszłe cykle (numery 1–3), utrzymuje cycle_organizations i pilnuje uprawnień", async () => {
    // Domyślne ustawienia i Team.cyclesEnabled = false
    const teamsBefore = await call(teamsRoute.GET, "/teams", { token: annaToken });
    expect(teamsBefore.status).toBe(200);
    expect(teamsBefore.body.data.teams.find((t: { id: string }) => t.id === unitMagazynId)?.cyclesEnabled).toBe(false);

    const settingsGet = await call(
      teamCycleSettingsRoute.GET,
      `/teams/${unitMagazynId}/cycle-settings`,
      { token: annaToken },
      { teamId: unitMagazynId },
    );
    expect(settingsGet.status).toBe(200);
    expect(settingsGet.body.data).toEqual({
      enabled: false,
      durationWeeks: 2,
      startWeekday: 1,
      upcomingCount: 2,
    });

    // Anna (bez teams.manage) nie może zmieniać ustawień -> 403
    const annaPut = await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: annaToken,
      },
      { teamId: unitMagazynId },
    );
    expect(annaPut.status).toBe(403);

    // Beata (inny zespół) nie widzi Magazynu -> 404 przed 403
    const beataGet = await call(
      teamCycleSettingsRoute.GET,
      `/teams/${unitMagazynId}/cycle-settings`,
      { token: beataToken },
      { teamId: unitMagazynId },
    );
    expect(beataGet.status).toBe(404);

    // Awaria Core przy PUT ustawień zwraca 503 (tryb ścisły)
    failTimeZoneCore = true;
    const putWhenCoreDown = await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    expect(putWhenCoreDown.status).toBe(503);
    failTimeZoneCore = false;

    // Owner włącza cykle w poniedziałek 2026-12-07
    const enabledRes = await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    expect(enabledRes.status).toBe(200);
    expect(enabledRes.body.data).toEqual({
      enabled: true,
      durationWeeks: 2,
      startWeekday: 1,
      upcomingCount: 2,
    });

    // Team.cyclesEnabled jest true, a firma znajduje się w cycle_organizations
    const teamsAfter = await call(teamsRoute.GET, "/teams", { token: annaToken });
    expect(teamsAfter.body.data.teams.find((t: { id: string }) => t.id === unitMagazynId)?.cyclesEnabled).toBe(true);
    const orgRow = await getDb().cycleOrganization.findUnique({ where: { organizationId: acme.id } });
    expect(orgRow?.organizationId).toBe(acme.id);

    // Lista aktywnych cykli: Cykl 1 (bieżący 07–20.12), Cykl 2 (21.12–03.01), Cykl 3 (04–17.01)
    const activeRes = await call(
      teamCyclesRoute.GET,
      `/teams/${unitMagazynId}/cycles`,
      { token: goscMagazynToken },
      { teamId: unitMagazynId },
    );
    expect(activeRes.status).toBe(200);
    expect(activeRes.body.meta.nextCursor).toBeNull();
    expect(activeRes.body.data).toEqual([
      expect.objectContaining({
        teamId: unitMagazynId,
        number: 1,
        name: null,
        startsOn: "2026-12-07",
        endsOn: "2026-12-20",
        status: "CURRENT",
        completedAt: null,
        rolledOverCount: null,
        progress: { total: 0, completed: 0, canceled: 0, percent: 0 },
      }),
      expect.objectContaining({
        number: 2,
        startsOn: "2026-12-21",
        endsOn: "2027-01-03",
        status: "UPCOMING",
      }),
      expect.objectContaining({
        number: 3,
        startsOn: "2027-01-04",
        endsOn: "2027-01-17",
        status: "UPCOMING",
      }),
    ]);

    // Beata (poza Magazynem) dostaje 404 na liście i na pojedynczym cyklu
    const cycle1Id = activeRes.body.data[0].id as string;
    expect(
      (
        await call(
          teamCyclesRoute.GET,
          `/teams/${unitMagazynId}/cycles`,
          { token: beataToken },
          { teamId: unitMagazynId },
        )
      ).status,
    ).toBe(404);
    expect(
      (await call(cycleByIdRoute.GET, `/cycles/${cycle1Id}`, { token: beataToken }, { cycleId: cycle1Id })).status,
    ).toBe(404);

    // Gość (issues.read) widzi cykl, ale PATCH nazwy wymaga issues.write -> 403
    expect(
      (await call(cycleByIdRoute.GET, `/cycles/${cycle1Id}`, { token: goscMagazynToken }, { cycleId: cycle1Id }))
        .status,
    ).toBe(200);
    expect(
      (
        await call(
          cycleByIdRoute.PATCH,
          `/cycles/${cycle1Id}`,
          { method: "PATCH", body: { name: "Próba gościa" }, token: goscMagazynToken },
          { cycleId: cycle1Id },
        )
      ).status,
    ).toBe(403);

    // Anna (issues.write) ustawia i czyści nazwę cyklu
    const renamed = await call(
      cycleByIdRoute.PATCH,
      `/cycles/${cycle1Id}`,
      { method: "PATCH", body: { name: "  Sprint grudniowy  " }, token: annaToken },
      { cycleId: cycle1Id },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.name).toBe("Sprint grudniowy");

    // Odczyt nadal działa (tryb łagodny) nawet po wygaśnięciu pamięci strefy i awarii Core
    invalidateOrganizationTimeZoneCache();
    failTimeZoneCore = true;
    const readWhileCoreDown = await call(
      cycleByIdRoute.GET,
      `/cycles/${cycle1Id}`,
      { token: annaToken },
      { cycleId: cycle1Id },
    );
    expect(readWhileCoreDown.status).toBe(200);
    expect(readWhileCoreDown.body.data.status).toBe("CURRENT");
  });

  it("zmiana ustawień przelicza daty przyszłych cykli, usuwa nadmiarowe z historią i wyłączenie zamyka bieżący oraz ciągnie numerację", async () => {
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 3 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );

    const initialCycles = (
      await call(teamCyclesRoute.GET, `/teams/${unitMagazynId}/cycles`, { token: annaToken }, { teamId: unitMagazynId })
    ).body.data as { id: string; number: number; startsOn: string; endsOn: string }[];
    expect(initialCycles.map((c) => c.number)).toEqual([1, 2, 3, 4]);
    const c1 = initialCycles[0]!;
    const c2 = initialCycles[1]!;
    const c3 = initialCycles[2]!;
    const c4 = initialCycles[3]!;

    // Przypisz zadania do Cyklu 1 (ukończone i otwarte), Cyklu 2 (zachowany) i Cyklu 4 (nadmiarowy do usunięcia)
    const states = (
      await call(statesRoute.GET, `/teams/${unitMagazynId}/states`, { token: annaToken }, { teamId: unitMagazynId })
    ).body.data.states as { id: string; category: string }[];
    const doneState = states.find((s) => s.category === "COMPLETED")!;

    const issueInC1Done = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitMagazynId, title: "Zrobione w C1", cycleId: c1.id, stateId: doneState.id },
        token: annaToken,
      })
    ).body.data;
    const issueInC1Open = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitMagazynId, title: "Otwarte w C1", cycleId: c1.id },
        token: annaToken,
      })
    ).body.data;
    const issueInC2 = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitMagazynId, title: "Zadanie w C2", cycleId: c2.id },
        token: annaToken,
      })
    ).body.data;
    const issueInC4 = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitMagazynId, title: "Zadanie w C4", cycleId: c4.id },
        token: annaToken,
      })
    ).body.data;

    // Zmiana ustawień przy włączonych cyklach: długość 1 tydzień, start środa (3), upcomingCount = 1
    // -> C1 bez zmian (07–20.12), C2 dostaje nowe daty (środa 23.12–29.12) z zachowaniem numeru 2 i zadania,
    // C3 i C4 usunięte, a zadanie z C4 traci cykl z wpisem historii od Ownera.
    const changedRes = await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 1, startWeekday: 3, upcomingCount: 1 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    expect(changedRes.status).toBe(200);

    const afterChange = (
      await call(teamCyclesRoute.GET, `/teams/${unitMagazynId}/cycles`, { token: annaToken }, { teamId: unitMagazynId })
    ).body.data as { id: string; number: number; startsOn: string; endsOn: string }[];
    expect(afterChange).toEqual([
      expect.objectContaining({
        id: c1.id,
        number: 1,
        startsOn: "2026-12-07",
        endsOn: "2026-12-20",
        status: "CURRENT",
      }),
      expect.objectContaining({
        id: c2.id,
        number: 2,
        startsOn: "2026-12-23",
        endsOn: "2026-12-29",
        status: "UPCOMING",
      }),
    ]);

    // Zadanie w C2 zachowało cykl 2
    const c2IssueAfter = (
      await call(issueByIdRoute.GET, `/issues/${issueInC2.id}`, { token: annaToken }, { issueId: issueInC2.id })
    ).body.data;
    expect(c2IssueAfter.cycle).toMatchObject({ id: c2.id, number: 2, startsOn: "2026-12-23", endsOn: "2026-12-29" });

    // Zadanie w C4 straciło cykl i ma wpis CYCLE_CHANGED od Ownera
    const c4IssueAfter = (
      await call(issueByIdRoute.GET, `/issues/${issueInC4.id}`, { token: annaToken }, { issueId: issueInC4.id })
    ).body.data;
    expect(c4IssueAfter.cycle).toBeNull();

    const c4Activity = (
      await call(
        issueActivityRoute.GET,
        `/issues/${issueInC4.id}/activity`,
        { token: annaToken },
        { issueId: issueInC4.id },
      )
    ).body.data as {
      kind: string;
      event?: { type: string; actorAccountId: string | null; before: unknown; after: unknown };
    }[];
    const detachEvent = c4Activity.find((item) => item.kind === "event" && item.event?.type === "CYCLE_CHANGED");
    expect(detachEvent?.event).toMatchObject({
      actorAccountId: owner.accountId,
      before: { id: c4.id, number: 4, name: null },
      after: null,
    });
    expect(c3.id).toBeTruthy();

    // Wyłączenie cykli w dniu 2026-12-10: C1 zamyka się z endsOn skróconym do 2026-12-10, wynikiem 1 z 2 i rolledOverCount = 0;
    // niedokończone zadanie C1 i zadanie z C2 tracą cykl, C2 znika, firma znika z cycle_organizations.
    currentNow = new Date("2026-12-10T12:00:00.000Z");
    const disableRes = await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: false, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    expect(disableRes.status).toBe(200);

    expect(await getDb().cycleOrganization.findUnique({ where: { organizationId: acme.id } })).toBeNull();

    const activeAfterDisable = (
      await call(
        teamCyclesRoute.GET,
        `/teams/${unitMagazynId}/cycles?status=active`,
        { token: annaToken },
        { teamId: unitMagazynId },
      )
    ).body.data;
    expect(activeAfterDisable).toEqual([]);

    const completedAfterDisable = (
      await call(
        teamCyclesRoute.GET,
        `/teams/${unitMagazynId}/cycles?status=completed`,
        { token: annaToken },
        { teamId: unitMagazynId },
      )
    ).body.data;
    expect(completedAfterDisable).toEqual([
      expect.objectContaining({
        id: c1.id,
        number: 1,
        startsOn: "2026-12-07",
        endsOn: "2026-12-10",
        status: "COMPLETED",
        rolledOverCount: 0,
        progress: { total: 2, completed: 1, canceled: 0, percent: 50 },
      }),
    ]);

    // Ukończone zadanie zostało w zamkniętym C1; otwarte z C1 i zadanie z C2 straciły cykl
    expect(
      (
        await call(
          issueByIdRoute.GET,
          `/issues/${issueInC1Done.id}`,
          { token: annaToken },
          { issueId: issueInC1Done.id },
        )
      ).body.data.cycle?.id,
    ).toBe(c1.id);
    expect(
      (
        await call(
          issueByIdRoute.GET,
          `/issues/${issueInC1Open.id}`,
          { token: annaToken },
          { issueId: issueInC1Open.id },
        )
      ).body.data.cycle,
    ).toBeNull();
    expect(
      (await call(issueByIdRoute.GET, `/issues/${issueInC2.id}`, { token: annaToken }, { issueId: issueInC2.id })).body
        .data.cycle,
    ).toBeNull();

    // Zmiana nazwy zamkniętego cyklu jest dozwolona
    const renameClosed = await call(
      cycleByIdRoute.PATCH,
      `/cycles/${c1.id}`,
      { method: "PATCH", body: { name: "Zamknięty sprint 1" }, token: annaToken },
      { cycleId: c1.id },
    );
    expect(renameClosed.status).toBe(200);
    expect(renameClosed.body.data.name).toBe("Zamknięty sprint 1");
    expect(renameClosed.body.data.status).toBe("COMPLETED");

    // Ponowne włączenie kontynuuje numerację (po 1, 2, 3, 4 kolejne cykle dostają 5, 6, 7)
    const reEnable = await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    expect(reEnable.status).toBe(200);
    const reEnabledActive = (
      await call(
        teamCyclesRoute.GET,
        `/teams/${unitMagazynId}/cycles?status=active`,
        { token: annaToken },
        { teamId: unitMagazynId },
      )
    ).body.data as { number: number }[];
    expect(reEnabledActive.map((c) => c.number)).toEqual([5, 6, 7]);
  });

  it("utrzymuje cycle_organizations dopóki inny zespół w firmie ma włączone cykle oraz stronicuje zamknięte cykle kursorem", async () => {
    // Włącz cykle dla MAG i FIN
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 1, startWeekday: 1, upcomingCount: 1 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitFinanseId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 1, startWeekday: 1, upcomingCount: 1 },
        token: ownerToken,
      },
      { teamId: unitFinanseId },
    );

    // Wyłączenie MAG 3 razy tworzy 3 zamknięte cykle w różnym czasie, a FIN cały czas utrzymuje firmę w cycle_organizations
    for (let i = 0; i < 3; i++) {
      currentNow = new Date(Date.UTC(2026, 11, 8 + i, 10, 0, 0));
      await call(
        teamCycleSettingsRoute.PUT,
        `/teams/${unitMagazynId}/cycle-settings`,
        {
          method: "PUT",
          body: { enabled: false, durationWeeks: 1, startWeekday: 1, upcomingCount: 1 },
          token: ownerToken,
        },
        { teamId: unitMagazynId },
      );
      expect(await getDb().cycleOrganization.findUnique({ where: { organizationId: acme.id } })).not.toBeNull();

      if (i < 2) {
        currentNow = new Date(Date.UTC(2026, 11, 8 + i, 11, 0, 0));
        await call(
          teamCycleSettingsRoute.PUT,
          `/teams/${unitMagazynId}/cycle-settings`,
          {
            method: "PUT",
            body: { enabled: true, durationWeeks: 1, startWeekday: 1, upcomingCount: 1 },
            token: ownerToken,
          },
          { teamId: unitMagazynId },
        );
      }
    }

    // Stronicowanie zamkniętych cykli od najnowszych (limit = 2)
    const page1 = await call(
      teamCyclesRoute.GET,
      `/teams/${unitMagazynId}/cycles?status=completed&limit=2`,
      { token: annaToken },
      { teamId: unitMagazynId },
    );
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta.nextCursor).toBeTypeOf("string");

    const page2 = await call(
      teamCyclesRoute.GET,
      `/teams/${unitMagazynId}/cycles?status=completed&limit=2&cursor=${encodeURIComponent(page1.body.meta.nextCursor)}`,
      { token: annaToken },
      { teamId: unitMagazynId },
    );
    expect(page2.status).toBe(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.meta.nextCursor).toBeNull();

    const allNumbers = [...page1.body.data, ...page2.body.data].map((c: { number: number }) => c.number);
    expect(allNumbers).toHaveLength(3);
    expect(allNumbers[0]!).toBeGreaterThan(allNumbers[1]!);
    expect(allNumbers[1]!).toBeGreaterThan(allNumbers[2]!);

    // Wyłączenie ostatniego zespołu (FIN) usuwa firmę z cycle_organizations
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitFinanseId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: false, durationWeeks: 1, startWeekday: 1, upcomingCount: 1 },
        token: ownerToken,
      },
      { teamId: unitFinanseId },
    );
    expect(await getDb().cycleOrganization.findUnique({ where: { organizationId: acme.id } })).toBeNull();
  });
});

describe("integracja cykli z zadaniami, filtrami i historią CYCLE_CHANGED", () => {
  it("waliduje cycleId (otwarty, zamknięty, inny zespół, wyłączone cykle), filtruje listę i zapisuje historię", async () => {
    // 1. Włącz cykle w MAG i FIN
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitFinanseId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 1 },
        token: ownerToken,
      },
      { teamId: unitFinanseId },
    );

    const magCycles = (
      await call(teamCyclesRoute.GET, `/teams/${unitMagazynId}/cycles`, { token: annaToken }, { teamId: unitMagazynId })
    ).body.data as { id: string; number: number; startsOn: string; endsOn: string }[];
    const finCycles = (
      await call(
        teamCyclesRoute.GET,
        `/teams/${unitFinanseId}/cycles`,
        { token: beataToken },
        { teamId: unitFinanseId },
      )
    ).body.data as { id: string; number: number }[];
    const magCycle1 = magCycles[0]!;
    const magCycle2 = magCycles[1]!;
    const finCycle1 = finCycles[0]!;

    // 2. Tworzenie zadania z cyklem z innego zespołu -> 422
    const crossTeamCreate = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitMagazynId, title: "Błędny cykl", cycleId: finCycle1.id },
      token: ownerToken,
    });
    expect(crossTeamCreate.status).toBe(422);

    // 3. Tworzenie zadania z poprawnym cyklem i zadania bez cyklu
    const withCycle = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitMagazynId, title: "Zadanie w cyklu 1", cycleId: magCycle1.id },
      token: annaToken,
    });
    expect(withCycle.status).toBe(201);
    expect(withCycle.body.data.cycle).toEqual({
      id: magCycle1.id,
      number: 1,
      name: null,
      startsOn: "2026-12-07",
      endsOn: "2026-12-20",
    });

    const withoutCycle = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitMagazynId, title: "Zadanie bez cyklu" },
      token: annaToken,
    });
    expect(withoutCycle.status).toBe(201);
    expect(withoutCycle.body.data.cycle).toBeNull();

    // 4. Filtry GET /issues?cycleId=<uuid> oraz cycleId=none + pole cycle w podsumowaniu
    const byCycle = await call(issuesRoute.GET, `/issues?teamId=${unitMagazynId}&cycleId=${magCycle1.id}`, {
      token: annaToken,
    });
    expect(byCycle.status).toBe(200);
    expect(byCycle.body.data).toHaveLength(1);
    expect(byCycle.body.data[0].id).toBe(withCycle.body.data.id);
    expect(byCycle.body.data[0].cycle).toEqual({
      id: magCycle1.id,
      number: 1,
      name: null,
      startsOn: "2026-12-07",
      endsOn: "2026-12-20",
    });

    const withoutFilter = await call(issuesRoute.GET, `/issues?teamId=${unitMagazynId}&cycleId=none`, {
      token: annaToken,
    });
    expect(withoutFilter.status).toBe(200);
    expect(withoutFilter.body.data.map((i: { id: string }) => i.id)).toEqual([withoutCycle.body.data.id]);

    // 5. Zmiana cyklu w PATCH zapisuje CYCLE_CHANGED w historii (przed -> po)
    const movedToCycle2 = await call(
      issueByIdRoute.PATCH,
      `/issues/${withCycle.body.data.id}`,
      { method: "PATCH", body: { cycleId: magCycle2.id }, token: annaToken },
      { issueId: withCycle.body.data.id },
    );
    expect(movedToCycle2.status).toBe(200);
    expect(movedToCycle2.body.data.cycle?.id).toBe(magCycle2.id);

    const activity = (
      await call(
        issueActivityRoute.GET,
        `/issues/${withCycle.body.data.id}/activity`,
        { token: annaToken },
        { issueId: withCycle.body.data.id },
      )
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
    const cycleEvent = activity.find((item) => item.kind === "event" && item.event?.type === "CYCLE_CHANGED");
    expect(cycleEvent?.event).toMatchObject({
      actorAccountId: anna.accountId,
      actorName: "Anna Nowak",
      before: { id: magCycle1.id, number: 1, name: null },
      after: { id: magCycle2.id, number: 2, name: null },
    });

    // 6. Próba przeniesienia zadania do innego zespołu zwraca 422 (obecny kontrakt issues-service)
    const moveTeam = await call(
      issueByIdRoute.PATCH,
      `/issues/${withCycle.body.data.id}`,
      { method: "PATCH", body: { teamId: unitFinanseId }, token: ownerToken },
      { issueId: withCycle.body.data.id },
    );
    expect(moveTeam.status).toBe(422);

    // 7. Wyłączenie cykli w MAG -> próba przypisania cyklu (zarówno zamkniętego, jak i przy wyłączonych cyklach) daje 422
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: false, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    const assignWhenDisabled = await call(
      issueByIdRoute.PATCH,
      `/issues/${withoutCycle.body.data.id}`,
      { method: "PATCH", body: { cycleId: magCycle1.id }, token: annaToken },
      { issueId: withoutCycle.body.data.id },
    );
    expect(assignWhenDisabled.status).toBe(422);

    // Po ponownym włączeniu MAG przypisanie zamkniętego Cyklu 1 nadal daje 422
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 2 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    const assignClosed = await call(
      issueByIdRoute.PATCH,
      `/issues/${withoutCycle.body.data.id}`,
      { method: "PATCH", body: { cycleId: magCycle1.id }, token: annaToken },
      { issueId: withoutCycle.body.data.id },
    );
    expect(assignClosed.status).toBe(422);
  });

  it("dwa równoległe żądania POST /issues do tego samego otwartego cyklu nie powodują zakleszczenia i dostają różne numery", async () => {
    await call(
      teamCycleSettingsRoute.PUT,
      `/teams/${unitMagazynId}/cycle-settings`,
      {
        method: "PUT",
        body: { enabled: true, durationWeeks: 2, startWeekday: 1, upcomingCount: 1 },
        token: ownerToken,
      },
      { teamId: unitMagazynId },
    );
    const cycles = (
      await call(teamCyclesRoute.GET, `/teams/${unitMagazynId}/cycles`, { token: annaToken }, { teamId: unitMagazynId })
    ).body.data as { id: string }[];
    const openCycleId = cycles[0]!.id;

    const [first, second] = await Promise.all([
      call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitMagazynId, title: "Równoległe zadanie A", cycleId: openCycleId },
        token: annaToken,
      }),
      call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitMagazynId, title: "Równoległe zadanie B", cycleId: openCycleId },
        token: annaToken,
      }),
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.data.number).not.toBe(second.body.data.number);
    expect(first.body.data.cycle?.id).toBe(openCycleId);
    expect(second.body.data.cycle?.id).toBe(openCycleId);
  });
});
