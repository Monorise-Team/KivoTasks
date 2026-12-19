/**
 * Testy tras importu zadań z CSV i Jiry etapu 4f-1 (KivoTasks#110, ADR-0103) na prawdziwych handlerach Next.js
 * z atrapą `createFakeCore` na prawdziwym PostgreSQL z RLS.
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
import * as importUndoRoute from "@/app/api/v1/imports/[importId]/undo/route";
import * as inboxRoute from "@/app/api/v1/inbox/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as teamImportsPreviewRoute from "@/app/api/v1/teams/[teamId]/imports/preview/route";
import * as teamImportsRoute from "@/app/api/v1/teams/[teamId]/imports/route";
import * as teamLabelsRoute from "@/app/api/v1/teams/[teamId]/labels/route";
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
import { invalidateOrganizationTimeZoneCache } from "@/server/organization-time-zone";
import { invalidatePermissionCache } from "@/server/permissions";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.imports.test";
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

let ola: CreatedEmployeeWithAccount; // Owner (tworzy zespoły)
let anna: CreatedEmployeeWithAccount; // Członek MAG: issues.read + issues.write (bez teams.manage)
let liderMag: CreatedEmployeeWithAccount; // Kierownik MAG: issues.read + issues.write + teams.manage

let annaToken: string;
let liderMagToken: string;

async function setupSession(employee: CreatedEmployeeWithAccount) {
  const coreToken = await acme.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: acme.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-imports-test",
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
    await tx.inboxItem.deleteMany({});
    await tx.issueSubscriber.deleteMany({});
    await tx.issueEvent.deleteMany({});
    await tx.issueLabel.deleteMany({});
    await tx.issue.updateMany({ data: { parentId: null } });
    await tx.issue.deleteMany({});
    await tx.importBatch.deleteMany({});
    await tx.label.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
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

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");

  unitMagId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;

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
    unitIds: [unitMagId],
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
  vi.restoreAllMocks();
  setCoreRetryForTests();
  await getDb().$disconnect();
});

const JIRA_SAMPLE = [
  "Summary,Issue key,Description,Status,Priority,Assignee,Labels,Labels,Due date,Created,Resolved",
  'Przegląd wózka,WH-101,"Sprawdzić hamulce\nSprawdzić opony",To Do,High,Anna Magazynowa,Sprzęt,BHP,20/Dec/26,10/Dec/26 2:30 PM,',
  "Zamknięty audyt,WH-102,Raport gotowy,Done,Low,Anna Magazynowa,Audyt,,15/Dec/26,01/Dec/26 9:00 AM,05/Dec/26 5:00 PM",
  ",WH-103,Pusty tytuł,To Do,Medium,,,,,,",
].join("\n");

describe("Import zadań z CSV i Jiry API (etap 4f-1, KivoTasks#110)", () => {
  it("wykonuje podgląd, importuje zadania z numerami, etykietami i kluczem bez wpisów w skrzynce, zwraca listę i cofa import", async () => {
    // 1. Podgląd
    const previewRes = await call(
      teamImportsPreviewRoute.POST,
      `/teams/${unitMagId}/imports/preview`,
      {
        method: "POST",
        token: liderMagToken,
        body: { fileName: "jira-mag.csv", content: JIRA_SAMPLE },
      },
      { teamId: unitMagId },
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data).toMatchObject({
      source: "JIRA",
      fileName: "jira-mag.csv",
      delimiter: ",",
      rowCount: 3,
      importableCount: 2,
      skippedCount: 1,
    });

    // 2. Import
    const createRes = await call(
      teamImportsRoute.POST,
      `/teams/${unitMagId}/imports`,
      {
        method: "POST",
        token: liderMagToken,
        body: { fileName: "jira-mag.csv", content: JIRA_SAMPLE },
      },
      { teamId: unitMagId },
    );
    expect(createRes.status).toBe(201);
    const batch = createRes.body.data;
    expect(batch).toMatchObject({
      teamId: unitMagId.toLowerCase(),
      source: "JIRA",
      status: "COMPLETED",
      fileName: "jira-mag.csv",
      rowCount: 3,
      importedCount: 2,
      skippedCount: 1,
      createdLabelCount: 3,
      activeIssueCount: 2,
      undoneAt: null,
      undoneByAccountId: null,
    });
    const importId = batch.id as string;

    // 3. Zadania istnieją z kolejnymi numerami, etykietami i importKey
    const firstIssue = await call(issueByIdRoute.GET, "/issues/MAG-1", { token: liderMagToken }, { issueId: "MAG-1" });
    expect(firstIssue.status).toBe(200);
    expect(firstIssue.body.data).toMatchObject({
      identifier: "MAG-1",
      number: 1,
      title: "Przegląd wózka",
      priority: 2,
      assigneeAccountId: anna.accountId.toLowerCase(),
      importSource: "JIRA",
      importKey: "WH-101",
      dueDate: "2026-12-20",
    });
    expect((firstIssue.body.data.labels as { name: string }[]).map((l) => l.name).sort()).toEqual(["BHP", "Sprzęt"]);

    const secondIssue = await call(issueByIdRoute.GET, "/issues/MAG-2", { token: liderMagToken }, { issueId: "MAG-2" });
    expect(secondIssue.status).toBe(200);
    expect(secondIssue.body.data).toMatchObject({
      identifier: "MAG-2",
      number: 2,
      title: "Zamknięty audyt",
      importSource: "JIRA",
      importKey: "WH-102",
    });

    // Brak wpisów w skrzynce osoby przypisanej po imporcie
    const annaInbox = await call(inboxRoute.GET, "/inbox", { token: annaToken });
    expect(annaInbox.status).toBe(200);
    expect(annaInbox.body.data).toEqual([]);

    // 4. Lista importów
    const listRes = await call(
      teamImportsRoute.GET,
      `/teams/${unitMagId}/imports`,
      { token: liderMagToken },
      { teamId: unitMagId },
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.imports).toHaveLength(1);
    expect(listRes.body.data.imports[0]).toMatchObject({
      id: importId,
      status: "COMPLETED",
      activeIssueCount: 2,
    });

    // 5. Cofnięcie importu: zadania usunięte, etykiety zostają, ponowne cofnięcie daje 409
    const undoRes = await call(
      importUndoRoute.POST,
      `/imports/${importId}/undo`,
      { method: "POST", token: liderMagToken },
      { importId },
    );
    expect(undoRes.status).toBe(200);
    expect(undoRes.body.data).toMatchObject({
      id: importId,
      status: "UNDONE",
      activeIssueCount: 0,
      undoneByAccountId: liderMag.accountId.toLowerCase(),
    });
    expect(undoRes.body.data.undoneAt).not.toBeNull();

    const issuesAfterUndo = await call(issuesRoute.GET, `/issues?teamId=${unitMagId}&includeCompleted=true`, {
      token: liderMagToken,
    });
    expect(issuesAfterUndo.status).toBe(200);
    expect(issuesAfterUndo.body.data).toEqual([]);

    const labelsAfterUndo = await call(
      teamLabelsRoute.GET,
      `/teams/${unitMagId}/labels`,
      { token: liderMagToken },
      { teamId: unitMagId },
    );
    expect(labelsAfterUndo.status).toBe(200);
    expect(labelsAfterUndo.body.data.labels).toHaveLength(3);

    const secondUndo = await call(
      importUndoRoute.POST,
      `/imports/${importId}/undo`,
      { method: "POST", token: liderMagToken },
      { importId },
    );
    expect(secondUndo.status).toBe(409);
    expect(secondUndo.body.error.code).toBe("CONFLICT");
    expect(secondUndo.body.error.message).toBe("Ten import został już cofnięty");
  });

  it("odrzuca 403 dla członka zespołu bez uprawnienia teams.manage", async () => {
    const previewForbidden = await call(
      teamImportsPreviewRoute.POST,
      `/teams/${unitMagId}/imports/preview`,
      {
        method: "POST",
        token: annaToken,
        body: { fileName: "zadania.csv", content: "Tytuł\nZadanie 1" },
      },
      { teamId: unitMagId },
    );
    expect(previewForbidden.status).toBe(403);
    expect(previewForbidden.body.error.code).toBe("PERMISSION_DENIED");

    const createForbidden = await call(
      teamImportsRoute.POST,
      `/teams/${unitMagId}/imports`,
      {
        method: "POST",
        token: annaToken,
        body: { fileName: "zadania.csv", content: "Tytuł\nZadanie 1" },
      },
      { teamId: unitMagId },
    );
    expect(createForbidden.status).toBe(403);
    expect(createForbidden.body.error.code).toBe("PERMISSION_DENIED");

    const listForbidden = await call(
      teamImportsRoute.GET,
      `/teams/${unitMagId}/imports`,
      { token: annaToken },
      { teamId: unitMagId },
    );
    expect(listForbidden.status).toBe(403);
    expect(listForbidden.body.error.code).toBe("PERMISSION_DENIED");
  });
});
