/**
 * Testy tras inicjatyw etapu 4c-1 (KivoTasks#88, ADR-0103, ADR-0109) na prawdziwych handlerach Next.js
 * z atrapą `createFakeCore` na prawdziwym PostgreSQL z RLS.
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`).
 */
import type { Authenticated, Session } from "@monorise-team/auth/next";
import {
  CORE_RESOURCE_ROLES_WRITE_SCOPE,
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { withUser } from "@kivotasks/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as initiativeByIdRoute from "@/app/api/v1/initiatives/[initiativeId]/route";
import * as initiativeProjectByIdRoute from "@/app/api/v1/initiatives/[initiativeId]/projects/[projectId]/route";
import * as initiativeProjectsRoute from "@/app/api/v1/initiatives/[initiativeId]/projects/route";
import * as initiativesRoute from "@/app/api/v1/initiatives/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as projectGuestsRoute from "@/app/api/v1/projects/[projectId]/guests/route";
import * as projectUpdatesRoute from "@/app/api/v1/projects/[projectId]/updates/route";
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
import { registerWithCore } from "@/server/core-registration";
import { getDb } from "@/server/db";
import { invalidatePermissionCache } from "@/server/permissions";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.initiatives.test";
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
let unitKadId: string;

let owner: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount; // projects.manage + issues.read/write w całej firmie (ORGANIZATION)
let jan: CreatedEmployeeWithAccount; // członek tylko MAG (issues.read + issues.write)
let gosc: CreatedEmployeeWithAccount; // bez ról zespołowych, wyłącznie dostęp gościa RESOURCE

let ownerToken: string;
let annaToken: string;
let janToken: string;
let goscToken: string;

async function setupSession(org: FakeOrganizationBuilder, employee: CreatedEmployeeWithAccount) {
  const coreToken = await org.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: org.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-initiatives-test",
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
    await tx.initiativeProject.deleteMany({});
    await tx.initiative.deleteMany({});
    await tx.issue.deleteMany({});
    await tx.projectUpdate.deleteMany({});
    await tx.projectMilestone.deleteMany({});
    await tx.projectMember.deleteMany({});
    await tx.projectTeam.deleteMany({});
    await tx.project.deleteMany({});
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
          CORE_RESOURCE_ROLES_WRITE_SCOPE,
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

  await registerWithCore({
    coreAuthUrl: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    fetch: fakeCore.fetch,
  });

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");

  unitMagId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;
  unitKadId = acme.addUnit({ name: "Kadry", type: "TEAM" }).id;

  const orgManagerRoleId = acme.addRole({
    name: "Kierownik projektów firmy",
    product: "kivotasks",
    permissions: [
      KIVOTASKS_PERMISSIONS.keys["issues.read"],
      KIVOTASKS_PERMISSIONS.keys["issues.write"],
      KIVOTASKS_PERMISSIONS.keys["projects.manage"],
    ],
  }).id;
  const memberRoleId = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
  }).id;

  owner = acme.addEmployee({
    firstName: "Ola",
    lastName: "Właścicielka",
    isOwner: true,
    unitIds: [unitMagId, unitKadId],
  });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Nowak",
    products: ["kivotasks"],
    unitIds: [unitMagId, unitKadId],
  });
  jan = acme.addEmployee({
    firstName: "Jan",
    lastName: "Kowalski",
    products: ["kivotasks"],
    unitIds: [unitMagId],
  });
  gosc = acme.addEmployee({
    firstName: "Gość",
    lastName: "Zewnętrzny",
    products: ["kivotasks"],
    unitIds: [],
  });

  acme.assignRole({
    accountId: anna.accountId,
    roleId: orgManagerRoleId,
    scope: { type: "ORGANIZATION" },
  });
  acme.assignRole({
    accountId: jan.accountId,
    roleId: memberRoleId,
    scope: { type: "UNIT", unitId: unitMagId },
  });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(acme, owner);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitMagId, key: "MAG" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitKadId, key: "KAD" } });
  restore();

  ownerToken = await acme.signUserToken(owner.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  janToken = await acme.signUserToken(jan.accountId, { audience: API });
  goscToken = await acme.signUserToken(gosc.accountId, { audience: API });
});

afterEach(async () => {
  await cleanupOrg(acme.id, owner.accountId);
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(async () => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
  await getDb().$disconnect();
});

describe("Inicjatywy API (etap 4c-1, KivoTasks#88)", () => {
  it("menedżer tworzy inicjatywę z dwoma projektami, odczytuje listę i szczegóły z postępem i kondycją oraz dodaje i odpina projekt", async () => {
    const magStates = (
      await call(statesRoute.GET, `/teams/${unitMagId}/states`, { token: ownerToken }, { teamId: unitMagId })
    ).body.data.states as { id: string; category: string }[];
    const kadStates = (
      await call(statesRoute.GET, `/teams/${unitKadId}/states`, { token: ownerToken }, { teamId: unitKadId })
    ).body.data.states as { id: string; category: string }[];

    const magCompleted = magStates.find((s) => s.category === "COMPLETED")!.id;
    const magStarted = magStates.find((s) => s.category === "STARTED")!.id;
    const kadStarted = kadStates.find((s) => s.category === "STARTED")!.id;

    const projectMag = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        token: annaToken,
        body: { name: "Nowy magazyn w Gdańsku", status: "STARTED", teamIds: [unitMagId] },
      })
    ).body.data;
    const projectKad = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        token: annaToken,
        body: { name: "Rekrutacja zespołu", status: "PLANNED", teamIds: [unitKadId] },
      })
    ).body.data;
    const projectExtra = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        token: annaToken,
        body: { name: "Wyposażenie biura", status: "STARTED", teamIds: [unitKadId] },
      })
    ).body.data;

    await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitMagId, title: "Odbiór hali", stateId: magCompleted, projectId: projectMag.id },
    });
    await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitMagId, title: "Montaż regałów", stateId: magStarted, projectId: projectMag.id },
    });
    await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitKadId, title: "Ogłoszenie rekrutacyjne", stateId: kadStarted, projectId: projectKad.id },
    });
    await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitKadId, title: "Rozmowy wstępne", stateId: kadStarted, projectId: projectKad.id },
    });

    await call(
      projectUpdatesRoute.POST,
      `/projects/${projectMag.id}/updates`,
      { method: "POST", token: annaToken, body: { health: "ON_TRACK", body: "Prace na hali idą zgodnie z planem" } },
      { projectId: projectMag.id },
    );
    await call(
      projectUpdatesRoute.POST,
      `/projects/${projectKad.id}/updates`,
      { method: "POST", token: annaToken, body: { health: "AT_RISK", body: "Mało zgłoszeń kandydatów" } },
      { projectId: projectKad.id },
    );
    await call(
      projectUpdatesRoute.POST,
      `/projects/${projectExtra.id}/updates`,
      { method: "POST", token: annaToken, body: { health: "OFF_TRACK", body: "Opóźniona dostawa" } },
      { projectId: projectExtra.id },
    );

    const created = await call(initiativesRoute.POST, "/initiatives", {
      method: "POST",
      token: annaToken,
      body: {
        name: "Otwarcie oddziału w Gdańsku",
        description: "Uruchomienie nowego oddziału nad morzem",
        ownerAccountId: anna.accountId,
        targetDate: "2026-03-31",
        projectIds: [projectMag.id, projectKad.id],
      },
    });

    expect(created.status).toBe(201);
    const initiativeId = created.body.data.id as string;
    expect(created.body.data).toMatchObject({
      id: initiativeId,
      name: "Otwarcie oddziału w Gdańsku",
      description: "Uruchomienie nowego oddziału nad morzem",
      status: "PLANNED",
      owner: { accountId: anna.accountId, name: "Anna Nowak" },
      targetDate: "2026-03-31",
      projectIds: [projectMag.id, projectKad.id],
      progress: { total: 4, completed: 1, canceled: 0, percent: 25 },
      health: "AT_RISK",
      canManage: true,
      archivedAt: null,
    });
    expect(created.body.data.projects.map((p: { id: string; health: string | null }) => [p.id, p.health])).toEqual([
      [projectMag.id, "ON_TRACK"],
      [projectKad.id, "AT_RISK"],
    ]);

    const listRes = await call(initiativesRoute.GET, "/initiatives", { token: annaToken });
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.initiatives).toHaveLength(1);
    expect(listRes.body.data.initiatives[0]).toMatchObject({
      id: initiativeId,
      projectIds: [projectMag.id, projectKad.id],
      progress: { total: 4, completed: 1, canceled: 0, percent: 25 },
      health: "AT_RISK",
    });

    const getRes = await call(
      initiativeByIdRoute.GET,
      `/initiatives/${initiativeId}`,
      { token: annaToken },
      { initiativeId },
    );
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.id).toBe(initiativeId);

    // Dodanie trzeciego projektu (OFF_TRACK) + idempotentne ponowienie
    const added = await call(
      initiativeProjectsRoute.POST,
      `/initiatives/${initiativeId}/projects`,
      { method: "POST", token: annaToken, body: { projectId: projectExtra.id } },
      { initiativeId },
    );
    expect(added.status).toBe(200);
    expect(added.body.data.projectIds).toEqual([projectMag.id, projectKad.id, projectExtra.id]);
    expect(added.body.data.health).toBe("OFF_TRACK");

    const addedAgain = await call(
      initiativeProjectsRoute.POST,
      `/initiatives/${initiativeId}/projects`,
      { method: "POST", token: annaToken, body: { projectId: projectExtra.id } },
      { initiativeId },
    );
    expect(addedAgain.status).toBe(200);
    expect(addedAgain.body.data.projectIds).toEqual([projectMag.id, projectKad.id, projectExtra.id]);

    // Odpięcie projektu + idempotentne ponowienie
    const removed = await call(
      initiativeProjectByIdRoute.DELETE,
      `/initiatives/${initiativeId}/projects/${projectExtra.id}`,
      { method: "DELETE", token: annaToken },
      { initiativeId, projectId: projectExtra.id },
    );
    expect(removed.status).toBe(204);

    const removedAgain = await call(
      initiativeProjectByIdRoute.DELETE,
      `/initiatives/${initiativeId}/projects/${projectExtra.id}`,
      { method: "DELETE", token: annaToken },
      { initiativeId, projectId: projectExtra.id },
    );
    expect(removedAgain.status).toBe(204);

    const afterRemove = await call(
      initiativeByIdRoute.GET,
      `/initiatives/${initiativeId}`,
      { token: annaToken },
      { initiativeId },
    );
    expect(afterRemove.body.data.projectIds).toEqual([projectMag.id, projectKad.id]);
    expect(afterRemove.body.data.health).toBe("AT_RISK");
  });

  it("członek jednego zespołu widzi w inicjatywie tylko swój projekt i dostaje 403 przy PATCH, a gość widzi tylko inicjatywę z udostępnionym projektem (404 dla innej)", async () => {
    const magStates = (
      await call(statesRoute.GET, `/teams/${unitMagId}/states`, { token: ownerToken }, { teamId: unitMagId })
    ).body.data.states as { id: string; category: string }[];
    const kadStates = (
      await call(statesRoute.GET, `/teams/${unitKadId}/states`, { token: ownerToken }, { teamId: unitKadId })
    ).body.data.states as { id: string; category: string }[];

    const magCompleted = magStates.find((s) => s.category === "COMPLETED")!.id;
    const kadStarted = kadStates.find((s) => s.category === "STARTED")!.id;

    const projectMag = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        token: annaToken,
        body: { name: "Projekt Magazynu", status: "STARTED", teamIds: [unitMagId] },
      })
    ).body.data;
    const projectKad = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        token: annaToken,
        body: { name: "Projekt Kadr", status: "STARTED", teamIds: [unitKadId] },
      })
    ).body.data;

    await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitMagId, title: "Zadanie MAG", stateId: magCompleted, projectId: projectMag.id },
    });
    await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitKadId, title: "Zadanie KAD", stateId: kadStarted, projectId: projectKad.id },
    });

    await call(
      projectUpdatesRoute.POST,
      `/projects/${projectMag.id}/updates`,
      { method: "POST", token: annaToken, body: { health: "ON_TRACK", body: "Magazyn OK" } },
      { projectId: projectMag.id },
    );
    await call(
      projectUpdatesRoute.POST,
      `/projects/${projectKad.id}/updates`,
      { method: "POST", token: annaToken, body: { health: "OFF_TRACK", body: "Kadry opóźnione" } },
      { projectId: projectKad.id },
    );

    const initiativeShared = (
      await call(initiativesRoute.POST, "/initiatives", {
        method: "POST",
        token: annaToken,
        body: { name: "Inicjatywa wspólna", projectIds: [projectMag.id, projectKad.id] },
      })
    ).body.data;
    const initiativeKadOnly = (
      await call(initiativesRoute.POST, "/initiatives", {
        method: "POST",
        token: annaToken,
        body: { name: "Inicjatywa kadrowa", projectIds: [projectKad.id] },
      })
    ).body.data;

    // Jan (tylko MAG) widzi obie inicjatywy na liście, ale w środku tylko projectMag
    const janList = await call(initiativesRoute.GET, "/initiatives", { token: janToken });
    expect(janList.status).toBe(200);
    expect(janList.body.data.initiatives).toHaveLength(2);
    expect(janList.body.data.initiatives[0]).toMatchObject({
      id: initiativeShared.id,
      projectIds: [projectMag.id],
      progress: { total: 1, completed: 1, canceled: 0, percent: 100 },
      health: "ON_TRACK",
    });
    expect(janList.body.data.initiatives[1]).toMatchObject({
      id: initiativeKadOnly.id,
      projectIds: [],
      progress: { total: 0, completed: 0, canceled: 0, percent: 0 },
      health: null,
    });

    const janDetail = await call(
      initiativeByIdRoute.GET,
      `/initiatives/${initiativeShared.id}`,
      { token: janToken },
      { initiativeId: initiativeShared.id },
    );
    expect(janDetail.status).toBe(200);
    expect(janDetail.body.data.canManage).toBe(false);
    expect(janDetail.body.data.projects.map((p: { id: string }) => p.id)).toEqual([projectMag.id]);

    const janPatch = await call(
      initiativeByIdRoute.PATCH,
      `/initiatives/${initiativeShared.id}`,
      { method: "PATCH", token: janToken, body: { name: "Nieuprawniona zmiana" } },
      { initiativeId: initiativeShared.id },
    );
    expect(janPatch.status).toBe(403);
    expect(janPatch.body.error.code).toBe("PERMISSION_DENIED");

    // Udostępniamy projectMag gościowi RESOURCE
    const shareRes = await call(
      projectGuestsRoute.POST,
      `/projects/${projectMag.id}/guests`,
      { method: "POST", token: annaToken, body: { accountId: gosc.accountId } },
      { projectId: projectMag.id },
    );
    expect(shareRes.status).toBe(201);

    const goscList = await call(initiativesRoute.GET, "/initiatives", { token: goscToken });
    expect(goscList.status).toBe(200);
    expect(goscList.body.data.initiatives).toHaveLength(1);
    expect(goscList.body.data.initiatives[0]).toMatchObject({
      id: initiativeShared.id,
      projectIds: [projectMag.id],
    });

    const goscSharedDetail = await call(
      initiativeByIdRoute.GET,
      `/initiatives/${initiativeShared.id}`,
      { token: goscToken },
      { initiativeId: initiativeShared.id },
    );
    expect(goscSharedDetail.status).toBe(200);
    expect(goscSharedDetail.body.data.projects[0]).toMatchObject({
      id: projectMag.id,
      viewerAccess: "GUEST",
    });

    const goscOtherDetail = await call(
      initiativeByIdRoute.GET,
      `/initiatives/${initiativeKadOnly.id}`,
      { token: goscToken },
      { initiativeId: initiativeKadOnly.id },
    );
    expect(goscOtherDetail.status).toBe(404);
    expect(goscOtherDetail.body.error.code).toBe("NOT_FOUND");
  });

  it("zarchiwizowana inicjatywa blokuje zmianę nazwy kodem 409, a przywrócenie z archiwum działa", async () => {
    const created = await call(initiativesRoute.POST, "/initiatives", {
      method: "POST",
      token: annaToken,
      body: { name: "Inicjatywa do archiwum" },
    });
    expect(created.status).toBe(201);
    const initiativeId = created.body.data.id as string;

    const archived = await call(
      initiativeByIdRoute.PATCH,
      `/initiatives/${initiativeId}`,
      { method: "PATCH", token: annaToken, body: { archived: true } },
      { initiativeId },
    );
    expect(archived.status).toBe(200);
    expect(archived.body.data.archivedAt).not.toBeNull();

    const defaultList = await call(initiativesRoute.GET, "/initiatives", { token: annaToken });
    expect(defaultList.status).toBe(200);
    expect(defaultList.body.data.initiatives).toEqual([]);

    const withArchivedList = await call(initiativesRoute.GET, "/initiatives?includeArchived=true", {
      token: annaToken,
    });
    expect(withArchivedList.status).toBe(200);
    expect(withArchivedList.body.data.initiatives.map((i: { id: string }) => i.id)).toEqual([initiativeId]);

    const blockedPatch = await call(
      initiativeByIdRoute.PATCH,
      `/initiatives/${initiativeId}`,
      { method: "PATCH", token: annaToken, body: { name: "Zmiana w archiwum" } },
      { initiativeId },
    );
    expect(blockedPatch.status).toBe(409);
    expect(blockedPatch.body.error.code).toBe("CONFLICT");

    const unarchived = await call(
      initiativeByIdRoute.PATCH,
      `/initiatives/${initiativeId}`,
      { method: "PATCH", token: annaToken, body: { archived: false } },
      { initiativeId },
    );
    expect(unarchived.status).toBe(200);
    expect(unarchived.body.data.archivedAt).toBeNull();

    const renamed = await call(
      initiativeByIdRoute.PATCH,
      `/initiatives/${initiativeId}`,
      { method: "PATCH", token: annaToken, body: { name: "Przywrócona inicjatywa" } },
      { initiativeId },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.name).toBe("Przywrócona inicjatywa");
  });
});
