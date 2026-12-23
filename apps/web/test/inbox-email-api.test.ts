/**
 * Testy e-maili o wpisach w skrzynce i przypomnień o terminach (K-14, KivoTasks#146) na prawdziwych handlerach
 * Next.js z atrapą `createFakeCore` na prawdziwym PostgreSQL z RLS: kolejka `inbox_email_outbox` wypełniana przez
 * wyzwalacz, wysyłka przez Core w osobnych kategoriach, pominięcie usuniętych komentarzy oraz przypomnienia
 * `DUE_SOON` i `OVERDUE` w dniach roboczych firmy.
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
import * as commentByIdRoute from "@/app/api/v1/issues/[issueId]/comments/[commentId]/route";
import * as commentsRoute from "@/app/api/v1/issues/[issueId]/comments/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as inboxRoute from "@/app/api/v1/inbox/route";
import * as preferenceByCategoryRoute from "@/app/api/v1/me/notification-preferences/[category]/route";
import * as preferencesRoute from "@/app/api/v1/me/notification-preferences/route";
import * as teamsRoute from "@/app/api/v1/teams/route";
import { getAuth, requireUser } from "@/server/auth";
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
import { runDueRemindersJobOnce } from "@/server/due-reminders-job";
import { runInboxEmailJobOnce } from "@/server/inbox-email-job";
import {
  listMyNotificationPreferences,
  updateMyNotificationPreference,
  type PreferencesCoreClient,
} from "@/server/notification-preferences-service";
import { invalidatePermissionCache } from "@/server/permissions";
import { setSlaClockProviderForTests, weekendOnlySlaClock } from "@/server/sla-clock";
import {
  createFakeCoreWithUnitsFetch,
  type CapturedNotificationRequest,
  type NotificationFault,
} from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.inbox-email.test";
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
let captured: CapturedNotificationRequest[] = [];
let notificationFault: NotificationFault | null = null;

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
    sessionId: "sesja-inbox-email-test",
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
    await tx.$executeRaw`DELETE FROM "public"."inbox_email_outbox"`;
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

  captured = [];
  notificationFault = null;
  vi.spyOn(globalThis, "fetch").mockImplementation(
    createFakeCoreWithUnitsFetch(fakeCore, {
      onNotification: (request) => captured.push(request),
      getNotificationFault: () => notificationFault,
    }),
  );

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

async function addComment(issueId: string, text: string, token: string): Promise<AnyRecord> {
  const response = await call(
    commentsRoute.POST,
    `/issues/${issueId}/comments`,
    { method: "POST", token, body: { body: text } },
    { issueId },
  );
  expect(response.status).toBe(201);
  return response.body.data;
}

const deliverEmails = (now?: Date) => runInboxEmailJobOnce({ organizationIds: [acme.id], ...(now ? { now } : {}) });

/** Godzina czasu warszawskiego w grudniu (UTC+1). */
const warsaw = (ymd: string, hhmm: string) => new Date(`${ymd}T${hhmm}:00+01:00`);

async function inboxKinds(token: string): Promise<{ kind: string; dueDate: string | null }[]> {
  const response = await call(inboxRoute.GET, "/inbox", { token });
  expect(response.status).toBe(200);
  return (response.body.data as AnyRecord[]).map((item) => ({ kind: item.kind, dueDate: item.dueDate }));
}

async function completedStateId(): Promise<string> {
  const rows = await withUser(
    getDb(),
    { organizationId: acme.id, accountId: ola.accountId },
    (tx) =>
      tx.$queryRaw<{ id: string }[]>`
      SELECT "id"::text AS "id" FROM "public"."workflow_states"
      WHERE "team_id" = ${unitMagId}::uuid AND "category" = 'COMPLETED'::"public"."WorkflowStateCategory"
      ORDER BY "position" ASC LIMIT 1
    `,
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

describe("E-maile o wpisach w skrzynce i przypomnienia o terminach (K-14, KivoTasks#146)", () => {
  it("wzmianka i komentarz w obserwowanym zadaniu idą e-mailem w osobnych kategoriach z fragmentem komentarza", async () => {
    // Lider tworzy zadanie (obserwuje je), Anna wspomina Lidera, potem Lider odpowiada bez wzmianki
    const issue = await createIssue({ title: "Sprawdzić skaner" });
    await addComment(
      issue.id,
      `@[Lider Magazynu](${liderMag.accountId}) sprawdzisz **baterię** w skanerze?`,
      annaToken,
    );

    expect(await deliverEmails()).toMatchObject({ sent: 1, rescheduled: 0, failed: 0 });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      organizationId: acme.id,
      body: {
        recipientAccountId: liderMag.accountId,
        category: "kivotasks.mentions",
        title: "Anna Magazynowa wspomina o Tobie w MAG-1",
        body: "Komentarz w zadaniu „Sprawdzić skaner” w zespole Magazyn:\n\n„@Lider Magazynu sprawdzisz baterię w skanerze?”",
        actionUrl: "http://kivotasks.localhost:3500/issue/MAG-1",
        push: { body: "Wzmianka o Tobie w MAG-1", path: "/issue/MAG-1" },
      },
    });

    // Anna obserwuje zadanie po swoim komentarzu, więc odpowiedź Lidera to dla niej COMMENTED
    await addComment(issue.id, "Tak, jutro rano.", liderMagToken);
    expect(await deliverEmails()).toMatchObject({ sent: 1 });
    expect(captured[1]).toMatchObject({
      body: {
        recipientAccountId: anna.accountId,
        category: "kivotasks.comments",
        title: "Nowy komentarz w MAG-1",
        body: "Lider Magazynu dodaje komentarz w obserwowanym zadaniu „Sprawdzić skaner” w zespole Magazyn:\n\n„Tak, jutro rano.”",
      },
    });
    expect(captured[1]?.idempotencyKey).not.toBe(captured[0]?.idempotencyKey);
  });

  it("nie wysyła e-maila o komentarzu usuniętym przed wysyłką", async () => {
    const issue = await createIssue({ title: "Komentarz do usunięcia" });
    const comment = await addComment(issue.id, `@[Lider Magazynu](${liderMag.accountId}) pomyłka`, annaToken);
    const removed = await call(
      commentByIdRoute.DELETE,
      `/issues/${issue.id}/comments/${comment.id}`,
      { method: "DELETE", token: annaToken },
      { issueId: issue.id, commentId: comment.id },
    );
    expect(removed.status).toBe(204);

    expect(await deliverEmails()).toMatchObject({ sent: 0, failed: 1 });
    expect(captured).toHaveLength(0);
  });

  it("przypomina osobie przypisanej o terminie dzień roboczy przed i po terminie, raz na termin", async () => {
    // Termin w poniedziałek 21.12.2026: przypomnienie w piątek 18.12 od 9:00, po terminie we wtorek 22.12 od 9:00
    const open = await createIssue({
      title: "Raport roczny",
      assigneeAccountId: anna.accountId,
      dueDate: "2026-12-21",
    });
    const done = await createIssue({ title: "Zrobione", assigneeAccountId: anna.accountId, dueDate: "2026-12-21" });
    await createIssue({ title: "Bez osoby", dueDate: "2026-12-21" });
    const response = await call(
      issueByIdRoute.PATCH,
      `/issues/${done.id}`,
      { method: "PATCH", token: liderMagToken, body: { stateId: await completedStateId() } },
      { issueId: done.id },
    );
    expect(response.status).toBe(200);
    // E-mail o przypisaniu nie przeszkadza w dalszych asercjach
    await deliverEmails();
    captured = [];

    expect(await runDueRemindersJobOnce({ organizationIds: [acme.id], now: warsaw("2026-12-18", "08:30") })).toEqual({
      organizationsProcessed: 1,
      organizationsFailed: 0,
      remindersCreated: 0,
    });
    expect(
      await runDueRemindersJobOnce({ organizationIds: [acme.id], now: warsaw("2026-12-18", "09:05") }),
    ).toMatchObject({ remindersCreated: 1 });
    // Kolejny przebieg (także w weekend) nie dubluje przypomnienia
    expect(
      await runDueRemindersJobOnce({ organizationIds: [acme.id], now: warsaw("2026-12-19", "11:00") }),
    ).toMatchObject({ remindersCreated: 0 });

    expect(await deliverEmails()).toMatchObject({ sent: 1 });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      body: {
        recipientAccountId: anna.accountId,
        category: "kivotasks.deadlines",
        title: `Zbliża się termin ${open.identifier}`,
        body: "Termin zadania „Raport roczny” w zespole Magazyn: poniedziałek, 21 grudnia 2026.",
      },
    });

    // W dniu terminu nic, po terminie przypomnienie o otwartym zadaniu
    expect(
      await runDueRemindersJobOnce({ organizationIds: [acme.id], now: warsaw("2026-12-21", "15:00") }),
    ).toMatchObject({ remindersCreated: 0 });
    expect(
      await runDueRemindersJobOnce({ organizationIds: [acme.id], now: warsaw("2026-12-22", "09:00") }),
    ).toMatchObject({ remindersCreated: 1 });
    expect(await deliverEmails()).toMatchObject({ sent: 1 });
    expect(captured[1]?.body).toMatchObject({
      category: "kivotasks.deadlines",
      title: `Minął termin ${open.identifier}`,
    });

    const kinds = await inboxKinds(annaToken);
    expect(kinds.filter((item) => item.kind === "DUE_SOON" || item.kind === "OVERDUE")).toEqual(
      expect.arrayContaining([
        { kind: "DUE_SOON", dueDate: "2026-12-21" },
        { kind: "OVERDUE", dueDate: "2026-12-21" },
      ]),
    );
    expect(kinds.filter((item) => item.kind === "DUE_SOON" || item.kind === "OVERDUE")).toHaveLength(2);

    // Nowy termin to nowe przypomnienie
    await call(
      issueByIdRoute.PATCH,
      `/issues/${open.id}`,
      { method: "PATCH", token: liderMagToken, body: { dueDate: "2026-12-28" } },
      { issueId: open.id },
    );
    expect(
      await runDueRemindersJobOnce({ organizationIds: [acme.id], now: warsaw("2026-12-25", "09:30") }),
    ).toMatchObject({ remindersCreated: 1 });
  });

  it("ustawienia powiadomień: tylko kategorie KivoTasks w stałej kolejności, e-mail i telefon zmieniane osobno", async () => {
    const corePreference = (category: string, enabled = true, pushEnabled: boolean | null = true) => ({
      category,
      channel: "notifications" as const,
      name: `Nazwa ${category}`,
      description: `Opis ${category}`,
      enabled,
      pushEnabled,
      optional: true,
      product: category.startsWith("kivotasks.") ? ("kivotasks" as const) : ("timotime" as const),
    });
    const updates: unknown[] = [];
    const fakePreferencesCore = {
      listMyNotificationPreferences: async () => [
        corePreference("kivotasks.sla"),
        corePreference("timotime.reminders"),
        corePreference("kivotasks.mentions", false),
        corePreference("kivotasks.assignments"),
        corePreference("kivotasks.deadlines"),
        corePreference("kivotasks.comments", true, null),
      ],
      updateMyNotificationPreference: async (args: {
        path: { category: string };
        body: { enabled?: boolean; pushEnabled?: boolean };
      }) => {
        updates.push({ category: args.path.category, ...args.body });
        return corePreference(args.path.category, args.body.enabled, args.body.pushEnabled);
      },
    } as unknown as PreferencesCoreClient;

    const caller = await requireUser(
      new NextRequest(`${BASE}/me/notification-preferences`, {
        headers: { host: "kivo.localhost:3500", authorization: `Bearer ${annaToken}` },
      }),
    );
    const list = await listMyNotificationPreferences(caller, { core: fakePreferencesCore });
    expect(list.preferences.map((item) => [item.category, item.enabled, item.pushEnabled])).toEqual([
      ["kivotasks.assignments", true, true],
      ["kivotasks.mentions", false, true],
      ["kivotasks.comments", true, null],
      ["kivotasks.deadlines", true, true],
      ["kivotasks.sla", true, true],
    ]);

    const updated = await updateMyNotificationPreference(
      caller,
      "kivotasks.comments",
      { enabled: false },
      { core: fakePreferencesCore },
    );
    expect(updated).toMatchObject({ category: "kivotasks.comments", enabled: false });
    expect(
      await updateMyNotificationPreference(
        caller,
        "kivotasks.sla",
        { pushEnabled: false },
        { core: fakePreferencesCore },
      ),
    ).toMatchObject({ enabled: true, pushEnabled: false });
    // Pominięte pole nie trafia do Core, więc zmiana telefonu nie rusza e-maila
    expect(updates).toEqual([
      { category: "kivotasks.comments", enabled: false },
      { category: "kivotasks.sla", pushEnabled: false },
    ]);
    await expect(
      updateMyNotificationPreference(caller, "timotime.reminders", { enabled: false }, { core: fakePreferencesCore }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      updateMyNotificationPreference(caller, "kivotasks.sla", { enabled: "nie" }, { core: fakePreferencesCore }),
    ).rejects.toThrow();
    await expect(
      updateMyNotificationPreference(caller, "kivotasks.sla", {}, { core: fakePreferencesCore }),
    ).rejects.toThrow();
    expect(updates).toHaveLength(2);

    // Token Bearer nie ma sesji przeglądarki z tokenem do Core
    const bearerList = await call(preferencesRoute.GET, "/me/notification-preferences", { token: annaToken });
    expect(bearerList.status).toBe(403);
    const bearerUpdate = await call(
      preferenceByCategoryRoute.PUT,
      "/me/notification-preferences/kivotasks.sla",
      { method: "PUT", token: annaToken, body: { enabled: false } },
      { category: "kivotasks.sla" },
    );
    expect(bearerUpdate.status).toBe(403);
  });
});
