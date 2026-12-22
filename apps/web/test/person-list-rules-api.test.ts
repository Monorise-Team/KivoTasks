/**
 * Testy tras reguł list przyjęć i odejść etapu 5a-1 (KivoTasks#175, ADR-0123) na prawdziwych handlerach Next.js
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
import * as teamPersonListRulesRoute from "@/app/api/v1/teams/[teamId]/person-list-rules/route";
import * as teamPersonListRuleByKindRoute from "@/app/api/v1/teams/[teamId]/person-list-rules/[kind]/route";
import * as teamTemplateByIdRoute from "@/app/api/v1/teams/[teamId]/templates/[templateId]/route";
import * as teamTemplatesRoute from "@/app/api/v1/teams/[teamId]/templates/route";
import * as teamsRoute from "@/app/api/v1/teams/route";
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
import { invalidatePermissionCache } from "@/server/permissions";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.person-list-rules.test";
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
let globex: FakeOrganizationBuilder;

let unitItId: string;
let unitHrId: string;

let ola: CreatedEmployeeWithAccount; // Owner
let orgManager: CreatedEmployeeWithAccount; // teams.manage w zakresie ORGANIZATION
let teamManager: CreatedEmployeeWithAccount; // teams.manage tylko w zespole IT
let anna: CreatedEmployeeWithAccount; // zwykły członek IT (issues.read + issues.write)
let guest: CreatedEmployeeWithAccount; // gość z zakresem RESOURCE
let outsider: CreatedEmployeeWithAccount; // Owner innej firmy (Globex)

let olaToken: string;
let orgManagerToken: string;
let teamManagerToken: string;
let annaToken: string;
let guestToken: string;
let outsiderToken: string;

async function setupSession(org: FakeOrganizationBuilder, employee: CreatedEmployeeWithAccount) {
  const coreToken = await org.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: org.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-person-list-rules-test",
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
    await tx.personListItem.deleteMany({});
    await tx.personList.deleteMany({});
    await tx.personEmployment.deleteMany({});
    await tx.personListRule.deleteMany({});
    await tx.issueTemplateSubtask.deleteMany({});
    await tx.issueTemplateLabel.deleteMany({});
    await tx.issueTemplate.deleteMany({});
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
  resetMachineCoreTokenCache();

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  unitItId = acme.addUnit({ name: "IT", type: "TEAM" }).id;
  unitHrId = acme.addUnit({ name: "Kadry", type: "TEAM" }).id;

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
  const guestRoleId = acme.addRole({
    name: "Gość",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"]],
  }).id;

  ola = acme.addEmployee({ firstName: "Ola", lastName: "Właścicielska", isOwner: true, unitIds: [unitItId, unitHrId] });
  orgManager = acme.addEmployee({
    firstName: "Piotr",
    lastName: "Firmowy",
    products: ["kivotasks"],
    unitIds: [unitItId, unitHrId],
  });
  teamManager = acme.addEmployee({
    firstName: "Marek",
    lastName: "Lider",
    products: ["kivotasks"],
    unitIds: [unitItId],
  });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Członek",
    products: ["kivotasks"],
    unitIds: [unitItId],
  });
  guest = acme.addEmployee({
    firstName: "Gosia",
    lastName: "Gość",
    products: ["kivotasks"],
  });

  acme.assignRole({ accountId: orgManager.accountId, roleId: managerRoleId, scope: { type: "ORGANIZATION" } });
  acme.assignRole({
    accountId: teamManager.accountId,
    roleId: managerRoleId,
    scope: { type: "UNIT", unitId: unitItId },
  });
  acme.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitItId } });
  acme.assignRole({
    accountId: guest.accountId,
    roleId: guestRoleId,
    scope: { type: "RESOURCE", resourceId: "project:019a0000-0000-7000-8000-000000000099" },
  });

  globex = fakeCore.organization({ name: "Globex", domain: "globex.test" });
  globex.grantEntitlement("kivotasks");
  outsider = globex.addEmployee({ firstName: "Celina", lastName: "Obca", isOwner: true });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(acme, ola);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitItId, key: "IT" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitHrId, key: "HR" } });
  restore();

  olaToken = await acme.signUserToken(ola.accountId, { audience: API });
  orgManagerToken = await acme.signUserToken(orgManager.accountId, { audience: API });
  teamManagerToken = await acme.signUserToken(teamManager.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  guestToken = await acme.signUserToken(guest.accountId, { audience: API });
  outsiderToken = await globex.signUserToken(outsider.accountId, { audience: API });
});

afterEach(async () => {
  await cleanupOrg(acme.id, ola.accountId);
  await cleanupOrg(globex.id, outsider.accountId);
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(async () => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
  await getDb().$disconnect();
});

async function createTemplate(teamId: string, name: string, subtasks = 0): Promise<string> {
  const res = await call(
    teamTemplatesRoute.POST,
    `/teams/${teamId}/templates`,
    {
      method: "POST",
      token: olaToken,
      body: {
        name,
        title: name,
        subtasks: Array.from({ length: subtasks }, (_, idx) => ({
          title: `Podzadanie ${idx + 1}`,
          assigneeKind: "NONE",
        })),
      },
    },
    { teamId },
  );
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

describe("Reguły list przyjęć i odejść API (etap 5a-1, KivoTasks#175)", () => {
  it("macierz uprawnień GET i PUT dla wszystkich trzech rodzajów reguł", async () => {
    const itTemplateId = await createTemplate(unitItId, "Wdrożenie IT", 2);

    const getCases = [
      { name: "Owner", token: olaToken, status: 200, canManage: [true, true, true] },
      { name: "Zarządca firmy", token: orgManagerToken, status: 200, canManage: [true, true, true] },
      { name: "Zarządca zespołu", token: teamManagerToken, status: 200, canManage: [false, true, false] },
      { name: "Członek zespołu", token: annaToken, status: 200, canManage: [false, false, false] },
      { name: "Gość", token: guestToken, status: 404, canManage: null },
      { name: "Inna firma", token: outsiderToken, status: 404, canManage: null },
    ];

    for (const c of getCases) {
      const res = await call(
        teamPersonListRulesRoute.GET,
        `/teams/${unitItId}/person-list-rules`,
        { token: c.token },
        { teamId: unitItId },
      );
      expect(res.status, `GET jako ${c.name}`).toBe(c.status);
      if (c.canManage) {
        expect(res.body.data.rules.map((r: { kind: string }) => r.kind)).toEqual([
          "COMPANY_JOIN",
          "TEAM_JOIN",
          "COMPANY_LEAVE",
        ]);
        expect(res.body.data.rules.map((r: { canManage: boolean }) => r.canManage)).toEqual(c.canManage);
      }
    }

    const putCases = [
      { name: "Owner", token: olaToken, statuses: { COMPANY_JOIN: 200, TEAM_JOIN: 200, COMPANY_LEAVE: 200 } },
      {
        name: "Zarządca firmy",
        token: orgManagerToken,
        statuses: { COMPANY_JOIN: 200, TEAM_JOIN: 200, COMPANY_LEAVE: 200 },
      },
      {
        name: "Zarządca zespołu",
        token: teamManagerToken,
        statuses: { COMPANY_JOIN: 403, TEAM_JOIN: 200, COMPANY_LEAVE: 403 },
      },
      {
        name: "Członek zespołu",
        token: annaToken,
        statuses: { COMPANY_JOIN: 403, TEAM_JOIN: 403, COMPANY_LEAVE: 403 },
      },
      { name: "Gość", token: guestToken, statuses: { COMPANY_JOIN: 404, TEAM_JOIN: 404, COMPANY_LEAVE: 404 } },
      { name: "Inna firma", token: outsiderToken, statuses: { COMPANY_JOIN: 404, TEAM_JOIN: 404, COMPANY_LEAVE: 404 } },
    ] as const;

    for (const c of putCases) {
      for (const kind of ["COMPANY_JOIN", "TEAM_JOIN", "COMPANY_LEAVE"] as const) {
        const res = await call(
          teamPersonListRuleByKindRoute.PUT,
          `/teams/${unitItId}/person-list-rules/${kind}`,
          { method: "PUT", token: c.token, body: { templateId: itTemplateId } },
          { teamId: unitItId, kind },
        );
        expect(res.status, `PUT ${kind} jako ${c.name}`).toBe(c.statuses[kind]);
      }
    }
  });

  it("ustawia, zmienia i wyłącza regułę, waliduje szablon z innego zespołu i nieznany rodzaj", async () => {
    const itTemplate1 = await createTemplate(unitItId, "Start IT", 2);
    const itTemplate2 = await createTemplate(unitItId, "Nowy start IT", 1);
    const hrTemplate = await createTemplate(unitHrId, "Start HR", 0);

    // Ustawienie reguły
    const setRes = await call(
      teamPersonListRuleByKindRoute.PUT,
      `/teams/${unitItId}/person-list-rules/TEAM_JOIN`,
      { method: "PUT", token: teamManagerToken, body: { templateId: itTemplate1 } },
      { teamId: unitItId, kind: "TEAM_JOIN" },
    );
    expect(setRes.status).toBe(200);
    expect(setRes.body.data).toMatchObject({
      kind: "TEAM_JOIN",
      template: { id: itTemplate1, name: "Start IT", subtaskCount: 2 },
      canManage: true,
    });
    expect(typeof setRes.body.data.updatedAt).toBe("string");

    // `updated_by_account_id` pochodzi z sesji/tokenu
    const stored = await withUser(getDb(), { organizationId: acme.id, accountId: ola.accountId }, (tx) =>
      tx.personListRule.findUnique({ where: { teamId_kind: { teamId: unitItId, kind: "TEAM_JOIN" } } }),
    );
    expect(stored?.updatedByAccountId).toBe(teamManager.accountId);

    // Zmiana szablonu
    const changeRes = await call(
      teamPersonListRuleByKindRoute.PUT,
      `/teams/${unitItId}/person-list-rules/TEAM_JOIN`,
      { method: "PUT", token: teamManagerToken, body: { templateId: itTemplate2 } },
      { teamId: unitItId, kind: "TEAM_JOIN" },
    );
    expect(changeRes.status).toBe(200);
    expect(changeRes.body.data.template).toEqual({ id: itTemplate2, name: "Nowy start IT", subtaskCount: 1 });

    // Szablon z innego zespołu -> 422 na polu templateId
    const wrongTeamRes = await call(
      teamPersonListRuleByKindRoute.PUT,
      `/teams/${unitItId}/person-list-rules/TEAM_JOIN`,
      { method: "PUT", token: teamManagerToken, body: { templateId: hrTemplate } },
      { teamId: unitItId, kind: "TEAM_JOIN" },
    );
    expect(wrongTeamRes.status).toBe(422);
    expect(wrongTeamRes.body.error.code).toBe("VALIDATION_FAILED");
    expect(wrongTeamRes.body.error.details[0]?.field).toBe("templateId");

    // Nieznany rodzaj -> 422
    const unknownKindRes = await call(
      teamPersonListRuleByKindRoute.PUT,
      `/teams/${unitItId}/person-list-rules/UNKNOWN`,
      { method: "PUT", token: olaToken, body: { templateId: null } },
      { teamId: unitItId, kind: "UNKNOWN" },
    );
    expect(unknownKindRes.status).toBe(422);
    expect(unknownKindRes.body.error.code).toBe("VALIDATION_FAILED");

    // Usunięcie używanego szablonu -> 409 CONFLICT z dokładnym komunikatem
    const deleteUsedRes = await call(
      teamTemplateByIdRoute.DELETE,
      `/teams/${unitItId}/templates/${itTemplate2}`,
      { method: "DELETE", token: olaToken },
      { teamId: unitItId, templateId: itTemplate2 },
    );
    expect(deleteUsedRes.status).toBe(409);
    expect(deleteUsedRes.body.error.code).toBe("CONFLICT");
    expect(deleteUsedRes.body.error.message).toBe(
      "Szablon jest używany w regule przyjęć i odejść. Najpierw zmień regułę.",
    );

    // Wyłączenie reguły -> usunięcie szablonu przechodzi (204)
    const offRes = await call(
      teamPersonListRuleByKindRoute.PUT,
      `/teams/${unitItId}/person-list-rules/TEAM_JOIN`,
      { method: "PUT", token: teamManagerToken, body: { templateId: null } },
      { teamId: unitItId, kind: "TEAM_JOIN" },
    );
    expect(offRes.status).toBe(200);
    expect(offRes.body.data).toEqual({ kind: "TEAM_JOIN", template: null, updatedAt: null, canManage: true });

    const deleteAfterOffRes = await call(
      teamTemplateByIdRoute.DELETE,
      `/teams/${unitItId}/templates/${itTemplate2}`,
      { method: "DELETE", token: olaToken },
      { teamId: unitItId, templateId: itTemplate2 },
    );
    expect(deleteAfterOffRes.status).toBe(204);
  });

  it("zarchiwizowany zespół zwraca 404 na GET i PUT", async () => {
    await withUser(getDb(), { organizationId: acme.id, accountId: ola.accountId }, (tx) =>
      tx.team.update({ where: { id: unitItId }, data: { archivedAt: new Date() } }),
    );
    const getRes = await call(
      teamPersonListRulesRoute.GET,
      `/teams/${unitItId}/person-list-rules`,
      { token: olaToken },
      { teamId: unitItId },
    );
    expect(getRes.status).toBe(404);

    const putRes = await call(
      teamPersonListRuleByKindRoute.PUT,
      `/teams/${unitItId}/person-list-rules/TEAM_JOIN`,
      { method: "PUT", token: olaToken, body: { templateId: null } },
      { teamId: unitItId, kind: "TEAM_JOIN" },
    );
    expect(putRes.status).toBe(404);
  });
});
