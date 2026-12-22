/**
 * Testy czasu pracy na zadaniach (K-09, ADR-0115) na prawdziwych handlerach Next.js z atrapą `createFakeCore`
 * na prawdziwym PostgreSQL z RLS: ręczne wpisy z limitem 24 godzin dziennie, licznik z przełączaniem i podziałem
 * o północy w strefie firmy, zatrzymanie po 12 godzinach, widoczność (zespół, `time.read`, gość projektu), sumy
 * projektu oraz dzienne sumy osób wysyłane przez outbox do kanału zdarzeń Core.
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`).
 */
import type { Authenticated, Session } from "@monorise-team/auth/next";
import { organizationEmployeeAnonymized, uuidv7 } from "@monorise-team/events";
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
import * as cycleTimeTotalRoute from "@/app/api/v1/cycles/[cycleId]/time-total/route";
import * as inboxRoute from "@/app/api/v1/inbox/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issueTimeRoute from "@/app/api/v1/issues/[issueId]/time/route";
import * as issueTimerRoute from "@/app/api/v1/issues/[issueId]/timer/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as myTimerRoute from "@/app/api/v1/me/timer/route";
import * as projectTimeTotalRoute from "@/app/api/v1/projects/[projectId]/time-total/route";
import * as projectsRoute from "@/app/api/v1/projects/route";
import * as teamsRoute from "@/app/api/v1/teams/route";
import * as timeEntryRoute from "@/app/api/v1/time-entries/[entryId]/route";
import { getAuth } from "@/server/auth";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryNamesCache } from "@/server/core-directory";
import {
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventPoller } from "@/server/event-feed";
import {
  invalidateOrganizationTimeZoneCache,
  setOrganizationTimeZoneCoreForTests,
  type OrganizationTimeZoneCoreClient,
} from "@/server/organization-time-zone";
import { invalidatePermissionCache, formatProjectResourceId } from "@/server/permissions";
import { setTimeNowForTests } from "@/server/time-service";
import { runTimerJobOnce } from "@/server/timer-job";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.time.test";
const CLIENT_ID = "kivotasks-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const FEED_CURSOR_ID = "test-time-api";
const DAILY_TOTAL_EVENT = "kivotasks.time_log.daily_total_changed";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
type TestEnvelope = { data: any; meta: any; error: any };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
type AnyRecord = any;

function call<P>(
  handler: (request: NextRequest, context: { params: Promise<P> }) => Promise<Response>,
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
  params = {} as P,
) {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { host: "kivo.localhost:3500" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.token) {
    headers.authorization = `Bearer ${init.token}`;
  } else if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers.origin = API;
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

const stubTimeZoneCore: OrganizationTimeZoneCoreClient = {
  async getProductDirectoryOrganization({ query }) {
    return {
      id: query.organizationId,
      name: "Acme",
      status: "ACTIVE",
      timeZone: "Europe/Warsaw",
      defaultWorkSchedule: { 1: 8, 2: 8, 3: 8, 4: 8, 5: 8 },
    };
  },
};

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let unitMagId: string;
let unitFinId: string;
let unitSalesId: string;

let ola: CreatedEmployeeWithAccount; // Właścicielka firmy (tworzy zespoły i projekty)
let anna: CreatedEmployeeWithAccount; // Członek MAG: issues.read, issues.write, time.log
let lider: CreatedEmployeeWithAccount; // Kierownik MAG: jak Anna oraz time.read
let marek: CreatedEmployeeWithAccount; // Podgląd MAG: tylko issues.read
let piotr: CreatedEmployeeWithAccount; // Członek FIN, bez dostępu do MAG
let gosc: CreatedEmployeeWithAccount; // Sprzedaż: gość projektu (issues.read w zakresie RESOURCE)

let annaToken: string;
let liderToken: string;
let marekToken: string;
let piotrToken: string;
let currentNow: Date;

async function setupSession(employee: CreatedEmployeeWithAccount) {
  const coreToken = await acme.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: acme.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-time-test",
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
    await tx.$executeRaw`DELETE FROM "public"."issue_timers"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_time_entries"`;
    await tx.$executeRaw`DELETE FROM "public"."inbox_items"`;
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
  await getDb().eventFeedCursor.deleteMany({ where: { id: FEED_CURSOR_ID } });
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
  setOrganizationTimeZoneCoreForTests(stubTimeZoneCore);
  // Zegar czasu pracy w przeszłości: outbox wysyła wiersze, których termin próby już minął
  currentNow = new Date("2026-12-09T10:00:00.000Z"); // środa 09.12.2026, 11:00 w Europe/Warsaw
  setTimeNowForTests(() => currentNow);

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  unitMagId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;
  unitFinId = acme.addUnit({ name: "Finanse", type: "TEAM" }).id;
  unitSalesId = acme.addUnit({ name: "Sprzedaż", type: "TEAM" }).id;

  const keys = KIVOTASKS_PERMISSIONS.keys;
  const memberRoleId = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [keys["issues.read"], keys["issues.write"], keys["time.log"]],
  }).id;
  const managerRoleId = acme.addRole({
    name: "Kierownik zespołu",
    product: "kivotasks",
    permissions: [keys["issues.read"], keys["issues.write"], keys["time.log"], keys["time.read"]],
  }).id;
  const viewerRoleId = acme.addRole({
    name: "Podgląd",
    product: "kivotasks",
    permissions: [keys["issues.read"]],
  }).id;

  ola = acme.addEmployee({
    firstName: "Ola",
    lastName: "Właścicielka",
    isOwner: true,
    unitIds: [unitMagId, unitFinId],
  });
  anna = acme.addEmployee({ firstName: "Anna", lastName: "Magazynowa", products: ["kivotasks"], unitIds: [unitMagId] });
  lider = acme.addEmployee({ firstName: "Lider", lastName: "Magazynu", products: ["kivotasks"], unitIds: [unitMagId] });
  marek = acme.addEmployee({
    firstName: "Marek",
    lastName: "Podglądowy",
    products: ["kivotasks"],
    unitIds: [unitMagId],
  });
  piotr = acme.addEmployee({
    firstName: "Piotr",
    lastName: "Finansowy",
    products: ["kivotasks"],
    unitIds: [unitFinId],
  });
  gosc = acme.addEmployee({
    firstName: "Gość",
    lastName: "Sprzedaży",
    products: ["kivotasks"],
    unitIds: [unitSalesId],
  });

  acme.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitMagId } });
  acme.assignRole({ accountId: lider.accountId, roleId: managerRoleId, scope: { type: "UNIT", unitId: unitMagId } });
  acme.assignRole({ accountId: marek.accountId, roleId: viewerRoleId, scope: { type: "UNIT", unitId: unitMagId } });
  acme.assignRole({ accountId: piotr.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitFinId } });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(ola);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitMagId, key: "MAG" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitFinId, key: "FIN" } });
  restore();

  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  liderToken = await acme.signUserToken(lider.accountId, { audience: API });
  marekToken = await acme.signUserToken(marek.accountId, { audience: API });
  piotrToken = await acme.signUserToken(piotr.accountId, { audience: API });
});

afterEach(async () => {
  await cleanupOrg(acme.id, ola.accountId);
  // Zlecenie z testu nie może czekać w bazie na pętlę innego testu
  await getDb().personRemoval.updateMany({ where: { organizationId: acme.id }, data: { confirmedAt: new Date() } });
  setTimeNowForTests(null);
  setOrganizationTimeZoneCoreForTests(null);
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(async () => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
  await getDb().$disconnect();
});

async function createIssue(body: Record<string, unknown> = {}, token = liderToken): Promise<AnyRecord> {
  const response = await call(issuesRoute.POST, "/issues", {
    method: "POST",
    token,
    body: { teamId: unitMagId, title: "Inwentaryzacja regału A", ...body },
  });
  expect(response.status).toBe(201);
  return response.body.data;
}

function getIssueTime(issueId: string, token: string) {
  return call(issueTimeRoute.GET, `/issues/${issueId}/time`, { token }, { issueId });
}

function logTime(issueId: string, token: string, body: Record<string, unknown>) {
  return call(issueTimeRoute.POST, `/issues/${issueId}/time`, { method: "POST", token, body }, { issueId });
}

function startTimer(issueId: string, token: string) {
  return call(issueTimerRoute.POST, `/issues/${issueId}/timer`, { method: "POST", token }, { issueId });
}

/** Dzienne sumy osoby z kanału atrapy Core (w kolejności wysyłki). */
function dailyTotals(employeeId: string): AnyRecord[] {
  return fakeCore
    .publishedEvents()
    .filter((event) => event.type === DAILY_TOTAL_EVENT && event.organizationId === acme.id)
    .filter((event) => (event.data as AnyRecord).employeeId === employeeId);
}

describe("czas pracy na zadaniach (K-09, ADR-0115)", () => {
  it("zapisuje ręczne wpisy z limitem 24 godzin dziennie, pokazuje cudze wpisy tylko z time.read i wysyła dzienne sumy", async () => {
    const issue = await createIssue();

    const created = await logTime(issue.id, annaToken, {
      workDate: "2026-12-08",
      minutes: 90,
      note: " Liczenie palet ",
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      issueId: issue.id,
      person: { accountId: anna.accountId, name: "Anna Magazynowa" },
      workDate: "2026-12-08",
      minutes: 90,
      note: "Liczenie palet",
      source: "MANUAL",
      canEdit: true,
    });
    expect((await logTime(issue.id, liderToken, { workDate: "2026-12-08", minutes: 30 })).status).toBe(201);

    // Anna widzi sumę zadania i tylko własne wpisy, kierownik z time.read także wpisy Anny
    const annaView = await getIssueTime(issue.id, annaToken);
    expect(annaView.status).toBe(200);
    expect(annaView.body.data).toMatchObject({ totalMinutes: 120, myMinutes: 90, canLog: true, canViewOthers: false });
    expect(annaView.body.data.entries).toHaveLength(1);
    const liderView = await getIssueTime(issue.id, liderToken);
    expect(liderView.body.data).toMatchObject({ totalMinutes: 120, myMinutes: 30, canViewOthers: true });
    expect(liderView.body.data.entries).toHaveLength(2);
    const annaEntryForLider = liderView.body.data.entries.find((entry: AnyRecord) => entry.id === created.body.data.id);
    expect(annaEntryForLider).toMatchObject({ canEdit: false, person: { name: "Anna Magazynowa" } });

    // Walidacja: zero minut, przyszły dzień w strefie firmy i więcej niż 24 godziny w dniu
    expect((await logTime(issue.id, annaToken, { workDate: "2026-12-08", minutes: 0 })).status).toBe(422);
    expect((await logTime(issue.id, annaToken, { workDate: "2026-12-10", minutes: 30 })).status).toBe(422);
    const overLimit = await logTime(issue.id, annaToken, { workDate: "2026-12-08", minutes: 1351 });
    expect(overLimit.status).toBe(422);
    expect(overLimit.body.error.details[0].message).toContain("22 h 30 min");
    expect((await logTime(issue.id, annaToken, { workDate: "2026-12-08", minutes: 1350 })).status).toBe(201);

    // Zmiana i usunięcie: tylko własne wpisy, cudzy wpis wygląda jak nieistniejący
    const entryId = created.body.data.id as string;
    const liderPatch = await call(
      timeEntryRoute.PATCH,
      `/time-entries/${entryId}`,
      { method: "PATCH", token: liderToken, body: { minutes: 10 } },
      { entryId },
    );
    expect(liderPatch.status).toBe(404);
    const tooMuch = await call(
      timeEntryRoute.PATCH,
      `/time-entries/${entryId}`,
      { method: "PATCH", token: annaToken, body: { minutes: 91 } },
      { entryId },
    );
    expect(tooMuch.status).toBe(422);
    const patched = await call(
      timeEntryRoute.PATCH,
      `/time-entries/${entryId}`,
      { method: "PATCH", token: annaToken, body: { minutes: 60, note: null } },
      { entryId },
    );
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({ minutes: 60, note: null });
    const removed = await call(
      timeEntryRoute.DELETE,
      `/time-entries/${entryId}`,
      { method: "DELETE", token: annaToken },
      { entryId },
    );
    expect(removed.status).toBe(204);

    // Dzienne sumy Anny w Core: kolejne wersje dnia z bieżącą sumą
    const totals = dailyTotals(anna.employeeId);
    expect(totals.map((event) => (event.data as AnyRecord).minutes)).toEqual([90, 1440, 1410, 1350]);
    expect(totals.map((event) => event.resourceVersion)).toEqual([1, 2, 3, 4]);
    expect(totals[0]).toMatchObject({
      source: "kivotasks",
      resourceType: "employee_day",
      data: { employeeId: anna.employeeId, date: "2026-12-08" },
    });
    expect(dailyTotals(lider.employeeId).map((event) => (event.data as AnyRecord).minutes)).toEqual([30]);
  });

  it("odmawia zapisu bez time.log, ukrywa czas przed innymi zespołami i gośćmi projektu oraz liczy sumę projektu", async () => {
    const restore = await setupSession(ola);
    const project = (
      await call(projectsRoute.POST, "/projects", { method: "POST", body: { name: "Remanent", teamIds: [unitMagId] } })
    ).body.data;
    restore();
    const issue = await createIssue({ projectId: project.id });
    const other = await createIssue({ title: "Poza projektem" });
    expect((await logTime(issue.id, annaToken, { workDate: "2026-12-09", minutes: 45 })).status).toBe(201);
    expect((await logTime(other.id, annaToken, { workDate: "2026-12-09", minutes: 15 })).status).toBe(201);

    // Marek ma tylko podgląd: widzi sumę, nie może zapisać ani uruchomić licznika
    const marekView = await getIssueTime(issue.id, marekToken);
    expect(marekView.body.data).toMatchObject({ totalMinutes: 45, myMinutes: 0, canLog: false, entries: [] });
    expect((await logTime(issue.id, marekToken, { workDate: "2026-12-09", minutes: 5 })).status).toBe(403);
    expect((await startTimer(issue.id, marekToken)).status).toBe(403);

    // Piotr z innego zespołu nie widzi zadania
    expect((await getIssueTime(issue.id, piotrToken)).status).toBe(404);

    // Gość projektu widzi zadanie, ale nie czas pracy
    acme.assignRole({
      accountId: gosc.accountId,
      roleId: acme.addRole({
        name: "Gość projektu",
        product: "kivotasks",
        permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"]],
      }).id,
      scope: { type: "RESOURCE", resourceId: formatProjectResourceId(project.id) },
    });
    invalidatePermissionCache();
    const goscToken = await acme.signUserToken(gosc.accountId, { audience: API });
    const goscIssue = await call(
      issueByIdRoute.GET,
      `/issues/${issue.id}`,
      { token: goscToken },
      { issueId: issue.id },
    );
    expect(goscIssue.status).toBe(200);
    expect((await getIssueTime(issue.id, goscToken)).status).toBe(403);
    const goscTotal = await call(
      projectTimeTotalRoute.GET,
      `/projects/${project.id}/time-total`,
      { token: goscToken },
      { projectId: project.id },
    );
    expect(goscTotal.status).toBe(403);

    const total = await call(
      projectTimeTotalRoute.GET,
      `/projects/${project.id}/time-total`,
      { token: marekToken },
      { projectId: project.id },
    );
    expect(total.status).toBe(200);
    expect(total.body.data).toEqual({ totalMinutes: 45 });
    const missingCycleId = uuidv7();
    const cycleTotal = await call(
      cycleTimeTotalRoute.GET,
      `/cycles/${missingCycleId}/time-total`,
      { token: annaToken },
      { cycleId: missingCycleId },
    );
    expect(cycleTotal.status).toBe(404);
  });

  it("przełącza licznik między zadaniami, dzieli czas o północy w strefie firmy i pomija odcinki krótsze niż minuta", async () => {
    const first = await createIssue({ title: "Rozładunek" });
    const second = await createIssue({ title: "Etykiety" });

    currentNow = new Date("2026-12-08T22:30:00.000Z"); // 23:30 we wtorek w Europe/Warsaw
    const started = await startTimer(first.id, annaToken);
    expect(started.status).toBe(200);
    expect(started.body.data).toMatchObject({
      issueId: first.id,
      identifier: first.identifier,
      startedAt: "2026-12-08T22:30:00.000Z",
      autoStopAt: "2026-12-09T10:30:00.000Z",
    });
    currentNow = new Date("2026-12-08T22:40:00.000Z");
    expect((await startTimer(first.id, annaToken)).body.data.startedAt).toBe("2026-12-08T22:30:00.000Z");

    // Przełączenie o 01:15 w środę zapisuje 30 min we wtorek i 75 min w środę
    currentNow = new Date("2026-12-09T00:15:00.000Z");
    const switched = await startTimer(second.id, annaToken);
    expect(switched.body.data).toMatchObject({ issueId: second.id, startedAt: "2026-12-09T00:15:00.000Z" });
    const firstTime = await getIssueTime(first.id, annaToken);
    expect(firstTime.body.data.totalMinutes).toBe(105);
    expect(
      firstTime.body.data.entries.map((entry: AnyRecord) => [entry.workDate, entry.minutes, entry.source]),
    ).toEqual([
      ["2026-12-09", 75, "TIMER"],
      ["2026-12-08", 30, "TIMER"],
    ]);

    const mine = await call(myTimerRoute.GET, "/me/timer", { token: annaToken });
    expect(mine.body.data).toMatchObject({ issueId: second.id, title: "Etykiety" });

    // 40 sekund to mniej niż minuta: licznik się zatrzymuje bez wpisu
    currentNow = new Date("2026-12-09T00:15:40.000Z");
    const stopped = await call(myTimerRoute.DELETE, "/me/timer", { method: "DELETE", token: annaToken });
    expect(stopped.status).toBe(200);
    expect(stopped.body.data).toMatchObject({ issueId: second.id, entries: [] });
    expect((await call(myTimerRoute.DELETE, "/me/timer", { method: "DELETE", token: annaToken })).status).toBe(404);
    expect((await call(myTimerRoute.GET, "/me/timer", { token: annaToken })).body.data).toBeNull();

    expect(
      dailyTotals(anna.employeeId).map((event) => [(event.data as AnyRecord).date, (event.data as AnyRecord).minutes]),
    ).toEqual([
      ["2026-12-08", 30],
      ["2026-12-09", 75],
    ]);
  });

  it("zatrzymuje licznik po 12 godzinach w zadaniu w tle i zostawia wpis w skrzynce osoby", async () => {
    const issue = await createIssue({ title: "Nocna zmiana" });
    currentNow = new Date("2026-12-07T06:00:00.000Z"); // 07:00 w poniedziałek w Europe/Warsaw
    expect((await startTimer(issue.id, annaToken)).status).toBe(200);

    const early = await runTimerJobOnce({ now: new Date("2026-12-07T17:00:00.000Z"), organizationIds: [acme.id] });
    expect(early.timersStopped).toBe(0);
    const summary = await runTimerJobOnce({ now: new Date("2026-12-07T19:30:00.000Z"), organizationIds: [acme.id] });
    expect(summary).toMatchObject({ organizationsProcessed: 1, organizationsFailed: 0, timersStopped: 1 });

    const time = await getIssueTime(issue.id, annaToken);
    expect(time.body.data.entries.map((entry: AnyRecord) => [entry.workDate, entry.minutes])).toEqual([
      ["2026-12-07", 720],
    ]);
    expect(time.body.data.entries[0].endedAt).toBe("2026-12-07T18:00:00.000Z");
    expect((await call(myTimerRoute.GET, "/me/timer", { token: annaToken })).body.data).toBeNull();

    const inbox = await call(inboxRoute.GET, "/inbox", { token: annaToken });
    expect(inbox.status).toBe(200);
    expect(inbox.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "TIMER_AUTO_STOPPED", issueId: issue.id, actorAccountId: null }),
      ]),
    );
    expect(dailyTotals(anna.employeeId).map((event) => (event.data as AnyRecord).minutes)).toEqual([720]);
  });

  it("po usunięciu zadania wysyła zerową sumę dnia, a po anonimizacji osoby czyści notatki jej wpisów", async () => {
    const kept = await createIssue({ title: "Zostaje" });
    const removedIssue = await createIssue({ title: "Do usunięcia" });
    const keptEntry = (
      await logTime(kept.id, annaToken, { workDate: "2026-12-07", minutes: 20, note: "Prywatna uwaga" })
    ).body.data;
    expect((await logTime(removedIssue.id, annaToken, { workDate: "2026-12-08", minutes: 60 })).status).toBe(201);

    const deleted = await call(
      issueByIdRoute.DELETE,
      `/issues/${removedIssue.id}`,
      { method: "DELETE", token: liderToken },
      { issueId: removedIssue.id },
    );
    expect(deleted.status).toBe(204);
    const lastForDay = dailyTotals(anna.employeeId)
      .filter((event) => (event.data as AnyRecord).date === "2026-12-08")
      .map((event) => [(event.data as AnyRecord).minutes, event.resourceVersion]);
    expect(lastForDay).toEqual([
      [60, 1],
      [0, 2],
    ]);

    fakeCore.appendEvent(
      organizationEmployeeAnonymized.create({
        id: uuidv7(),
        source: "core",
        organizationId: acme.id,
        resourceType: "employee",
        resourceId: anna.employeeId,
        resourceVersion: 99,
        occurredAt: new Date(),
        data: { requestId: uuidv7(), accountId: anna.accountId },
      }),
    );
    const poller = createCoreEventPoller({ db: getDb(), cursorId: FEED_CURSOR_ID });
    await poller.runOnce();

    const time = await getIssueTime(kept.id, annaToken);
    expect(time.body.data.entries).toEqual([expect.objectContaining({ id: keptEntry.id, minutes: 20, note: null })]);
  });
});
