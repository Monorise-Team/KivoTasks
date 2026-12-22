/**
 * Testy tras szablonów zadań etapu 4a-1 (KivoTasks#72, ADR-0103) na prawdziwych handlerach Next.js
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
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as projectsRoute from "@/app/api/v1/projects/route";
import * as teamLabelsRoute from "@/app/api/v1/teams/[teamId]/labels/route";
import * as teamLabelByIdRoute from "@/app/api/v1/teams/[teamId]/labels/[labelId]/route";
import * as teamStatesRoute from "@/app/api/v1/teams/[teamId]/states/route";
import * as teamTemplatesRoute from "@/app/api/v1/teams/[teamId]/templates/route";
import * as teamTemplateByIdRoute from "@/app/api/v1/teams/[teamId]/templates/[templateId]/route";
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
import { setSlaClockProviderForTests } from "@/server/sla-clock";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.templates.test";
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
    sessionId: "sesja-templates-test",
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
    await tx.issueEvent.deleteMany({});
    await tx.issueSubscriber.deleteMany({});
    await tx.issue.updateMany({ where: { parentId: { not: null } }, data: { parentId: null } });
    await tx.issue.deleteMany({});
    await tx.issueTemplateSubtask.deleteMany({});
    await tx.issueTemplateLabel.deleteMany({});
    await tx.issueTemplate.deleteMany({});
    await tx.projectMember.deleteMany({});
    await tx.projectTeam.deleteMany({});
    await tx.project.deleteMany({});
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
  setSlaClockProviderForTests(null);
  await cleanupOrg(acme.id, ola.accountId);
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(async () => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
  await getDb().$disconnect();
});

describe("Szablony zadań zespołu API (etap 4a-1, KivoTasks#72)", () => {
  it("kierownik tworzy szablon ze statusem, etykietami i projektem, pobiera listę, aktualizuje etykiety i usuwa szablon", async () => {
    const statesRes = await call(
      teamStatesRoute.GET,
      `/teams/${unitMagId}/states`,
      { token: liderMagToken },
      { teamId: unitMagId },
    );
    expect(statesRes.status).toBe(200);
    const stateId = statesRes.body.data.states[0].id as string;

    const label1Res = await call(
      teamLabelsRoute.POST,
      `/teams/${unitMagId}/labels`,
      { method: "POST", token: liderMagToken, body: { name: "Sprzęt", color: "orange" } },
      { teamId: unitMagId },
    );
    const label2Res = await call(
      teamLabelsRoute.POST,
      `/teams/${unitMagId}/labels`,
      { method: "POST", token: liderMagToken, body: { name: "Pilne", color: "red" } },
      { teamId: unitMagId },
    );
    expect(label1Res.status).toBe(201);
    expect(label2Res.status).toBe(201);
    const label1Id = label1Res.body.data.id as string;
    const label2Id = label2Res.body.data.id as string;

    const projectRes = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      token: olaToken,
      body: { name: "Logistyka Q4", teamIds: [unitMagId] },
    });
    expect(projectRes.status).toBe(201);
    const projectId = projectRes.body.data.id as string;

    const created = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      {
        method: "POST",
        token: liderMagToken,
        body: {
          name: "Zgłoszenie awarii wózka",
          description: "Szablon dla operatorów magazynu",
          title: "Awaria wózka: ",
          issueDescription: "- [ ] Numer wózka\n- [ ] Opis usterki",
          stateId,
          priority: 2,
          estimate: 3,
          assigneeAccountId: anna.accountId,
          projectId,
          labelIds: [label1Id],
        },
      },
      { teamId: unitMagId },
    );
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      teamId: unitMagId.toLowerCase(),
      name: "Zgłoszenie awarii wózka",
      title: "Awaria wózka: ",
      priority: 2,
      estimate: 3,
      assigneeAccountId: anna.accountId.toLowerCase(),
      state: { id: stateId },
      project: { id: projectId, name: "Logistyka Q4" },
      labels: [{ id: label1Id, name: "Sprzęt" }],
      sortOrder: 1000,
    });
    const templateId = created.body.data.id as string;

    const listRes = await call(
      teamTemplatesRoute.GET,
      `/teams/${unitMagId}/templates`,
      { token: liderMagToken },
      { teamId: unitMagId },
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.templates.map((t: { id: string }) => t.id)).toEqual([templateId]);

    const updated = await call(
      teamTemplateByIdRoute.PATCH,
      `/teams/${unitMagId}/templates/${templateId}`,
      {
        method: "PATCH",
        token: liderMagToken,
        body: { priority: 1, labelIds: [label2Id] },
      },
      { teamId: unitMagId, templateId },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.data.priority).toBe(1);
    expect(updated.body.data.labels.map((l: { id: string }) => l.id)).toEqual([label2Id]);

    const deleted = await call(
      teamTemplateByIdRoute.DELETE,
      `/teams/${unitMagId}/templates/${templateId}`,
      { method: "DELETE", token: liderMagToken },
      { teamId: unitMagId, templateId },
    );
    expect(deleted.status).toBe(204);

    const afterDelete = await call(
      teamTemplateByIdRoute.GET,
      `/teams/${unitMagId}/templates/${templateId}`,
      { token: liderMagToken },
      { teamId: unitMagId, templateId },
    );
    expect(afterDelete.status).toBe(404);
  });

  it("członek zespołu z issues.read i issues.write odczytuje szablony, ale POST, PATCH i DELETE zwracają 403", async () => {
    const created = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      { method: "POST", token: liderMagToken, body: { name: "Inwentaryzacja" } },
      { teamId: unitMagId },
    );
    expect(created.status).toBe(201);
    const templateId = created.body.data.id as string;

    const listRes = await call(
      teamTemplatesRoute.GET,
      `/teams/${unitMagId}/templates`,
      { token: annaToken },
      { teamId: unitMagId },
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.templates).toHaveLength(1);

    const getRes = await call(
      teamTemplateByIdRoute.GET,
      `/teams/${unitMagId}/templates/${templateId}`,
      { token: annaToken },
      { teamId: unitMagId, templateId },
    );
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.id).toBe(templateId);

    const postForbidden = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      { method: "POST", token: annaToken, body: { name: "Nowy szablon" } },
      { teamId: unitMagId },
    );
    expect(postForbidden.status).toBe(403);
    expect(postForbidden.body.error.code).toBe("PERMISSION_DENIED");

    const patchForbidden = await call(
      teamTemplateByIdRoute.PATCH,
      `/teams/${unitMagId}/templates/${templateId}`,
      { method: "PATCH", token: annaToken, body: { name: "Zmieniony" } },
      { teamId: unitMagId, templateId },
    );
    expect(patchForbidden.status).toBe(403);
    expect(patchForbidden.body.error.code).toBe("PERMISSION_DENIED");

    const deleteForbidden = await call(
      teamTemplateByIdRoute.DELETE,
      `/teams/${unitMagId}/templates/${templateId}`,
      { method: "DELETE", token: annaToken },
      { teamId: unitMagId, templateId },
    );
    expect(deleteForbidden.status).toBe(403);
    expect(deleteForbidden.body.error.code).toBe("PERMISSION_DENIED");

    const finTemplateRes = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitFinId}/templates`,
      { method: "POST", token: olaToken, body: { name: "Szablon FIN" } },
      { teamId: unitFinId },
    );
    expect(finTemplateRes.status).toBe(201);
    const finTemplateId = finTemplateRes.body.data.id as string;

    const crossTeamGet = await call(
      teamTemplateByIdRoute.GET,
      `/teams/${unitMagId}/templates/${finTemplateId}`,
      { token: olaToken },
      { teamId: unitMagId, templateId: finTemplateId },
    );
    expect(crossTeamGet.status).toBe(404);
    expect(crossTeamGet.body.error.code).toBe("NOT_FOUND");
  });

  it("odrzuca status lub etykietę z innego zespołu oraz projekt bez tego zespołu", async () => {
    const finStatesRes = await call(
      teamStatesRoute.GET,
      `/teams/${unitFinId}/states`,
      { token: olaToken },
      { teamId: unitFinId },
    );
    const finStateId = finStatesRes.body.data.states[0].id as string;

    const finLabelRes = await call(
      teamLabelsRoute.POST,
      `/teams/${unitFinId}/labels`,
      { method: "POST", token: olaToken, body: { name: "Faktura", color: "blue" } },
      { teamId: unitFinId },
    );
    const finLabelId = finLabelRes.body.data.id as string;

    const finProjectRes = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      token: olaToken,
      body: { name: "Budżet FIN", teamIds: [unitFinId] },
    });
    const finProjectId = finProjectRes.body.data.id as string;

    const badState = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      { method: "POST", token: liderMagToken, body: { name: "Zły status", stateId: finStateId } },
      { teamId: unitMagId },
    );
    expect(badState.status).toBe(422);
    expect(badState.body.error.code).toBe("VALIDATION_FAILED");

    const badLabel = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      { method: "POST", token: liderMagToken, body: { name: "Zła etykieta", labelIds: [finLabelId] } },
      { teamId: unitMagId },
    );
    expect(badLabel.status).toBe(422);
    expect(badLabel.body.error.code).toBe("VALIDATION_FAILED");

    const badProject = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      { method: "POST", token: liderMagToken, body: { name: "Zły projekt", projectId: finProjectId } },
      { teamId: unitMagId },
    );
    expect(badProject.status).toBe(422);
    expect(badProject.body.error.code).toBe("VALIDATION_FAILED");
  });

  it("duplikat nazwy szablonu w innej wielkości liter zwraca 409 CONFLICT", async () => {
    const first = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      { method: "POST", token: liderMagToken, body: { name: "Awaria wózka" } },
      { teamId: unitMagId },
    );
    expect(first.status).toBe(201);

    const duplicate = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      { method: "POST", token: liderMagToken, body: { name: "awaria WÓZKA" } },
      { teamId: unitMagId },
    );
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("CONFLICT");
    expect(duplicate.body.error.message).toBe("Szablon o tej nazwie już istnieje w zespole");
  });

  it("zarchiwizowana etykieta znika z odpowiedzi szablonu", async () => {
    const labelRes = await call(
      teamLabelsRoute.POST,
      `/teams/${unitMagId}/labels`,
      { method: "POST", token: liderMagToken, body: { name: "BHP", color: "green" } },
      { teamId: unitMagId },
    );
    const labelId = labelRes.body.data.id as string;

    const created = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      { method: "POST", token: liderMagToken, body: { name: "Zgłoszenie BHP", labelIds: [labelId] } },
      { teamId: unitMagId },
    );
    expect(created.status).toBe(201);
    const templateId = created.body.data.id as string;
    expect(created.body.data.labels.map((l: { id: string }) => l.id)).toEqual([labelId]);

    const archived = await call(
      teamLabelByIdRoute.DELETE,
      `/teams/${unitMagId}/labels/${labelId}`,
      { method: "DELETE", token: liderMagToken },
      { teamId: unitMagId, labelId },
    );
    expect(archived.status).toBe(204);

    const afterArchive = await call(
      teamTemplateByIdRoute.GET,
      `/teams/${unitMagId}/templates/${templateId}`,
      { token: liderMagToken },
      { teamId: unitMagId, templateId },
    );
    expect(afterArchive.status).toBe(200);
    expect(afterArchive.body.data.labels).toEqual([]);
  });

  it("zapisuje, odczytuje w kolejności i zastępuje podzadania oraz waliduje przypisane konta", async () => {
    const finOnly = acme.addEmployee({
      firstName: "Karol",
      lastName: "Finansowy",
      products: ["kivotasks"],
      unitIds: [unitFinId],
    });

    const invalidAccount = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      {
        method: "POST",
        token: liderMagToken,
        body: {
          name: "Zły przypisany w podzadaniu",
          subtasks: [
            { title: "OK", assigneeKind: "NONE" },
            { title: "Obcy", assigneeKind: "ACCOUNT", assigneeAccountId: finOnly.accountId },
          ],
        },
      },
      { teamId: unitMagId },
    );
    expect(invalidAccount.status).toBe(422);
    expect(invalidAccount.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "subtasks.1.assigneeAccountId" })]),
    );

    const missingAccount = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      {
        method: "POST",
        token: liderMagToken,
        body: {
          name: "Brak konta",
          subtasks: [{ title: "Bez konta", assigneeKind: "ACCOUNT" }],
        },
      },
      { teamId: unitMagId },
    );
    expect(missingAccount.status).toBe(422);

    const forbiddenAccount = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      {
        method: "POST",
        token: liderMagToken,
        body: {
          name: "Niedozwolone konto",
          subtasks: [{ title: "Osoba", assigneeKind: "PERSON", assigneeAccountId: anna.accountId }],
        },
      },
      { teamId: unitMagId },
    );
    expect(forbiddenAccount.status).toBe(422);

    const created = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      {
        method: "POST",
        token: liderMagToken,
        body: {
          name: "Wdrożenie pracownika",
          subtasks: [
            {
              title: "Przygotuj laptop",
              description: "System i dostęp VPN",
              assigneeKind: "ACCOUNT",
              assigneeAccountId: anna.accountId,
              dueOffsetDays: -3,
            },
            { title: "Przeczytaj regulamin", assigneeKind: "PERSON", dueOffsetDays: 0 },
            { title: "Spotkanie zespołu", assigneeKind: "PERSON_MANAGER", dueOffsetDays: 2 },
          ],
        },
      },
      { teamId: unitMagId },
    );
    expect(created.status).toBe(201);
    const templateId = created.body.data.id as string;
    expect(created.body.data.subtasks.map((s: { title: string }) => s.title)).toEqual([
      "Przygotuj laptop",
      "Przeczytaj regulamin",
      "Spotkanie zespołu",
    ]);

    const replaced = await call(
      teamTemplateByIdRoute.PATCH,
      `/teams/${unitMagId}/templates/${templateId}`,
      {
        method: "PATCH",
        token: liderMagToken,
        body: {
          subtasks: [
            { title: "Najpierw BHP", assigneeKind: "NONE", dueOffsetDays: -1 },
            { title: "Potem laptop", assigneeKind: "ACCOUNT", assigneeAccountId: anna.accountId, dueOffsetDays: 0 },
          ],
        },
      },
      { teamId: unitMagId, templateId },
    );
    expect(replaced.status).toBe(200);
    expect(replaced.body.data.subtasks.map((s: { title: string }) => s.title)).toEqual([
      "Najpierw BHP",
      "Potem laptop",
    ]);

    // Gdy osoba z zapisanego podzadania opuści zespół, szablon nadal można edytować bez jej ponownej weryfikacji.
    // Wstawiamy bezpośrednio przez DB konto spoza zespołu, aby sprawdzić ścieżkę bez ponownej weryfikacji.
    await withUser(getDb(), { organizationId: acme.id, accountId: liderMag.accountId }, async (tx) => {
      await tx.issueTemplateSubtask.create({
        data: {
          id: "019a0000-0000-7000-8000-000000000999",
          organizationId: acme.id,
          teamId: unitMagId,
          templateId,
          position: 2,
          title: "Były członek",
          assigneeKind: "ACCOUNT",
          assigneeAccountId: finOnly.accountId,
        },
      });
    });

    const editedWithFormerMember = await call(
      teamTemplateByIdRoute.PATCH,
      `/teams/${unitMagId}/templates/${templateId}`,
      {
        method: "PATCH",
        token: liderMagToken,
        body: {
          name: "Wdrożenie pracownika v2",
          subtasks: [
            { title: "Najpierw BHP", assigneeKind: "NONE", dueOffsetDays: -1 },
            {
              title: "Były członek z nowym opisem",
              assigneeKind: "ACCOUNT",
              assigneeAccountId: finOnly.accountId,
              dueOffsetDays: 1,
            },
          ],
        },
      },
      { teamId: unitMagId, templateId },
    );
    expect(editedWithFormerMember.status).toBe(200);
    expect(editedWithFormerMember.body.data.subtasks).toHaveLength(2);
  });

  it("tworzy zadanie razem z podzadaniami z szablonu, kolejnymi numerami, terminami i wpisem w skrzynce", async () => {
    setSlaClockProviderForTests(async () => ({
      timeZone: "Europe/Warsaw",
      isDayOff: (dateYmd) => dateYmd === "2027-01-01",
    }));

    const templateRes = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitMagId}/templates`,
      {
        method: "POST",
        token: liderMagToken,
        body: {
          name: "Lista wdrożenia",
          subtasks: [
            {
              title: "Wydaj sprzęt",
              description: "Laptop i karta",
              assigneeKind: "ACCOUNT",
              assigneeAccountId: anna.accountId,
              dueOffsetDays: -3,
            },
            { title: "Regulamin", assigneeKind: "PERSON", dueOffsetDays: 0 },
            { title: "Wprowadzenie", assigneeKind: "PERSON_MANAGER", dueOffsetDays: null },
          ],
        },
      },
      { teamId: unitMagId },
    );
    expect(templateRes.status).toBe(201);
    const templateId = templateRes.body.data.id as string;

    const withDueDate = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: liderMagToken,
      body: {
        teamId: unitMagId,
        title: "Wdrożenie: Jan Kowalski",
        dueDate: "2027-01-04",
        subtasksTemplateId: templateId,
      },
    });
    expect(withDueDate.status).toBe(201);
    expect(withDueDate.body.data.number).toBe(1);
    expect(withDueDate.body.data.children.map((c: { number: number; title: string }) => [c.number, c.title])).toEqual([
      [2, "Wydaj sprzęt"],
      [3, "Regulamin"],
      [4, "Wprowadzenie"],
    ]);

    const firstChildId = withDueDate.body.data.children[0].id as string;
    const secondChildId = withDueDate.body.data.children[1].id as string;
    const thirdChildId = withDueDate.body.data.children[2].id as string;

    const dbChecks = await withUser(getDb(), { organizationId: acme.id, accountId: liderMag.accountId }, async (tx) => {
      const children = await tx.issue.findMany({
        where: { id: { in: [firstChildId, secondChildId, thirdChildId] } },
        orderBy: { number: "asc" },
      });
      const inbox = await tx.inboxItem.findMany({ where: { issueId: firstChildId, kind: "ASSIGNED" } });
      const events = await tx.issueEvent.findMany({
        where: { issueId: { in: [firstChildId, secondChildId, thirdChildId] }, type: "CREATED" },
      });
      return { children, inbox, events };
    });

    expect(dbChecks.children[0]?.dueDate?.toISOString().slice(0, 10)).toBe("2026-12-29");
    expect(dbChecks.children[0]?.assigneeAccountId).toBe(anna.accountId.toLowerCase());
    expect(dbChecks.children[1]?.dueDate?.toISOString().slice(0, 10)).toBe("2027-01-04");
    expect(dbChecks.children[1]?.assigneeAccountId).toBeNull();
    expect(dbChecks.children[2]?.dueDate).toBeNull();
    expect(dbChecks.children[2]?.assigneeAccountId).toBeNull();
    expect(dbChecks.inbox).toHaveLength(1);
    expect(dbChecks.inbox[0]?.recipientAccountId).toBe(anna.accountId.toLowerCase());
    expect(dbChecks.events).toHaveLength(3);

    // Bez dueDate podzadania nie dostają terminów
    const withoutDueDate = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: liderMagToken,
      body: {
        teamId: unitMagId,
        title: "Bez daty startu",
        subtasksTemplateId: templateId,
      },
    });
    expect(withoutDueDate.status).toBe(201);
    const childIdsNoDue = withoutDueDate.body.data.children.map((c: { id: string }) => c.id);
    const noDueRows = await withUser(getDb(), { organizationId: acme.id, accountId: liderMag.accountId }, (tx) =>
      tx.issue.findMany({ where: { id: { in: childIdsNoDue } } }),
    );
    expect(noDueRows.every((row) => row.dueDate === null)).toBe(true);

    // Szablon z innego zespołu -> 422 i nic nie powstaje
    const finTemplate = await call(
      teamTemplatesRoute.POST,
      `/teams/${unitFinId}/templates`,
      { method: "POST", token: olaToken, body: { name: "Szablon FIN podzadania" } },
      { teamId: unitFinId },
    );
    expect(finTemplate.status).toBe(201);
    const beforeCount = await withUser(getDb(), { organizationId: acme.id, accountId: ola.accountId }, (tx) =>
      tx.issue.count({ where: { teamId: unitMagId } }),
    );
    const wrongTeam = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: liderMagToken,
      body: {
        teamId: unitMagId,
        title: "Nie powinno powstać",
        subtasksTemplateId: finTemplate.body.data.id,
      },
    });
    expect(wrongTeam.status).toBe(422);
    expect(wrongTeam.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "subtasksTemplateId" })]),
    );
    const afterCount = await withUser(getDb(), { organizationId: acme.id, accountId: ola.accountId }, (tx) =>
      tx.issue.count({ where: { teamId: unitMagId } }),
    );
    expect(afterCount).toBe(beforeCount);
  });
});
