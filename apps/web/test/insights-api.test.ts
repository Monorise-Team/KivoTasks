/**
 * Testy statystyk etapu 4d-1 (KivoTasks#104, ADR-0103) na prawdziwych handlerach Next.js z atrapą `createFakeCore`
 * na prawdziwym PostgreSQL z RLS: liczby i widoczność `GET /insights` oraz przebieg projektu z historii zmian.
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
import * as insightsRoute from "@/app/api/v1/insights/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as projectProgressRoute from "@/app/api/v1/projects/[projectId]/progress/route";
import * as projectsRoute from "@/app/api/v1/projects/route";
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
import { invalidatePermissionCache } from "@/server/permissions";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.insights.test";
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

let annaToken: string;
let liderMagToken: string;
let olaToken: string;

async function setupSession(employee: CreatedEmployeeWithAccount) {
  const coreToken = await acme.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: acme.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-insights-test",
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
    await tx.projectMember.deleteMany({});
    await tx.projectTeam.deleteMany({});
    await tx.project.deleteMany({});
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

  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  liderMagToken = await acme.signUserToken(liderMag.accountId, { audience: API });
  olaToken = await acme.signUserToken(ola.accountId, { audience: API });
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

async function createIssue(body: Record<string, unknown>, token = liderMagToken): Promise<AnyRecord> {
  const response = await call(issuesRoute.POST, "/issues", {
    method: "POST",
    token,
    body: { teamId: unitMagId, ...body },
  });
  expect(response.status).toBe(201);
  return response.body.data;
}

async function patchIssue(issueId: string, body: Record<string, unknown>, token = liderMagToken): Promise<void> {
  const response = await call(
    issueByIdRoute.PATCH,
    `/issues/${issueId}`,
    { method: "PATCH", token, body },
    { issueId },
  );
  expect(response.status).toBe(200);
}

async function magStates(): Promise<{ id: string; category: string; name: string }[]> {
  const response = await call(
    statesRoute.GET,
    `/teams/${unitMagId}/states`,
    { token: liderMagToken },
    { teamId: unitMagId },
  );
  return response.body.data.states;
}

describe("statystyki zadań", () => {
  it("liczy otwarte zadania, tygodnie i czas realizacji w widocznych zespołach", async () => {
    const states = await magStates();
    const inProgress = states.find((state) => state.name === "W toku")!;
    const done = states.find((state) => state.category === "COMPLETED")!;
    const canceled = states.find((state) => state.category === "CANCELED")!;

    await createIssue({ title: "Policz palety", priority: 1, assigneeAccountId: anna.accountId });
    await createIssue({ title: "Uporządkuj regał B" });
    const third = await createIssue({ title: "Zamów folię" });
    const fourth = await createIssue({ title: "Stary pomysł" });
    await createIssue({ teamId: unitFinId, title: "Faktura Acme" }, olaToken);

    await patchIssue(third.id, { stateId: inProgress.id });
    await patchIssue(third.id, { stateId: done.id });
    await patchIssue(fourth.id, { stateId: canceled.id });

    const response = await call(insightsRoute.GET, `/insights?teamId=${unitMagId}&weeks=4`, { token: annaToken });
    expect(response.status).toBe(200);
    const data = response.body.data;
    expect(data.range.weeks).toBe(4);
    expect(data.weekly).toHaveLength(4);
    expect(data.weekly.at(-1)).toMatchObject({ created: 4, completed: 1, canceled: 1 });
    expect(data.open.total).toBe(2);
    expect(data.open.byAssignee).toEqual(
      expect.arrayContaining([
        { accountId: anna.accountId, count: 1 },
        { accountId: null, count: 1 },
      ]),
    );
    expect(data.open.byPriority).toEqual(
      expect.arrayContaining([
        { priority: 1, count: 1 },
        { priority: 0, count: 1 },
      ]),
    );
    expect(data.cycleTime.count).toBe(1);
    expect(data.cycleTime.buckets.find((bucket: AnyRecord) => bucket.bucket === "under_1d").count).toBe(1);
    expect(data.leadTime.count).toBe(1);

    // Bez filtra zespołu Anna widzi tylko Magazyn; zespół Finanse jest dla niej niewidoczny
    const all = await call(insightsRoute.GET, "/insights", { token: annaToken });
    expect(all.body.data.open.total).toBe(2);
    expect(all.body.data.weekly).toHaveLength(12);
    const finance = await call(insightsRoute.GET, `/insights?teamId=${unitFinId}`, { token: annaToken });
    expect(finance.status).toBe(404);

    const invalid = await call(insightsRoute.GET, "/insights?weeks=5", { token: annaToken });
    expect(invalid.status).toBe(422);
  });

  it("odtwarza przebieg projektu z historii zmian projektu", async () => {
    const created = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      token: olaToken,
      body: { name: "Inwentaryzacja", color: "teal", teamIds: [unitMagId] },
    });
    expect(created.status).toBe(201);
    const projectId = created.body.data.id as string;

    const done = (await magStates()).find((state) => state.category === "COMPLETED")!;
    const kept = await createIssue({ title: "Policz palety", projectId });
    const moved = await createIssue({ title: "Sprawdź wagi", projectId });
    await createIssue({ title: "Poza projektem" });
    await patchIssue(kept.id, { stateId: done.id });
    // Zadanie wyjęte z projektu nie liczy się do zakresu na koniec dnia
    await patchIssue(moved.id, { projectId: null });

    const response = await call(
      projectProgressRoute.GET,
      `/projects/${projectId}/progress`,
      { token: annaToken },
      { projectId },
    );
    expect(response.status).toBe(200);
    expect(response.body.data.interval).toBe("week");
    expect(response.body.data.points.at(-1)).toMatchObject({ scope: 1, completed: 1 });

    const missing = "00000000-0000-4000-8000-000000000000";
    const notFound = await call(
      projectProgressRoute.GET,
      `/projects/${missing}/progress`,
      { token: annaToken },
      { projectId: missing },
    );
    expect(notFound.status).toBe(404);
  });
});
