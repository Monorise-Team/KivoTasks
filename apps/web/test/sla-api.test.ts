/**
 * Testy terminów reakcji SLA etapu 4e-1 (KivoTasks#98, ADR-0103) na prawdziwych handlerach Next.js z atrapą
 * `createFakeCore` na prawdziwym PostgreSQL z RLS: reguły zespołu, termin przy utworzeniu i zmianie priorytetu,
 * filtr i sortowanie listy oraz zadanie w tle z ostrzeżeniem i przekroczeniem w skrzynce osoby przypisanej.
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
import * as inboxRoute from "@/app/api/v1/inbox/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as teamSlaSettingsRoute from "@/app/api/v1/teams/[teamId]/sla-settings/route";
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
import { setSlaClockProviderForTests, weekendOnlySlaClock } from "@/server/sla-clock";
import { runSlaJobOnce } from "@/server/sla-job";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.sla.test";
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

async function setupSession(employee: CreatedEmployeeWithAccount) {
  const coreToken = await acme.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: acme.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-sla-test",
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
  // Dni robocze bez świąt w strefie firmy: test nie zależy od kalendarza dni wolnych z Core
  setSlaClockProviderForTests(async () => weekendOnlySlaClock("Europe/Warsaw"));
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
});

afterEach(async () => {
  await cleanupOrg(acme.id, ola.accountId);
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(async () => {
  setSlaClockProviderForTests(null);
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

async function patchIssue(issueId: string, body: Record<string, unknown>): Promise<AnyRecord> {
  const response = await call(
    issueByIdRoute.PATCH,
    `/issues/${issueId}`,
    { method: "PATCH", token: liderMagToken, body },
    { issueId },
  );
  expect(response.status).toBe(200);
  return response.body.data;
}

async function listIssueIds(query: string): Promise<string[]> {
  const response = await call(issuesRoute.GET, `/issues?teamId=${unitMagId}${query}`, { token: annaToken });
  expect(response.status).toBe(200);
  return (response.body.data as { id: string }[]).map((issue) => issue.id);
}

async function saveRules(rules: unknown[], token = liderMagToken) {
  return call(
    teamSlaSettingsRoute.PUT,
    `/teams/${unitMagId}/sla-settings`,
    { method: "PUT", token, body: { rules } },
    { teamId: unitMagId },
  );
}

/** Przesuwa start i termin SLA względem SQL `now()` (bez zegara aplikacji); wartości w minutach. */
async function shiftSla(issueId: string, startMinutesAgo: number, dueMinutesFromNow: number): Promise<void> {
  await withUser(getDb(), { organizationId: acme.id, accountId: ola.accountId }, async (tx) => {
    const start = `${startMinutesAgo} minutes`;
    const due = `${dueMinutesFromNow} minutes`;
    await tx.$executeRaw`
      UPDATE "public"."issues"
      SET "sla_started_at" = now() - ${start}::interval, "sla_due_at" = now() + ${due}::interval
      WHERE "id" = ${issueId}::uuid
    `;
  });
}

describe("Terminy reakcji SLA API (etap 4e-1, KivoTasks#98)", () => {
  it("reguły SLA: członek zespołu je odczytuje, a zmienia tylko osoba z teams.manage", async () => {
    const empty = await call(
      teamSlaSettingsRoute.GET,
      `/teams/${unitMagId}/sla-settings`,
      { token: annaToken },
      { teamId: unitMagId },
    );
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual({ rules: [] });

    expect((await saveRules([{ priority: 1, unit: "HOURS", amount: 4 }], annaToken)).status).toBe(403);
    const duplicate = await saveRules([
      { priority: 1, unit: "HOURS", amount: 4 },
      { priority: 1, unit: "BUSINESS_DAYS", amount: 2 },
    ]);
    expect(duplicate.status).toBe(422);
    expect((await saveRules([{ priority: 2, unit: "BUSINESS_DAYS", amount: 61 }])).status).toBe(422);

    const saved = await saveRules([
      { priority: 2, unit: "BUSINESS_DAYS", amount: 2 },
      { priority: 1, unit: "HOURS", amount: 4 },
    ]);
    expect(saved.status).toBe(200);
    expect(saved.body.data.rules).toEqual([
      { priority: 1, unit: "HOURS", amount: 4 },
      { priority: 2, unit: "BUSINESS_DAYS", amount: 2 },
    ]);
  });

  it("zadanie dostaje SLA przy utworzeniu, zmiana priorytetu liczy termin od tego samego startu, a priorytet bez reguły zdejmuje SLA", async () => {
    await saveRules([
      { priority: 1, unit: "HOURS", amount: 4 },
      { priority: 2, unit: "BUSINESS_DAYS", amount: 2 },
    ]);

    const withoutPriority = await createIssue({ title: "Pomysł na regał" });
    expect(withoutPriority.sla).toBeNull();

    const urgent = await createIssue({ title: "Awaria wózka widłowego", priority: 1 });
    expect(urgent.sla).toMatchObject({ status: "ON_TRACK", breachedAt: null });
    const startedAt = Date.parse(urgent.sla.startedAt);
    expect(Date.parse(urgent.sla.dueAt) - startedAt).toBe(4 * 3_600_000);

    const high = await patchIssue(urgent.id, { priority: 2 });
    expect(high.sla.startedAt).toBe(urgent.sla.startedAt);
    // 2 dni robocze to co najmniej 48 godzin (więcej, gdy po drodze jest weekend)
    expect(Date.parse(high.sla.dueAt) - startedAt).toBeGreaterThanOrEqual(48 * 3_600_000);

    const low = await patchIssue(urgent.id, { priority: 4 });
    expect(low.sla).toBeNull();
  });

  it("zadanie w tle ostrzega po 80% czasu i zapisuje przekroczenie z wpisami systemowymi w skrzynce osoby przypisanej", async () => {
    await saveRules([{ priority: 1, unit: "HOURS", amount: 4 }]);
    const atRisk = await createIssue({ title: "Dostawa palet", priority: 1, assigneeAccountId: anna.accountId });
    const late = await createIssue({ title: "Zwrot towaru", priority: 1, assigneeAccountId: anna.accountId });
    const unassigned = await createIssue({ title: "Przegląd regałów", priority: 1 });
    await shiftSla(atRisk.id, 210, 30);
    await shiftSla(late.id, 300, -60);
    await shiftSla(unassigned.id, 300, -60);

    const summary = await runSlaJobOnce({ organizationIds: [acme.id] });
    expect(summary).toMatchObject({
      organizationsProcessed: 1,
      organizationsFailed: 0,
      issuesWarned: 1,
      issuesBreached: 2,
    });

    const inbox = await call(inboxRoute.GET, "/inbox?filter=all", { token: annaToken });
    const slaItems = (inbox.body.data as AnyRecord[])
      .filter((item) => item.kind.startsWith("SLA_"))
      .map((item) => ({ kind: item.kind, issueId: item.issueId, actorAccountId: item.actorAccountId }));
    expect(slaItems).toEqual(
      expect.arrayContaining([
        { kind: "SLA_WARNING", issueId: atRisk.id, actorAccountId: null },
        { kind: "SLA_BREACHED", issueId: late.id, actorAccountId: null },
      ]),
    );
    expect(slaItems).toHaveLength(2);

    expect(await listIssueIds("&sla=at_risk")).toEqual([atRisk.id]);
    expect((await listIssueIds("&sla=breached")).sort()).toEqual([late.id, unassigned.id].sort());
    expect((await listIssueIds("&sort=sla")).at(-1)).toBe(atRisk.id);

    const second = await runSlaJobOnce({ organizationIds: [acme.id] });
    expect(second).toMatchObject({ issuesWarned: 0, issuesBreached: 0 });
  });
});
