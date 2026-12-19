/**
 * Testy tras projektów, członków, kamieni milowych, aktualizacji oraz integracji z zadaniami (etap 3a, ADR-0103)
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
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issueActivityRoute from "@/app/api/v1/issues/[issueId]/activity/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as projectByIdRoute from "@/app/api/v1/projects/[projectId]/route";
import * as projectMembersRoute from "@/app/api/v1/projects/[projectId]/members/route";
import * as projectMemberByIdRoute from "@/app/api/v1/projects/[projectId]/members/[accountId]/route";
import * as projectMilestonesRoute from "@/app/api/v1/projects/[projectId]/milestones/route";
import * as projectMilestoneByIdRoute from "@/app/api/v1/projects/[projectId]/milestones/[milestoneId]/route";
import * as projectUpdatesRoute from "@/app/api/v1/projects/[projectId]/updates/route";
import * as projectUpdateByIdRoute from "@/app/api/v1/projects/[projectId]/updates/[updateId]/route";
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
const FAKE_CORE_URL = "http://core.projects.test";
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

let unitMagazynId: string;
let unitFinanseId: string;
let unitKadryId: string;

let owner: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount; // magazyn: issues.read+write + projects.manage (TYLKO magazyn)
let jan: CreatedEmployeeWithAccount; // magazyn: issues.read+write (bez projects.manage — np. lead projektu)
let beata: CreatedEmployeeWithAccount; // finanse: issues.read+write (bez magazynu)
let goscFinanse: CreatedEmployeeWithAccount; // finanse: tylko issues.read
let kadryMember: CreatedEmployeeWithAccount; // kadry: poza magazynem i finansami

let ownerToken: string;
let annaToken: string;
let janToken: string;
let beataToken: string;
let goscFinanseToken: string;

async function setupSession(org: FakeOrganizationBuilder, employee: CreatedEmployeeWithAccount) {
  const coreToken = await org.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: org.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-projects-test",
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

  const magazyn = acme.addUnit({ name: "Magazyn", type: "TEAM" });
  const finanse = acme.addUnit({ name: "Finanse", type: "TEAM" });
  const kadry = acme.addUnit({ name: "Kadry", type: "TEAM" });
  unitMagazynId = magazyn.id;
  unitFinanseId = finanse.id;
  unitKadryId = kadry.id;

  const memberRoleId = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
  }).id;
  const projectManagerRoleId = acme.addRole({
    name: "Kierownik projektów",
    product: "kivotasks",
    permissions: [
      KIVOTASKS_PERMISSIONS.keys["issues.read"],
      KIVOTASKS_PERMISSIONS.keys["issues.write"],
      KIVOTASKS_PERMISSIONS.keys["projects.manage"],
    ],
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
    unitIds: [unitMagazynId, unitFinanseId, unitKadryId],
  });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Nowak",
    products: ["kivotasks"],
    unitIds: [unitMagazynId],
  });
  jan = acme.addEmployee({
    firstName: "Jan",
    lastName: "Kowalski",
    products: ["kivotasks"],
    unitIds: [unitMagazynId],
  });
  beata = acme.addEmployee({
    firstName: "Beata",
    lastName: "Bilans",
    products: ["kivotasks"],
    unitIds: [unitFinanseId],
  });
  goscFinanse = acme.addEmployee({
    firstName: "Gość",
    lastName: "Finansowy",
    products: ["kivotasks"],
    unitIds: [unitFinanseId],
  });
  kadryMember = acme.addEmployee({
    firstName: "Karol",
    lastName: "Kadrowy",
    products: ["kivotasks"],
    unitIds: [unitKadryId],
  });

  acme.assignRole({
    accountId: anna.accountId,
    roleId: projectManagerRoleId,
    scope: { type: "UNIT", unitId: unitMagazynId },
  });
  acme.assignRole({
    accountId: jan.accountId,
    roleId: memberRoleId,
    scope: { type: "UNIT", unitId: unitMagazynId },
  });
  acme.assignRole({
    accountId: beata.accountId,
    roleId: memberRoleId,
    scope: { type: "UNIT", unitId: unitFinanseId },
  });
  acme.assignRole({
    accountId: goscFinanse.accountId,
    roleId: guestRoleId,
    scope: { type: "UNIT", unitId: unitFinanseId },
  });
  acme.assignRole({
    accountId: kadryMember.accountId,
    roleId: memberRoleId,
    scope: { type: "UNIT", unitId: unitKadryId },
  });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(acme, owner);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitMagazynId, key: "MAG" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitFinanseId, key: "FIN" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitKadryId, key: "KAD" } });
  restore();

  ownerToken = await acme.signUserToken(owner.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  janToken = await acme.signUserToken(jan.accountId, { audience: API });
  beataToken = await acme.signUserToken(beata.accountId, { audience: API });
  goscFinanseToken = await acme.signUserToken(goscFinanse.accountId, { audience: API });
});

afterEach(() => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(() => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

describe("projekty: tworzenie, walidacja i uprawnienia zakresu zespołów", () => {
  it("tworzy projekt z jednym i dwoma zespołami, dopisuje leada do członków, odmawia 403 przy częściowym zakresie i waliduje 422", async () => {
    // 1. Anna ma projects.manage tylko dla Magazynu -> projekt z jednym zespołem (Magazyn) przechodzi
    const oneTeam = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: {
        name: "Inwentaryzacja Q4",
        description: "Przegląd magazynu głównego",
        color: "teal",
        leadAccountId: jan.accountId,
        startDate: "2026-12-01",
        targetDate: "2026-12-31",
        teamIds: [unitMagazynId],
      },
      token: annaToken,
    });
    expect(oneTeam.status).toBe(201);
    expect(oneTeam.body.data).toMatchObject({
      name: "Inwentaryzacja Q4",
      description: "Przegląd magazynu głównego",
      color: "teal",
      status: "PLANNED",
      lead: { accountId: jan.accountId, name: "Jan Kowalski" },
      teams: [{ id: unitMagazynId, key: "MAG", name: "Magazyn" }],
      startDate: "2026-12-01",
      targetDate: "2026-12-31",
      startedAt: null,
      completedAt: null,
      canceledAt: null,
      archivedAt: null,
      creatorAccountId: anna.accountId,
      progress: { total: 0, completed: 0, canceled: 0, percent: 0 },
    });
    // Lead został automatycznie dopisany do członków projektu
    expect(oneTeam.body.data.members).toEqual([{ accountId: jan.accountId, name: "Jan Kowalski" }]);

    // 2. Anna próbuje utworzyć projekt na [Magazyn, Finanse] -> 403 (brak projects.manage na Finansach)
    const partialScope = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: {
        name: "Wspólny projekt",
        teamIds: [unitMagazynId, unitFinanseId],
      },
      token: annaToken,
    });
    expect(partialScope.status).toBe(403);
    expect(partialScope.body.error.code).toBe("PERMISSION_DENIED");

    // 3. Owner tworzy projekt z dwoma zespołami (Magazyn + Finanse)
    const twoTeams = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: {
        name: "Rozliczenie magazynu",
        teamIds: [unitMagazynId, unitFinanseId],
        leadAccountId: jan.accountId,
        memberAccountIds: [beata.accountId],
      },
      token: ownerToken,
    });
    expect(twoTeams.status).toBe(201);
    expect(twoTeams.body.data.teams.map((t: { key: string }) => t.key).sort()).toEqual(["FIN", "MAG"]);
    expect(twoTeams.body.data.members.map((m: { accountId: string }) => m.accountId).sort()).toEqual(
      [beata.accountId, jan.accountId].sort(),
    );

    // 4. Walidacja 422: nazwa > 80 znaków, targetDate < startDate, pusta lista zespołów, lead spoza zespołów
    const tooLongName = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: { name: "x".repeat(81), teamIds: [unitMagazynId] },
      token: ownerToken,
    });
    expect(tooLongName.status).toBe(422);
    expect(tooLongName.body.error.code).toBe("VALIDATION_FAILED");

    const badDates = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: {
        name: "Błędne daty",
        teamIds: [unitMagazynId],
        startDate: "2026-12-20",
        targetDate: "2026-12-10",
      },
      token: ownerToken,
    });
    expect(badDates.status).toBe(422);
    expect(badDates.body.error.details[0].field).toBe("targetDate");

    const emptyTeams = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: { name: "Bez zespołów", teamIds: [] },
      token: ownerToken,
    });
    expect(emptyTeams.status).toBe(422);

    const leadOutsideTeam = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: {
        name: "Zły lead",
        teamIds: [unitMagazynId],
        leadAccountId: kadryMember.accountId,
      },
      token: ownerToken,
    });
    expect(leadOutsideTeam.status).toBe(422);
    expect(leadOutsideTeam.body.error.details[0].field).toBe("leadAccountId");
  });
});

describe("projekty: widoczność, rola leada, znaczniki czasu, archiwizacja i zespoły", () => {
  it("egzekwuje widoczność (404 przed 403), uprawnienia leada bez projects.manage oraz zmiany statusu i archiwizację", async () => {
    const created = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: {
        name: "Automatyzacja magazynu",
        teamIds: [unitMagazynId],
        leadAccountId: jan.accountId,
      },
      token: ownerToken,
    });
    expect(created.status).toBe(201);
    const projectId = created.body.data.id as string;

    // Gość z Finansów nie widzi projektu Magazynu (lista pusta, GET -> 404, PATCH -> 404 przed 403)
    const listBefore = await call(projectsRoute.GET, "/projects", { token: goscFinanseToken });
    expect(listBefore.status).toBe(200);
    expect(listBefore.body.data.projects).toEqual([]);

    const getHidden = await call(
      projectByIdRoute.GET,
      `/projects/${projectId}`,
      { token: goscFinanseToken },
      { projectId },
    );
    expect(getHidden.status).toBe(404);

    const patchHidden = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { name: "Próba" }, token: goscFinanseToken },
      { projectId },
    );
    expect(patchHidden.status).toBe(404);

    // Lead (Jan, bez projects.manage) może edytować właściwości i kamienie milowe
    const leadEdit = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { name: "Automatyzacja magazynu v2", status: "STARTED" }, token: janToken },
      { projectId },
    );
    expect(leadEdit.status).toBe(200);
    expect(leadEdit.body.data.name).toBe("Automatyzacja magazynu v2");
    expect(leadEdit.body.data.startedAt).toBeTypeOf("string");
    expect(leadEdit.body.data.completedAt).toBeNull();
    const initialStartedAt = leadEdit.body.data.startedAt as string;

    const milestoneByLead = await call(
      projectMilestonesRoute.POST,
      `/projects/${projectId}/milestones`,
      { method: "POST", body: { name: "Skanery kodów" }, token: janToken },
      { projectId },
    );
    expect(milestoneByLead.status).toBe(201);

    // Lead NIE może zmieniać zespołów ani archiwizować projektu -> 403
    const leadChangeTeams = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { teamIds: [unitMagazynId, unitFinanseId] }, token: janToken },
      { projectId },
    );
    expect(leadChangeTeams.status).toBe(403);

    const leadArchive = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { archived: true }, token: janToken },
      { projectId },
    );
    expect(leadArchive.status).toBe(403);

    // Owner dodaje zespół Finanse -> Gość z Finansów zaczyna widzieć projekt
    const addFinanse = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { teamIds: [unitMagazynId, unitFinanseId] }, token: ownerToken },
      { projectId },
    );
    expect(addFinanse.status).toBe(200);

    const listAfter = await call(projectsRoute.GET, "/projects", { token: goscFinanseToken });
    expect(listAfter.body.data.projects.map((p: { id: string }) => p.id)).toEqual([projectId]);

    const getVisible = await call(
      projectByIdRoute.GET,
      `/projects/${projectId}`,
      { token: goscFinanseToken },
      { projectId },
    );
    expect(getVisible.status).toBe(200);

    // Przejścia statusów: STARTED -> COMPLETED -> CANCELED -> PAUSED
    const completed = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { status: "COMPLETED" }, token: janToken },
      { projectId },
    );
    expect(completed.body.data.startedAt).toBe(initialStartedAt);
    expect(completed.body.data.completedAt).toBeTypeOf("string");
    expect(completed.body.data.canceledAt).toBeNull();

    const canceled = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { status: "CANCELED" }, token: janToken },
      { projectId },
    );
    expect(canceled.body.data.completedAt).toBeNull();
    expect(canceled.body.data.canceledAt).toBeTypeOf("string");

    const paused = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { status: "PAUSED" }, token: janToken },
      { projectId },
    );
    expect(paused.body.data.startedAt).toBe(initialStartedAt);
    expect(paused.body.data.completedAt).toBeNull();
    expect(paused.body.data.canceledAt).toBeNull();

    // Zadanie w projekcie jeszcze bez kamienia: po archiwizacji kamienia nie da się już ustawić
    const issueInProject = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitMagazynId, title: "Zadanie przed archiwizacją", projectId },
      token: ownerToken,
    });
    expect(issueInProject.status).toBe(201);

    // Archiwizacja: znika z domyślnej listy, wraca z includeArchived=true, GET nadal działa, edycja daje 409,
    // a przypisanie zarchiwizowanego projektu do zadania daje 422
    const archived = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { archived: true }, token: ownerToken },
      { projectId },
    );
    expect(archived.status).toBe(200);
    expect(archived.body.data.archivedAt).toBeTypeOf("string");

    const listDefault = await call(projectsRoute.GET, "/projects", { token: ownerToken });
    expect(listDefault.body.data.projects).toEqual([]);

    const listWithArchived = await call(projectsRoute.GET, "/projects?includeArchived=true", { token: ownerToken });
    expect(listWithArchived.body.data.projects.map((p: { id: string }) => p.id)).toEqual([projectId]);

    const getArchived = await call(
      projectByIdRoute.GET,
      `/projects/${projectId}`,
      { token: ownerToken },
      { projectId },
    );
    expect(getArchived.status).toBe(200);

    const editArchived = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { name: "Próba na archiwum" }, token: ownerToken },
      { projectId },
    );
    expect(editArchived.status).toBe(409);

    const issueOnArchived = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitMagazynId, title: "Zadanie w archiwum", projectId },
      token: ownerToken,
    });
    expect(issueOnArchived.status).toBe(422);
    expect(issueOnArchived.body.error.details[0].field).toBe("projectId");

    const milestoneOnArchived = await call(
      issueByIdRoute.PATCH,
      `/issues/${issueInProject.body.data.id}`,
      { method: "PATCH", body: { projectMilestoneId: milestoneByLead.body.data.id }, token: ownerToken },
      { issueId: issueInProject.body.data.id },
    );
    expect(milestoneOnArchived.status).toBe(422);
    expect(milestoneOnArchived.body.error.details[0].field).toBe("projectId");

    // Przywrócenie z archiwum przywraca edycję
    const unarchived = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { archived: false }, token: ownerToken },
      { projectId },
    );
    expect(unarchived.status).toBe(200);
    expect(unarchived.body.data.archivedAt).toBeNull();
  });

  it("pilnuje członków projektu (idempotentne dodanie, zakaz usunięcia leada 409) oraz odpinania zespołów (409 z zadaniami, OK bez zadań)", async () => {
    const proj = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: {
        name: "Projekt zespołowy",
        teamIds: [unitMagazynId, unitFinanseId],
        leadAccountId: jan.accountId,
      },
      token: ownerToken,
    });
    const projectId = proj.body.data.id as string;

    // Dodanie członka i ponowne (idempotentne) dodanie -> 200 z listą członków
    const add1 = await call(
      projectMembersRoute.POST,
      `/projects/${projectId}/members`,
      { method: "POST", body: { accountId: beata.accountId }, token: janToken },
      { projectId },
    );
    expect(add1.status).toBe(200);
    expect(add1.body.data.members.map((m: { accountId: string }) => m.accountId).sort()).toEqual(
      [beata.accountId, jan.accountId].sort(),
    );

    const add2 = await call(
      projectMembersRoute.POST,
      `/projects/${projectId}/members`,
      { method: "POST", body: { accountId: beata.accountId }, token: janToken },
      { projectId },
    );
    expect(add2.status).toBe(200);
    expect(add2.body.data.members).toHaveLength(2);

    // Próba usunięcia bieżącego leada -> 409
    const removeLead = await call(
      projectMemberByIdRoute.DELETE,
      `/projects/${projectId}/members/${jan.accountId}`,
      { method: "DELETE", token: ownerToken },
      { projectId, accountId: jan.accountId },
    );
    expect(removeLead.status).toBe(409);

    // Usunięcie zwykłego członka -> 204
    const removeBeata = await call(
      projectMemberByIdRoute.DELETE,
      `/projects/${projectId}/members/${beata.accountId}`,
      { method: "DELETE", token: janToken },
      { projectId, accountId: beata.accountId },
    );
    expect(removeBeata.status).toBe(204);

    // Zadanie w zespole Finanse blokuje odpięcie zespołu Finanse -> 409
    const finIssue = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitFinanseId, title: "Faktura dla projektu", projectId },
      token: ownerToken,
    });
    expect(finIssue.status).toBe(201);

    const removeTeamWithIssue = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { teamIds: [unitMagazynId] }, token: ownerToken },
      { projectId },
    );
    expect(removeTeamWithIssue.status).toBe(409);

    // Odpinamy zespół Magazyn (brak zadań Magazynu w projekcie) -> OK
    const removeTeamWithoutIssue = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { teamIds: [unitFinanseId] }, token: ownerToken },
      { projectId },
    );
    expect(removeTeamWithoutIssue.status).toBe(200);
    expect(removeTeamWithoutIssue.body.data.teams.map((t: { id: string }) => t.id)).toEqual([unitFinanseId]);
  });
});

describe("zadania z projektem i kamieniem milowym, postęp oraz usuwanie kamienia", () => {
  it("obsługuje przypisanie projektu i kamienia, walidacje 422, czyszczenie kamienia, filtry, aktywność, postęp (z zadaniami niewidocznych zespołów) i usunięcie kamienia", async () => {
    const p1 = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Projekt Alfa", color: "purple", teamIds: [unitMagazynId, unitFinanseId] },
        token: ownerToken,
      })
    ).body.data;
    const p2 = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Projekt Beta", color: "green", teamIds: [unitMagazynId] },
        token: ownerToken,
      })
    ).body.data;

    const m1 = (
      await call(
        projectMilestonesRoute.POST,
        `/projects/${p1.id}/milestones`,
        { method: "POST", body: { name: "Etap 1" }, token: ownerToken },
        { projectId: p1.id },
      )
    ).body.data;
    const m2 = (
      await call(
        projectMilestonesRoute.POST,
        `/projects/${p2.id}/milestones`,
        { method: "POST", body: { name: "Etap Beta" }, token: ownerToken },
        { projectId: p2.id },
      )
    ).body.data;

    // 1. Walidacje 422: kamień z innego projektu, zespół spoza projektu
    const wrongMilestone = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitMagazynId, title: "Zły kamień", projectId: p1.id, projectMilestoneId: m2.id },
      token: ownerToken,
    });
    expect(wrongMilestone.status).toBe(422);
    expect(wrongMilestone.body.error.details[0].field).toBe("projectMilestoneId");

    const teamNotInProject = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitKadryId, title: "Zły zespół", projectId: p1.id },
      token: ownerToken,
    });
    expect(teamNotInProject.status).toBe(422);
    expect(teamNotInProject.body.error.details[0].field).toBe("projectId");

    // 2. Tworzenie zadania z projektem i kamieniem milowym
    const issue1 = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: {
        teamId: unitMagazynId,
        title: "Zadanie w Alfa / Etap 1",
        projectId: p1.id,
        projectMilestoneId: m1.id,
      },
      token: ownerToken,
    });
    expect(issue1.status).toBe(201);
    expect(issue1.body.data.project).toEqual({ id: p1.id, name: "Projekt Alfa", color: "purple" });
    expect(issue1.body.data.milestone).toEqual({ id: m1.id, name: "Etap 1" });

    // Zadanie bez projektu (do testu filtra none)
    const issueNoProj = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitMagazynId, title: "Zadanie bez projektu" },
      token: ownerToken,
    });
    expect(issueNoProj.status).toBe(201);

    // 3. Filtry na GET /issues: projectId, projectMilestoneId, none oraz brak wycieku przy niewidocznym projekcie
    const byProject = await call(issuesRoute.GET, `/issues?projectId=${p1.id}`, { token: ownerToken });
    expect(byProject.body.data.map((i: { id: string }) => i.id)).toEqual([issue1.body.data.id]);
    expect(byProject.body.data[0].project).toEqual({ id: p1.id, name: "Projekt Alfa", color: "purple" });
    expect(byProject.body.data[0].milestone).toEqual({ id: m1.id, name: "Etap 1" });

    const byMilestone = await call(issuesRoute.GET, `/issues?projectMilestoneId=${m1.id}`, { token: ownerToken });
    expect(byMilestone.body.data.map((i: { id: string }) => i.id)).toEqual([issue1.body.data.id]);

    const withoutProject = await call(issuesRoute.GET, "/issues?projectId=none", { token: ownerToken });
    expect(withoutProject.body.data.map((i: { id: string }) => i.id)).toEqual([issueNoProj.body.data.id]);

    const hiddenFilter = await call(issuesRoute.GET, `/issues?projectId=${p2.id}`, { token: beataToken });
    expect(hiddenFilter.status).toBe(200);
    expect(hiddenFilter.body.data).toEqual([]);

    // 4. Zmiana projektu czyści kamień milowy i zapisuje PROJECT_CHANGED + MILESTONE_CHANGED w aktywności
    const moved = await call(
      issueByIdRoute.PATCH,
      `/issues/${issue1.body.data.id}`,
      { method: "PATCH", body: { projectId: p2.id }, token: ownerToken },
      { issueId: issue1.body.data.id },
    );
    expect(moved.status).toBe(200);
    expect(moved.body.data.project).toEqual({ id: p2.id, name: "Projekt Beta", color: "green" });
    expect(moved.body.data.milestone).toBeNull();

    const activity = await call(
      issueActivityRoute.GET,
      `/issues/${issue1.body.data.id}/activity`,
      { token: ownerToken },
      { issueId: issue1.body.data.id },
    );
    const eventTypes = activity.body.data
      .filter((item: { kind: string }) => item.kind === "event")
      .map((item: { event: { type: string; before: unknown; after: unknown } }) => item.event);
    expect(eventTypes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "PROJECT_CHANGED",
          before: { id: p1.id, name: "Projekt Alfa" },
          after: { id: p2.id, name: "Projekt Beta" },
        }),
        expect.objectContaining({
          type: "MILESTONE_CHANGED",
          before: { id: m1.id, name: "Etap 1", projectId: p1.id },
          after: null,
        }),
      ]),
    );

    // 5. Postęp projektu liczony po wszystkich nieusuniętych zadaniach (także z zespołu, którego wołający nie widzi)
    const magStates = (
      await call(statesRoute.GET, `/teams/${unitMagazynId}/states`, { token: ownerToken }, { teamId: unitMagazynId })
    ).body.data.states as { id: string; category: string }[];
    const finStates = (
      await call(statesRoute.GET, `/teams/${unitFinanseId}/states`, { token: ownerToken }, { teamId: unitFinanseId })
    ).body.data.states as { id: string; category: string }[];

    const magCompleted = magStates.find((s) => s.category === "COMPLETED")!.id;
    const magCanceled = magStates.find((s) => s.category === "CANCELED")!.id;
    const finStarted = finStates.find((s) => s.category === "STARTED")!.id;

    // 3 zadania w p1: 1 COMPLETED (Magazyn, niewidoczny dla Beaty), 1 CANCELED (Magazyn), 1 STARTED (Finanse)
    const magDoneIssue = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: {
        teamId: unitMagazynId,
        title: "Ukończone w Magazynie",
        stateId: magCompleted,
        projectId: p1.id,
        projectMilestoneId: m1.id,
      },
      token: ownerToken,
    });
    await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: {
        teamId: unitMagazynId,
        title: "Anulowane w Magazynie",
        stateId: magCanceled,
        projectId: p1.id,
        projectMilestoneId: m1.id,
      },
      token: ownerToken,
    });
    const finOpenIssue = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: {
        teamId: unitFinanseId,
        title: "Otwarte w Finansach",
        stateId: finStarted,
        projectId: p1.id,
        projectMilestoneId: m1.id,
      },
      token: ownerToken,
    });

    // Beata (ma dostęp tylko do Finansów) widzi liczby postępu obejmujące też zadania z Magazynu:
    // total=3, completed=1, canceled=1 -> 1 / (3 - 1) = 50%
    const detailForBeata = await call(
      projectByIdRoute.GET,
      `/projects/${p1.id}`,
      { token: beataToken },
      { projectId: p1.id },
    );
    expect(detailForBeata.status).toBe(200);
    expect(detailForBeata.body.data.progress).toEqual({
      total: 3,
      completed: 1,
      canceled: 1,
      percent: 50,
    });
    expect(detailForBeata.body.data.milestones[0].progress).toEqual({
      total: 3,
      completed: 1,
      canceled: 1,
      percent: 50,
    });

    // 6. Usunięcie kamienia milowego czyści go w zadaniach (i zapisuje MILESTONE_CHANGED)
    const deletedMilestone = await call(
      projectMilestoneByIdRoute.DELETE,
      `/projects/${p1.id}/milestones/${m1.id}`,
      { method: "DELETE", token: ownerToken },
      { projectId: p1.id, milestoneId: m1.id },
    );
    expect(deletedMilestone.status).toBe(204);

    const refreshedIssue = await call(
      issueByIdRoute.GET,
      `/issues/${finOpenIssue.body.data.id}`,
      { token: ownerToken },
      { issueId: finOpenIssue.body.data.id },
    );
    expect(refreshedIssue.body.data.project.id).toBe(p1.id);
    expect(refreshedIssue.body.data.milestone).toBeNull();

    const refreshedMagIssue = await call(
      issueByIdRoute.GET,
      `/issues/${magDoneIssue.body.data.id}`,
      { token: ownerToken },
      { issueId: magDoneIssue.body.data.id },
    );
    expect(refreshedMagIssue.body.data.milestone).toBeNull();
  });
});

describe("aktualizacje projektu oraz izolacja firm (RLS)", () => {
  it("obsługuje tworzenie przez członka, edycję wyłącznie przez autora, usuwanie przez projects.manage, ukrywanie usuniętych i stronicowanie kursorowe", async () => {
    const project = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: {
          name: "Aktualizacje testowe",
          teamIds: [unitMagazynId],
          memberAccountIds: [jan.accountId],
        },
        token: ownerToken,
      })
    ).body.data;
    const projectId = project.id as string;

    // Członek (Jan) dodaje trzy aktualizacje
    const u1 = await call(
      projectUpdatesRoute.POST,
      `/projects/${projectId}/updates`,
      { method: "POST", body: { health: "ON_TRACK", body: "Aktualizacja 1" }, token: janToken },
      { projectId },
    );
    expect(u1.status).toBe(201);
    expect(u1.body.data.author).toEqual({ accountId: jan.accountId, name: "Jan Kowalski" });

    const u2 = await call(
      projectUpdatesRoute.POST,
      `/projects/${projectId}/updates`,
      { method: "POST", body: { health: "AT_RISK", body: "Aktualizacja 2" }, token: janToken },
      { projectId },
    );
    expect(u2.status).toBe(201);

    const u3 = await call(
      projectUpdatesRoute.POST,
      `/projects/${projectId}/updates`,
      { method: "POST", body: { health: "OFF_TRACK", body: "Aktualizacja 3" }, token: janToken },
      { projectId },
    );
    expect(u3.status).toBe(201);

    // Edycja cudzej aktualizacji (nawet przez osobę z projects.manage) -> 403
    const editByOther = await call(
      projectUpdateByIdRoute.PATCH,
      `/projects/${projectId}/updates/${u2.body.data.id}`,
      { method: "PATCH", body: { body: "Cudza edycja" }, token: annaToken },
      { projectId, updateId: u2.body.data.id },
    );
    expect(editByOther.status).toBe(403);

    // Edycja własnej aktualizacji przez autora ustawia editedAt
    const editByAuthor = await call(
      projectUpdateByIdRoute.PATCH,
      `/projects/${projectId}/updates/${u2.body.data.id}`,
      { method: "PATCH", body: { health: "ON_TRACK", body: "Aktualizacja 2 poprawiona" }, token: janToken },
      { projectId, updateId: u2.body.data.id },
    );
    expect(editByAuthor.status).toBe(200);
    expect(editByAuthor.body.data.editedAt).toBeTypeOf("string");
    expect(editByAuthor.body.data.body).toBe("Aktualizacja 2 poprawiona");

    // Usunięcie cudzej aktualizacji przez osobę z projects.manage (Anna) -> 204
    const deleteByManager = await call(
      projectUpdateByIdRoute.DELETE,
      `/projects/${projectId}/updates/${u3.body.data.id}`,
      { method: "DELETE", token: annaToken },
      { projectId, updateId: u3.body.data.id },
    );
    expect(deleteByManager.status).toBe(204);

    // Miękko usunięta aktualizacja znika z listy i z latestUpdate; stronicowanie kursorowe od najnowszej
    const page1 = await call(
      projectUpdatesRoute.GET,
      `/projects/${projectId}/updates?limit=1`,
      { token: annaToken },
      { projectId },
    );
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(1);
    expect(page1.body.data[0].id).toBe(u2.body.data.id);
    expect(page1.body.meta.nextCursor).toBeTypeOf("string");

    const page2 = await call(
      projectUpdatesRoute.GET,
      `/projects/${projectId}/updates?limit=1&cursor=${encodeURIComponent(page1.body.meta.nextCursor)}`,
      { token: annaToken },
      { projectId },
    );
    expect(page2.status).toBe(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.data[0].id).toBe(u1.body.data.id);
    expect(page2.body.meta.nextCursor).toBeNull();

    const detail = await call(projectByIdRoute.GET, `/projects/${projectId}`, { token: annaToken }, { projectId });
    expect(detail.body.data.latestUpdate.id).toBe(u2.body.data.id);
  });

  it("izoluje projekty między firmami (projekt firmy X zwraca 404 dla firmy Y)", async () => {
    const projectInAcme = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Tajny projekt Acme", teamIds: [unitMagazynId] },
        token: ownerToken,
      })
    ).body.data;

    const betaOrg = fakeCore.organization({ name: "Beta", domain: "beta.test" });
    betaOrg.grantEntitlement("kivotasks");
    const betaOwner = betaOrg.addEmployee({
      firstName: "Bartosz",
      lastName: "Beta",
      isOwner: true,
    });
    const betaToken = await betaOrg.signUserToken(betaOwner.accountId, { audience: API });

    const listBeta = await call(projectsRoute.GET, "/projects", { token: betaToken });
    expect(listBeta.status).toBe(200);
    expect(listBeta.body.data.projects).toEqual([]);

    const getBeta = await call(
      projectByIdRoute.GET,
      `/projects/${projectInAcme.id}`,
      { token: betaToken },
      { projectId: projectInAcme.id },
    );
    expect(getBeta.status).toBe(404);
  });
});

describe("przypadki brzegowe: redakcja aktywności, częściowy zakres, zarchiwizowane projekty/zespoły i miękkie usunięcie zadań", () => {
  it("redaguje nazwy projektu i kamienia w aktywności zadania po odpięciu zespołu i po usunięciu kamienia milowego", async () => {
    // Jan widzi tylko Magazyn; projekt P obejmuje Magazyn + Finanse z kamieniem M
    const projectP = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Poufny projekt Zarządu", teamIds: [unitMagazynId, unitFinanseId] },
        token: ownerToken,
      })
    ).body.data;

    const milestoneM = (
      await call(
        projectMilestonesRoute.POST,
        `/projects/${projectP.id}/milestones`,
        { method: "POST", body: { name: "Tajny kamień M" }, token: ownerToken },
        { projectId: projectP.id },
      )
    ).body.data;

    // Zadanie w Magazynie dostaje P + M, a następnie zostaje odpięte od P
    const issue = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitMagazynId, title: "Zadanie z historią projektu" },
        token: ownerToken,
      })
    ).body.data;

    const attachRes = await call(
      issueByIdRoute.PATCH,
      `/issues/${issue.id}`,
      { method: "PATCH", body: { projectId: projectP.id, projectMilestoneId: milestoneM.id }, token: ownerToken },
      { issueId: issue.id },
    );
    expect(attachRes.status).toBe(200);

    const detachRes = await call(
      issueByIdRoute.PATCH,
      `/issues/${issue.id}`,
      { method: "PATCH", body: { projectId: null }, token: ownerToken },
      { issueId: issue.id },
    );
    expect(detachRes.status).toBe(200);

    // Owner odpina Magazyn od projektu P (Jan traci dostęp do P)
    const removeMag = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectP.id}`,
      { method: "PATCH", body: { teamIds: [unitFinanseId] }, token: ownerToken },
      { projectId: projectP.id },
    );
    expect(removeMag.status).toBe(200);

    const expectEventsRedacted = async () => {
      const activity = await call(
        issueActivityRoute.GET,
        `/issues/${issue.id}/activity`,
        { token: janToken },
        { issueId: issue.id },
      );
      expect(activity.status).toBe(200);
      const events = activity.body.data
        .filter((item: { kind: string }) => item.kind === "event")
        .map(
          (item: {
            event: { type: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null };
          }) => item.event,
        );

      const projectEvents = events.filter((e: { type: string }) => e.type === "PROJECT_CHANGED");
      const milestoneEvents = events.filter((e: { type: string }) => e.type === "MILESTONE_CHANGED");
      expect(projectEvents).toHaveLength(2);
      expect(milestoneEvents).toHaveLength(2);

      for (const e of projectEvents) {
        if (e.before) expect(e.before).toEqual({ id: null, name: null, redacted: true });
        if (e.after) expect(e.after).toEqual({ id: null, name: null, redacted: true });
      }
      for (const e of milestoneEvents) {
        if (e.before) {
          expect(e.before).toEqual({ id: null, name: null, redacted: true });
          expect("projectId" in e.before).toBe(false);
        }
        if (e.after) {
          expect(e.after).toEqual({ id: null, name: null, redacted: true });
          expect("projectId" in e.after).toBe(false);
        }
      }
    };

    // Przed usunięciem kamienia M oba rodzaje zdarzeń są zredagowane dla Jana
    await expectEventsRedacted();

    // Owner usuwa kamień M -> historia nadal pozostaje zredagowana dla Jana (brak wycieku nazwy po usunięciu)
    const delMilestone = await call(
      projectMilestoneByIdRoute.DELETE,
      `/projects/${projectP.id}/milestones/${milestoneM.id}`,
      { method: "DELETE", token: ownerToken },
      { projectId: projectP.id, milestoneId: milestoneM.id },
    );
    expect(delMilestone.status).toBe(204);

    await expectEventsRedacted();
  });

  it("odmawia 403 przy częściowym zakresie projects.manage, sprawdza uprawnienia do aktualizacji, idempotentne DELETE członka i walidację pojedynczej daty", async () => {
    const project = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: {
          name: "Projekt dwuzespołowy",
          teamIds: [unitMagazynId, unitFinanseId],
          leadAccountId: jan.accountId,
          memberAccountIds: [beata.accountId],
          startDate: "2026-12-10",
          targetDate: "2026-12-20",
        },
        token: ownerToken,
      })
    ).body.data;
    const projectId = project.id as string;

    const milestone = (
      await call(
        projectMilestonesRoute.POST,
        `/projects/${projectId}/milestones`,
        { method: "POST", body: { name: "Kamień startowy" }, token: ownerToken },
        { projectId },
      )
    ).body.data;

    const janUpdate = (
      await call(
        projectUpdatesRoute.POST,
        `/projects/${projectId}/updates`,
        { method: "POST", body: { health: "ON_TRACK", body: "Pierwszy status" }, token: janToken },
        { projectId },
      )
    ).body.data;

    // No-op PATCH aktualizacji nie ustawia editedAt
    const noopUpdatePatch = await call(
      projectUpdateByIdRoute.PATCH,
      `/projects/${projectId}/updates/${janUpdate.id}`,
      { method: "PATCH", body: { health: "ON_TRACK", body: "Pierwszy status" }, token: janToken },
      { projectId, updateId: janUpdate.id },
    );
    expect(noopUpdatePatch.status).toBe(200);
    expect(noopUpdatePatch.body.data.editedAt).toBeNull();

    // Anna ma projects.manage wyłącznie na Magazynie (projekt ma Magazyn + Finanse) -> 403 na wszystkie mutacje
    expect(
      (
        await call(
          projectByIdRoute.PATCH,
          `/projects/${projectId}`,
          { method: "PATCH", body: { name: "Zmiana nazwy" }, token: annaToken },
          { projectId },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectByIdRoute.PATCH,
          `/projects/${projectId}`,
          { method: "PATCH", body: { archived: true }, token: annaToken },
          { projectId },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectByIdRoute.PATCH,
          `/projects/${projectId}`,
          { method: "PATCH", body: { teamIds: [unitMagazynId] }, token: annaToken },
          { projectId },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectMembersRoute.POST,
          `/projects/${projectId}/members`,
          { method: "POST", body: { accountId: anna.accountId }, token: annaToken },
          { projectId },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectMemberByIdRoute.DELETE,
          `/projects/${projectId}/members/${beata.accountId}`,
          { method: "DELETE", token: annaToken },
          { projectId, accountId: beata.accountId },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectMilestonesRoute.POST,
          `/projects/${projectId}/milestones`,
          { method: "POST", body: { name: "Niedozwolony kamień" }, token: annaToken },
          { projectId },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectMilestoneByIdRoute.PATCH,
          `/projects/${projectId}/milestones/${milestone.id}`,
          { method: "PATCH", body: { name: "Zmiana kamienia" }, token: annaToken },
          { projectId, milestoneId: milestone.id },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectMilestoneByIdRoute.DELETE,
          `/projects/${projectId}/milestones/${milestone.id}`,
          { method: "DELETE", token: annaToken },
          { projectId, milestoneId: milestone.id },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectUpdateByIdRoute.DELETE,
          `/projects/${projectId}/updates/${janUpdate.id}`,
          { method: "DELETE", token: annaToken },
          { projectId, updateId: janUpdate.id },
        )
      ).status,
    ).toBe(403);

    // Widz (gość Finansów), który nie jest leadem, członkiem ani managerem -> 403 przy POST /updates
    expect(
      (
        await call(
          projectUpdatesRoute.POST,
          `/projects/${projectId}/updates`,
          { method: "POST", body: { health: "ON_TRACK", body: "Próba gościa" }, token: goscFinanseToken },
          { projectId },
        )
      ).status,
    ).toBe(403);

    // Inny członek (Beata) nie może usunąć aktualizacji Jana -> 403; autor (Jan) może -> 204
    expect(
      (
        await call(
          projectUpdateByIdRoute.DELETE,
          `/projects/${projectId}/updates/${janUpdate.id}`,
          { method: "DELETE", token: beataToken },
          { projectId, updateId: janUpdate.id },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          projectUpdateByIdRoute.DELETE,
          `/projects/${projectId}/updates/${janUpdate.id}`,
          { method: "DELETE", token: janToken },
          { projectId, updateId: janUpdate.id },
        )
      ).status,
    ).toBe(204);

    // Walidacja pojedynczej daty względem zapisanej daty w projekcie (startDate=2026-12-10, targetDate=2026-12-20)
    const badTarget = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { targetDate: "2026-12-05" }, token: ownerToken },
      { projectId },
    );
    expect(badTarget.status).toBe(422);
    expect(badTarget.body.error.details[0].field).toBe("targetDate");

    const badStart = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { startDate: "2026-12-25" }, token: ownerToken },
      { projectId },
    );
    expect(badStart.status).toBe(422);
    expect(badStart.body.error.details[0].field).toBe("targetDate");

    // Drugie DELETE /members/{accountId} jest idempotentne i zwraca 204
    expect(
      (
        await call(
          projectMemberByIdRoute.DELETE,
          `/projects/${projectId}/members/${beata.accountId}`,
          { method: "DELETE", token: ownerToken },
          { projectId, accountId: beata.accountId },
        )
      ).status,
    ).toBe(204);
    expect(
      (
        await call(
          projectMemberByIdRoute.DELETE,
          `/projects/${projectId}/members/${beata.accountId}`,
          { method: "DELETE", token: ownerToken },
          { projectId, accountId: beata.accountId },
        )
      ).status,
    ).toBe(204);
  });

  it("nie blokuje odpięcia zespołu ani usunięcia kamienia po miękkim usunięciu zadania oraz obsługuje zarchiwizowany projekt (409 i zasady na zadaniach)", async () => {
    const project = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: {
          name: "Projekt z archiwum i miękkim usunięciem",
          teamIds: [unitMagazynId, unitFinanseId],
          leadAccountId: jan.accountId,
          memberAccountIds: [beata.accountId],
        },
        token: ownerToken,
      })
    ).body.data;
    const projectId = project.id as string;

    const m1 = (
      await call(
        projectMilestonesRoute.POST,
        `/projects/${projectId}/milestones`,
        { method: "POST", body: { name: "Kamień 1" }, token: ownerToken },
        { projectId },
      )
    ).body.data;
    const m2 = (
      await call(
        projectMilestonesRoute.POST,
        `/projects/${projectId}/milestones`,
        { method: "POST", body: { name: "Kamień 2" }, token: ownerToken },
        { projectId },
      )
    ).body.data;

    const update = (
      await call(
        projectUpdatesRoute.POST,
        `/projects/${projectId}/updates`,
        { method: "POST", body: { health: "ON_TRACK", body: "Status przed archiwum" }, token: ownerToken },
        { projectId },
      )
    ).body.data;

    // Zadanie w Finansach przypisane do projektu i kamienia m1 -> po miękkim usunięciu nie blokuje ani odpięcia zespołu, ani usunięcia m1
    const deletedFinIssue = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitFinanseId, title: "Zadanie do miękkiego usunięcia", projectId, projectMilestoneId: m1.id },
        token: ownerToken,
      })
    ).body.data;

    expect(
      (
        await call(
          issueByIdRoute.DELETE,
          `/issues/${deletedFinIssue.id}`,
          { method: "DELETE", token: ownerToken },
          { issueId: deletedFinIssue.id },
        )
      ).status,
    ).toBe(204);

    // Odpięcie Finansów przechodzi mimo miękko usuniętego zadania tego zespołu
    const removeFin = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { teamIds: [unitMagazynId] }, token: ownerToken },
      { projectId },
    );
    expect(removeFin.status).toBe(200);

    // Usunięcie kamienia m1 przechodzi mimo miękko usuniętego zadania na m1 (FK ON DELETE RESTRICT)
    expect(
      (
        await call(
          projectMilestoneByIdRoute.DELETE,
          `/projects/${projectId}/milestones/${m1.id}`,
          { method: "DELETE", token: ownerToken },
          { projectId, milestoneId: m1.id },
        )
      ).status,
    ).toBe(204);

    // Aktywne zadanie w Magazynie z projektem i kamieniem m2 (oraz dodatkowy kamień m3 do próby zmiany)
    const m3 = (
      await call(
        projectMilestonesRoute.POST,
        `/projects/${projectId}/milestones`,
        { method: "POST", body: { name: "Kamień 3" }, token: ownerToken },
        { projectId },
      )
    ).body.data;

    const magIssue = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: {
          teamId: unitMagazynId,
          title: "Zadanie przed archiwizacją projektu",
          projectId,
          projectMilestoneId: m2.id,
        },
        token: ownerToken,
      })
    ).body.data;

    // Archiwizacja projektu -> 409 na członków, kamienie i aktualizacje
    expect(
      (
        await call(
          projectByIdRoute.PATCH,
          `/projects/${projectId}`,
          { method: "PATCH", body: { archived: true }, token: ownerToken },
          { projectId },
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await call(
          projectMembersRoute.POST,
          `/projects/${projectId}/members`,
          { method: "POST", body: { accountId: anna.accountId }, token: ownerToken },
          { projectId },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          projectMemberByIdRoute.DELETE,
          `/projects/${projectId}/members/${beata.accountId}`,
          { method: "DELETE", token: ownerToken },
          { projectId, accountId: beata.accountId },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          projectMilestonesRoute.POST,
          `/projects/${projectId}/milestones`,
          { method: "POST", body: { name: "Nowy w archiwum" }, token: ownerToken },
          { projectId },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          projectMilestoneByIdRoute.PATCH,
          `/projects/${projectId}/milestones/${m2.id}`,
          { method: "PATCH", body: { name: "Edycja w archiwum" }, token: ownerToken },
          { projectId, milestoneId: m2.id },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          projectMilestoneByIdRoute.DELETE,
          `/projects/${projectId}/milestones/${m2.id}`,
          { method: "DELETE", token: ownerToken },
          { projectId, milestoneId: m2.id },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          projectUpdatesRoute.POST,
          `/projects/${projectId}/updates`,
          { method: "POST", body: { health: "AT_RISK", body: "Aktualizacja w archiwum" }, token: ownerToken },
          { projectId },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          projectUpdateByIdRoute.PATCH,
          `/projects/${projectId}/updates/${update.id}`,
          { method: "PATCH", body: { body: "Edycja w archiwum" }, token: ownerToken },
          { projectId, updateId: update.id },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          projectUpdateByIdRoute.DELETE,
          `/projects/${projectId}/updates/${update.id}`,
          { method: "DELETE", token: ownerToken },
          { projectId, updateId: update.id },
        )
      ).status,
    ).toBe(409);

    // 1. Ponowne wysłanie niezmienionych projectId/projectMilestoneId (no-op) w zarchiwizowanym projekcie -> 200
    const noopResend = await call(
      issueByIdRoute.PATCH,
      `/issues/${magIssue.id}`,
      {
        method: "PATCH",
        body: { title: "Nowy tytuł bez zmiany projektu", projectId, projectMilestoneId: m2.id },
        token: ownerToken,
      },
      { issueId: magIssue.id },
    );
    expect(noopResend.status).toBe(200);
    expect(noopResend.body.data.title).toBe("Nowy tytuł bez zmiany projektu");
    expect(noopResend.body.data.project.id).toBe(projectId);
    expect(noopResend.body.data.milestone.id).toBe(m2.id);

    // 2. Zmiana kamienia milowego (na inny lub na null) w ramach tego samego zarchiwizowanego projektu -> 422 field projectId
    const changeMilestoneOnArchived = await call(
      issueByIdRoute.PATCH,
      `/issues/${magIssue.id}`,
      { method: "PATCH", body: { projectMilestoneId: m3.id }, token: ownerToken },
      { issueId: magIssue.id },
    );
    expect(changeMilestoneOnArchived.status).toBe(422);
    expect(changeMilestoneOnArchived.body.error.details[0].field).toBe("projectId");

    const clearMilestoneOnArchived = await call(
      issueByIdRoute.PATCH,
      `/issues/${magIssue.id}`,
      { method: "PATCH", body: { projectMilestoneId: null }, token: ownerToken },
      { issueId: magIssue.id },
    );
    expect(clearMilestoneOnArchived.status).toBe(422);
    expect(clearMilestoneOnArchived.body.error.details[0].field).toBe("projectId");

    // 3. Odpięcie zadania od zarchiwizowanego projektu (projectId: null) pozostaje dozwolone -> 200
    const detachFromArchived = await call(
      issueByIdRoute.PATCH,
      `/issues/${magIssue.id}`,
      { method: "PATCH", body: { projectId: null }, token: ownerToken },
      { issueId: magIssue.id },
    );
    expect(detachFromArchived.status).toBe(200);
    expect(detachFromArchived.body.data.project).toBeNull();
    expect(detachFromArchived.body.data.milestone).toBeNull();
  });

  it("pozwala zachować już przypięty zarchiwizowany zespół przy dodawaniu innego zespołu, a odrzuca dodanie nowo zarchiwizowanego", async () => {
    const project = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Projekt z zespołem zarchiwizowanym w Core", teamIds: [unitMagazynId] },
        token: ownerToken,
      })
    ).body.data;
    const projectId = project.id as string;

    // Symulacja archiwizacji Magazynu i Kadr przez synchronizację Core (K-12) bezpośrednio w bazie
    await getDb().$transaction(async (tx) => {
      await setTransactionOrganization(tx, acme.id);
      await tx.team.update({ where: { id: unitMagazynId }, data: { archivedAt: new Date() } });
      await tx.team.update({ where: { id: unitKadryId }, data: { archivedAt: new Date() } });
    });

    // Zachowanie już przypiętego zarchiwizowanego Magazynu i dodanie aktywnych Finansów -> 200
    const keepArchivedAddActive = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { teamIds: [unitMagazynId, unitFinanseId] }, token: ownerToken },
      { projectId },
    );
    expect(keepArchivedAddActive.status).toBe(200);
    expect(keepArchivedAddActive.body.data.teams.map((t: { id: string }) => t.id).sort()).toEqual(
      [unitMagazynId, unitFinanseId].sort(),
    );

    // Próba dodania nowo zarchiwizowanych Kadr -> 422 field teamIds
    const addNewlyArchived = await call(
      projectByIdRoute.PATCH,
      `/projects/${projectId}`,
      { method: "PATCH", body: { teamIds: [unitMagazynId, unitFinanseId, unitKadryId] }, token: ownerToken },
      { projectId },
    );
    expect(addNewlyArchived.status).toBe(422);
    expect(addNewlyArchived.body.error.details[0].field).toBe("teamIds");
  });

  it("zwraca kamienie milowe na liście projektów tylko przy includeMilestones=true w kolejności sortOrder", async () => {
    const withMilestonesRes = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: {
        name: "Otwarcie Gdańska",
        teamIds: [unitMagazynId],
        startDate: "2026-12-01",
        targetDate: "2027-01-31",
      },
      token: ownerToken,
    });
    expect(withMilestonesRes.status).toBe(201);
    const projectWithId = withMilestonesRes.body.data.id as string;

    const emptyProjectRes = await call(projectsRoute.POST, "/projects", {
      method: "POST",
      body: { name: "Projekt bez kamieni", teamIds: [unitMagazynId] },
      token: ownerToken,
    });
    expect(emptyProjectRes.status).toBe(201);
    const projectEmptyId = emptyProjectRes.body.data.id as string;

    const secondMilestoneRes = await call(
      projectMilestonesRoute.POST,
      `/projects/${projectWithId}/milestones`,
      {
        method: "POST",
        body: { name: "Odbiór końcowy", targetDate: null, sortOrder: 200 },
        token: ownerToken,
      },
      { projectId: projectWithId },
    );
    expect(secondMilestoneRes.status).toBe(201);

    const firstMilestoneRes = await call(
      projectMilestonesRoute.POST,
      `/projects/${projectWithId}/milestones`,
      {
        method: "POST",
        body: { name: "Regały zamontowane", targetDate: "2026-12-20", sortOrder: 100 },
        token: ownerToken,
      },
      { projectId: projectWithId },
    );
    expect(firstMilestoneRes.status).toBe(201);

    // Bez includeMilestones pole milestones nie występuje
    const listDefault = await call(projectsRoute.GET, "/projects", { token: ownerToken });
    expect(listDefault.status).toBe(200);
    for (const item of listDefault.body.data.projects as Record<string, unknown>[]) {
      expect("milestones" in item).toBe(false);
    }

    // Z includeMilestones=true zwraca kamienie posortowane po sortOrder (oraz pustą tablicę bez kamieni)
    const listWithMilestones = await call(projectsRoute.GET, "/projects?includeMilestones=true", {
      token: ownerToken,
    });
    expect(listWithMilestones.status).toBe(200);
    const byId = new Map(
      (listWithMilestones.body.data.projects as { id: string; milestones?: unknown }[]).map((p) => [p.id, p]),
    );
    expect(byId.get(projectWithId)?.milestones).toEqual([
      { id: firstMilestoneRes.body.data.id, name: "Regały zamontowane", targetDate: "2026-12-20" },
      { id: secondMilestoneRes.body.data.id, name: "Odbiór końcowy", targetDate: null },
    ]);
    expect(byId.get(projectEmptyId)?.milestones).toEqual([]);
  });
});
