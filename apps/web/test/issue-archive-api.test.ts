/**
 * Testy archiwum zadań etapu 4b-1 (KivoTasks#74, ADR-0103) na prawdziwych handlerach Next.js z atrapą
 * `createFakeCore` na prawdziwym PostgreSQL z RLS: ręczna archiwizacja i przywrócenie, zadania tylko do odczytu,
 * zadanie w tle (archiwizacja i samoczynne anulowanie) oraz ustawienia archiwum zespołu.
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
import { withUser } from "@kivotasks/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as issueActivityRoute from "@/app/api/v1/issues/[issueId]/activity/route";
import * as issueArchiveRoute from "@/app/api/v1/issues/[issueId]/archive/route";
import * as issueCommentsRoute from "@/app/api/v1/issues/[issueId]/comments/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issueUnarchiveRoute from "@/app/api/v1/issues/[issueId]/unarchive/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as searchRoute from "@/app/api/v1/search/route";
import * as teamArchiveSettingsRoute from "@/app/api/v1/teams/[teamId]/archive-settings/route";
import * as teamStatesRoute from "@/app/api/v1/teams/[teamId]/states/route";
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
import { runArchiveJobOnce } from "@/server/issue-archive-job";
import { invalidatePermissionCache } from "@/server/permissions";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.archive.test";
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

let unitMagId: string;
let unitFinId: string;

let ola: CreatedEmployeeWithAccount; // Owner (tworzy zespoły i projekty)
let anna: CreatedEmployeeWithAccount; // Członek MAG: issues.read + issues.write w MAG
let liderMag: CreatedEmployeeWithAccount; // Kierownik MAG: issues.read + issues.write + teams.manage w MAG

let olaToken: string;
let annaToken: string;
let liderMagToken: string;

async function setupSession(employee: CreatedEmployeeWithAccount) {
  const coreToken = await acme.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: acme.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-archive-test",
    authzRevision: employee.account.authzRevision,
    methods: [],
    mfa: false,
    clientId: CLIENT_ID,
    scopes: ["openid", "profile", "email", "offline_access"],
    expiresAt: new Date(Date.now() + 5 * 60_000),
  };
  const session: Session = {
    context,
    mfa: false,
    profile: { email: employee.account.email, name: `${employee.firstName} ${employee.lastName}` },
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    accessToken: async () => coreToken,
    setCookies: [],
  };
  const authenticated: Authenticated = { context, via: "session", session, setCookies: [] };
  const spy = vi.spyOn(getAuth(), "authenticate").mockResolvedValue(authenticated);
  return () => spy.mockRestore();
}

async function cleanupOrg(organizationId: string, accountId: string) {
  await withUser(getDb(), { organizationId, accountId }, async (tx) => {
    await tx.$executeRaw`DELETE FROM "public"."inbox_items"`;
    await tx.$executeRaw`DELETE FROM "public"."comment_mentions"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_comments"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_events"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"`;
    await tx.issue.deleteMany({});
    await tx.label.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  await getDb().teamOrganization.deleteMany({ where: { organizationId } });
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
  resetMachineCoreTokenCache();

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");

  unitMagId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;
  unitFinId = acme.addUnit({ name: "Finanse", type: "TEAM" }).id;

  const memberRoleId = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
  }).id;
  const managerRoleId = acme.addRole({
    name: "Kierownik zespołu",
    product: "kivotasks",
    permissions: [
      KIVOTASKS_PERMISSIONS.keys["issues.read"],
      KIVOTASKS_PERMISSIONS.keys["issues.write"],
      KIVOTASKS_PERMISSIONS.keys["teams.manage"],
    ],
  }).id;

  ola = acme.addEmployee({
    firstName: "Ola",
    lastName: "Właścicielska",
    isOwner: true,
    unitIds: [unitMagId, unitFinId],
  });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Magazynowa",
    products: ["kivotasks"],
    unitIds: [unitMagId],
  });
  liderMag = acme.addEmployee({
    firstName: "Lider",
    lastName: "Magazynu",
    products: ["kivotasks"],
    unitIds: [unitMagId],
  });

  acme.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitMagId } });
  acme.assignRole({
    accountId: liderMag.accountId,
    roleId: managerRoleId,
    scope: { type: "UNIT", unitId: unitMagId },
  });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(ola);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitMagId, key: "MAG" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitFinId, key: "FIN" } });
  restore();

  olaToken = await acme.signUserToken(ola.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  liderMagToken = await acme.signUserToken(liderMag.accountId, { audience: API });
});

afterEach(async () => {
  await cleanupOrg(acme.id, ola.accountId);
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(async () => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
  await getDb().$disconnect();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
type AnyRecord = any;

async function createIssue(teamId: string, title: string, token = annaToken): Promise<AnyRecord> {
  const response = await call(issuesRoute.POST, "/issues", { method: "POST", token, body: { teamId, title } });
  expect(response.status).toBe(201);
  return response.body.data;
}

async function teamState(teamId: string, category: string): Promise<{ id: string; name: string }> {
  const response = await call(teamStatesRoute.GET, `/teams/${teamId}/states`, { token: annaToken }, { teamId });
  return (response.body.data.states as { id: string; name: string; category: string }[]).find(
    (state) => state.category === category,
  )!;
}

async function listTeamIssueIds(teamId: string, extra = ""): Promise<string[]> {
  const response = await call(issuesRoute.GET, `/issues?teamId=${teamId}&includeCompleted=true${extra}`, {
    token: annaToken,
  });
  expect(response.status).toBe(200);
  return (response.body.data as { id: string }[]).map((issue) => issue.id);
}

async function issueEvents(issueId: string): Promise<AnyRecord[]> {
  const response = await call(issueActivityRoute.GET, `/issues/${issueId}/activity`, { token: annaToken }, { issueId });
  return (response.body.data as AnyRecord[]).filter((item) => item.kind === "event").map((item) => item.event);
}

/** Cofa znaczniki czasu zadania w bazie (zapis z SQL `now()`, żeby nie zależeć od zegara aplikacji). */
async function backdateIssue(issueId: string, column: "completed_at" | "updated_at", months: number): Promise<void> {
  await withUser(getDb(), { organizationId: acme.id, accountId: ola.accountId }, async (tx) => {
    const interval = `${months} months`;
    if (column === "completed_at") {
      await tx.$executeRaw`UPDATE "public"."issues" SET "completed_at" = now() - ${interval}::interval WHERE "id" = ${issueId}::uuid`;
    } else {
      await tx.$executeRaw`UPDATE "public"."issues" SET "updated_at" = now() - ${interval}::interval WHERE "id" = ${issueId}::uuid`;
    }
  });
}

describe("Archiwum zadań API (etap 4b-1, KivoTasks#74)", () => {
  it("archiwizuje zadanie: znika z listy, jest w archiwum i wyszukiwarce, a po przywróceniu wraca z wpisami historii", async () => {
    const issue = await createIssue(unitMagId, "Inwentaryzacja regału Z9");

    const archived = await call(
      issueArchiveRoute.POST,
      `/issues/${issue.id}/archive`,
      { method: "POST", token: annaToken },
      { issueId: issue.id },
    );
    expect(archived.status).toBe(200);
    expect(archived.body.data.archivedAt).not.toBeNull();

    expect(await listTeamIssueIds(unitMagId)).not.toContain(issue.id);
    expect(await listTeamIssueIds(unitMagId, "&archived=only")).toEqual([issue.id]);
    expect(await listTeamIssueIds(unitMagId, "&archived=include")).toContain(issue.id);
    const search = await call(searchRoute.GET, `/search?q=${encodeURIComponent("regału Z9")}`, { token: annaToken });
    expect((search.body.data.issues as { id: string }[]).map((found) => found.id)).toContain(issue.id);
    const detail = await call(issueByIdRoute.GET, `/issues/${issue.id}`, { token: annaToken }, { issueId: issue.id });
    expect(detail.status).toBe(200);

    const again = await call(
      issueArchiveRoute.POST,
      `/issues/${issue.id}/archive`,
      { method: "POST", token: annaToken },
      { issueId: issue.id },
    );
    expect(again.status).toBe(409);

    const restored = await call(
      issueUnarchiveRoute.POST,
      `/issues/${issue.id}/unarchive`,
      { method: "POST", token: annaToken },
      { issueId: issue.id },
    );
    expect(restored.status).toBe(200);
    expect(restored.body.data.archivedAt).toBeNull();
    expect(await listTeamIssueIds(unitMagId)).toContain(issue.id);

    const events = await issueEvents(issue.id);
    expect(events.find((event) => event.type === "ARCHIVED")).toMatchObject({
      actorAccountId: anna.accountId,
      after: { reason: "MANUAL" },
    });
    expect(events.some((event) => event.type === "UNARCHIVED")).toBe(true);
  });

  it("zadanie w archiwum jest tylko do odczytu: zmiana i komentarz dają 409, usunięcie działa", async () => {
    const issue = await createIssue(unitMagId, "Stara dostawa palet");
    await call(
      issueArchiveRoute.POST,
      `/issues/${issue.id}/archive`,
      { method: "POST", token: annaToken },
      {
        issueId: issue.id,
      },
    );

    const patch = await call(
      issueByIdRoute.PATCH,
      `/issues/${issue.id}`,
      { method: "PATCH", token: annaToken, body: { title: "Nowy tytuł" } },
      { issueId: issue.id },
    );
    expect(patch.status).toBe(409);
    expect(patch.body.error.message).toBe("Zadanie jest w archiwum. Przywróć je, aby je zmienić.");

    const comment = await call(
      issueCommentsRoute.POST,
      `/issues/${issue.id}/comments`,
      { method: "POST", token: annaToken, body: { body: "Czy to jeszcze aktualne?" } },
      { issueId: issue.id },
    );
    expect(comment.status).toBe(409);

    const child = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitMagId, title: "Podzadanie", parentId: issue.id },
    });
    expect(child.status).toBe(409);

    const deleted = await call(
      issueByIdRoute.DELETE,
      `/issues/${issue.id}`,
      { method: "DELETE", token: annaToken },
      { issueId: issue.id },
    );
    expect(deleted.status).toBe(204);
  });

  it("zadanie w tle archiwizuje zadanie zamknięte ponad 6 miesięcy temu, ale nie świeżo zamknięte", async () => {
    const done = await teamState(unitMagId, "COMPLETED");
    const oldIssue = await createIssue(unitMagId, "Zamknięte dawno");
    const freshIssue = await createIssue(unitMagId, "Zamknięte wczoraj");
    for (const issue of [oldIssue, freshIssue]) {
      const response = await call(
        issueByIdRoute.PATCH,
        `/issues/${issue.id}`,
        { method: "PATCH", token: annaToken, body: { stateId: done.id } },
        { issueId: issue.id },
      );
      expect(response.status).toBe(200);
    }
    await backdateIssue(oldIssue.id, "completed_at", 7);

    const summary = await runArchiveJobOnce({ organizationIds: [acme.id] });
    expect(summary).toMatchObject({ organizationsProcessed: 1, teamsFailed: 0, issuesArchived: 1, issuesClosed: 0 });
    expect(await listTeamIssueIds(unitMagId, "&archived=only")).toEqual([oldIssue.id]);
    expect((await issueEvents(oldIssue.id)).find((event) => event.type === "ARCHIVED")).toMatchObject({
      actorAccountId: null,
      after: { reason: "AUTO" },
    });

    const second = await runArchiveJobOnce({ organizationIds: [acme.id] });
    expect(second.issuesArchived).toBe(0);
  });

  it("samoczynne anulowanie działa tylko w zespole, który je włączył", async () => {
    const enabled = await call(
      teamArchiveSettingsRoute.PUT,
      `/teams/${unitMagId}/archive-settings`,
      { method: "PUT", token: liderMagToken, body: { autoArchiveMonths: 6, autoCloseMonths: 3 } },
      { teamId: unitMagId },
    );
    expect(enabled.status).toBe(200);

    const staleMag = await createIssue(unitMagId, "Pomysł bez ruchu");
    const staleFin = await createIssue(unitFinId, "Faktura bez ruchu", olaToken);
    await backdateIssue(staleMag.id, "updated_at", 4);
    await backdateIssue(staleFin.id, "updated_at", 4);

    const summary = await runArchiveJobOnce({ organizationIds: [acme.id] });
    expect(summary.issuesClosed).toBe(1);

    const canceled = await teamState(unitMagId, "CANCELED");
    const magDetail = await call(
      issueByIdRoute.GET,
      `/issues/${staleMag.id}`,
      { token: annaToken },
      {
        issueId: staleMag.id,
      },
    );
    expect(magDetail.body.data.state.id).toBe(canceled.id);
    expect(magDetail.body.data.canceledAt).not.toBeNull();
    expect((await issueEvents(staleMag.id)).find((event) => event.type === "STATE_CHANGED")).toMatchObject({
      actorAccountId: null,
      after: { stateId: canceled.id, reason: "AUTO_CLOSE" },
    });

    const finDetail = await call(
      issueByIdRoute.GET,
      `/issues/${staleFin.id}`,
      { token: olaToken },
      {
        issueId: staleFin.id,
      },
    );
    expect(finDetail.body.data.state.category).toBe("BACKLOG");
  });

  it("ustawienia archiwum: członek zespołu je odczytuje, ale zmienia tylko osoba z teams.manage", async () => {
    const read = await call(
      teamArchiveSettingsRoute.GET,
      `/teams/${unitMagId}/archive-settings`,
      { token: annaToken },
      { teamId: unitMagId },
    );
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual({ autoArchiveMonths: 6, autoCloseMonths: null, archivedCount: 0 });

    const denied = await call(
      teamArchiveSettingsRoute.PUT,
      `/teams/${unitMagId}/archive-settings`,
      { method: "PUT", token: annaToken, body: { autoArchiveMonths: 3, autoCloseMonths: null } },
      { teamId: unitMagId },
    );
    expect(denied.status).toBe(403);

    const invalid = await call(
      teamArchiveSettingsRoute.PUT,
      `/teams/${unitMagId}/archive-settings`,
      { method: "PUT", token: liderMagToken, body: { autoArchiveMonths: 4, autoCloseMonths: null } },
      { teamId: unitMagId },
    );
    expect(invalid.status).toBe(422);

    const saved = await call(
      teamArchiveSettingsRoute.PUT,
      `/teams/${unitMagId}/archive-settings`,
      { method: "PUT", token: liderMagToken, body: { autoArchiveMonths: 12, autoCloseMonths: 9 } },
      { teamId: unitMagId },
    );
    expect(saved.status).toBe(200);
    expect(saved.body.data).toEqual({ autoArchiveMonths: 12, autoCloseMonths: 9, archivedCount: 0 });
  });
});
