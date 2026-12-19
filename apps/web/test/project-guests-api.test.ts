/**
 * Testy tras gości projektów (ADR-0109, KivoTasks#81): udostępnianie projektu przez Core `resource-roles`,
 * widoczność `GUEST` dla projektów, zadań, komentarzy, obserwacji i załączników, blokady edycji/zespołów
 * oraz odbieranie dostępu z kontrolą przynależności przypisania do projektu.
 *
 * Testy działają na prawdziwych handlerach Next.js z atrapą `createFakeCore` oraz na prawdziwej bazie
 * PostgreSQL z RLS (`pnpm db:up && pnpm db:migrate`).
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
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as issueAttachmentsRoute from "@/app/api/v1/issues/[issueId]/attachments/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issueCommentsRoute from "@/app/api/v1/issues/[issueId]/comments/route";
import * as issueSubscriptionRoute from "@/app/api/v1/issues/[issueId]/subscription/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as peopleRoute from "@/app/api/v1/people/route";
import * as projectByIdRoute from "@/app/api/v1/projects/[projectId]/route";
import * as projectGuestByIdRoute from "@/app/api/v1/projects/[projectId]/guests/[assignmentId]/route";
import * as projectGuestsRoute from "@/app/api/v1/projects/[projectId]/guests/route";
import * as projectUpdatesRoute from "@/app/api/v1/projects/[projectId]/updates/route";
import * as projectsRoute from "@/app/api/v1/projects/route";
import * as searchRoute from "@/app/api/v1/search/route";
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
import { invalidatePermissionCache } from "@/server/permissions";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.project-guests.test";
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

let unitWebId: string;
let unitSalesId: string;

let owner: CreatedEmployeeWithAccount;
let jan: CreatedEmployeeWithAccount; // Web: issues.read+write + projects.manage
let piotr: CreatedEmployeeWithAccount; // Web: issues.read+write (bez projects.manage)
let anna: CreatedEmployeeWithAccount; // Sprzedaż: ma KivoTasks, bez ról w zespołach (czysty gość RESOURCE)
let bezDostepu: CreatedEmployeeWithAccount; // Sprzedaż: bez włączonego KivoTasks

let janToken: string;
let piotrToken: string;
let annaToken: string;

async function setupSession(org: FakeOrganizationBuilder, employee: CreatedEmployeeWithAccount) {
  const coreToken = await org.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: org.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-project-guests-test",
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

  const web = acme.addUnit({ name: "Web", type: "TEAM" });
  const sales = acme.addUnit({ name: "Sprzedaż", type: "TEAM" });
  unitWebId = web.id;
  unitSalesId = sales.id;

  const projectManagerRoleId = acme.addRole({
    name: "Kierownik projektów",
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
    unitIds: [unitWebId, unitSalesId],
  });
  jan = acme.addEmployee({
    firstName: "Jan",
    lastName: "Kowalski",
    products: ["kivotasks"],
    unitIds: [unitWebId],
  });
  piotr = acme.addEmployee({
    firstName: "Piotr",
    lastName: "Zespołowy",
    products: ["kivotasks"],
    unitIds: [unitWebId],
  });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Nowak",
    products: ["kivotasks"],
    unitIds: [unitSalesId],
  });
  bezDostepu = acme.addEmployee({
    firstName: "Karol",
    lastName: "BezKivo",
    products: [],
    unitIds: [unitSalesId],
  });

  acme.assignRole({
    accountId: jan.accountId,
    roleId: projectManagerRoleId,
    scope: { type: "UNIT", unitId: unitWebId },
  });
  acme.assignRole({
    accountId: piotr.accountId,
    roleId: memberRoleId,
    scope: { type: "UNIT", unitId: unitWebId },
  });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(acme, owner);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitWebId, key: "WEB" } });
  restore();

  janToken = await acme.signUserToken(jan.accountId, { audience: API });
  piotrToken = await acme.signUserToken(piotr.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
});

afterEach(() => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

afterAll(() => {
  vi.restoreAllMocks();
  setCoreRetryForTests();
});

describe("goście projektów KivoTasks (ADR-0109)", () => {
  it("udostępnia projekt gościowi, daje podgląd GUEST i komentowanie, blokuje edycję/upload oraz ukrywa zadanie po przeniesieniu", async () => {
    const projectA = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Nowa strona", teamIds: [unitWebId] },
        token: janToken,
      })
    ).body.data;
    const projectB = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Panel wewnętrzny", teamIds: [unitWebId] },
        token: janToken,
      })
    ).body.data;

    expect(projectA.viewerAccess).toBe("TEAM");
    expect(projectA.canManageGuests).toBe(true);

    // Dwa zadania w zespole Web: jedno w udostępnianym projekcie, drugie poza nim
    const sharedIssue = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitWebId, title: "Makieta strony głównej", projectId: projectA.id },
        token: janToken,
      })
    ).body.data;
    const privateIssue = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitWebId, title: "Tajne zadanie zespołu Web", projectId: projectB.id },
        token: janToken,
      })
    ).body.data;

    await call(
      projectUpdatesRoute.POST,
      `/projects/${projectA.id}/updates`,
      { method: "POST", body: { health: "ON_TRACK", body: "Startujemy z makietą" }, token: janToken },
      { projectId: projectA.id },
    );

    // Jan udostępnia projekt A Annie
    const shareRes = await call(
      projectGuestsRoute.POST,
      `/projects/${projectA.id}/guests`,
      { method: "POST", body: { accountId: anna.accountId }, token: janToken },
      { projectId: projectA.id },
    );
    expect(shareRes.status).toBe(201);
    expect(shareRes.body.data).toMatchObject({
      accountId: anna.accountId,
      name: "Anna Nowak",
      validUntil: null,
      grantedByAccountId: jan.accountId,
      grantedByName: "Jan Kowalski",
    });

    // Anna widzi projekt w `GET /projects?sharedWithMe=true`, w szczegółach i w aktualizacjach
    const sharedList = await call(projectsRoute.GET, "/projects?sharedWithMe=true", { token: annaToken });
    expect(sharedList.status).toBe(200);
    expect(sharedList.body.data.projects).toHaveLength(1);
    expect(sharedList.body.data.projects[0]).toMatchObject({
      id: projectA.id,
      name: "Nowa strona",
      viewerAccess: "GUEST",
    });

    const projectDetail = await call(
      projectByIdRoute.GET,
      `/projects/${projectA.id}`,
      { token: annaToken },
      { projectId: projectA.id },
    );
    expect(projectDetail.status).toBe(200);
    expect(projectDetail.body.data).toMatchObject({
      id: projectA.id,
      viewerAccess: "GUEST",
      canManageGuests: false,
    });

    const projectUpdates = await call(
      projectUpdatesRoute.GET,
      `/projects/${projectA.id}/updates`,
      { token: annaToken },
      { projectId: projectA.id },
    );
    expect(projectUpdates.status).toBe(200);
    expect(projectUpdates.body.data).toHaveLength(1);

    // Anna widzi wyłącznie zadania z udostępnionego projektu (lista, wyszukiwarka, szczegóły GUEST)
    const guestIssues = await call(issuesRoute.GET, `/issues?projectId=${projectA.id}`, { token: annaToken });
    expect(guestIssues.status).toBe(200);
    expect(guestIssues.body.data.map((i: { id: string }) => i.id)).toEqual([sharedIssue.id]);

    const searchRes = await call(searchRoute.GET, "/search?q=Makieta", { token: annaToken });
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.issues.map((i: { id: string }) => i.id)).toEqual([sharedIssue.id]);

    const privateSearch = await call(searchRoute.GET, "/search?q=Tajne", { token: annaToken });
    expect(privateSearch.status).toBe(200);
    expect(privateSearch.body.data.issues).toEqual([]);

    const issueDetail = await call(
      issueByIdRoute.GET,
      `/issues/${sharedIssue.id}`,
      { token: annaToken },
      { issueId: sharedIssue.id },
    );
    expect(issueDetail.status).toBe(200);
    expect(issueDetail.body.data).toMatchObject({
      id: sharedIssue.id,
      viewerAccess: "GUEST",
      viewerCanComment: true,
      cycle: null,
    });

    const privateDetail = await call(
      issueByIdRoute.GET,
      `/issues/${privateIssue.id}`,
      { token: annaToken },
      { issueId: privateIssue.id },
    );
    expect(privateDetail.status).toBe(404);

    // Anna może komentować i obserwować zadanie
    const commentRes = await call(
      issueCommentsRoute.POST,
      `/issues/${sharedIssue.id}/comments`,
      { method: "POST", body: { body: "Proszę dodać cennik na górze strony." }, token: annaToken },
      { issueId: sharedIssue.id },
    );
    expect(commentRes.status).toBe(201);

    const subRes = await call(
      issueSubscriptionRoute.PUT,
      `/issues/${sharedIssue.id}/subscription`,
      { method: "PUT", token: annaToken },
      { issueId: sharedIssue.id },
    );
    expect(subRes.status).toBe(200);
    expect(subRes.body.data).toEqual({ issueId: sharedIssue.id, isSubscribed: true });

    // Anna NIE może edytować zadania, wysyłać załączników ani przeglądać listy zespołów
    const editRes = await call(
      issueByIdRoute.PATCH,
      `/issues/${sharedIssue.id}`,
      { method: "PATCH", body: { title: "Zmiana przez gościa" }, token: annaToken },
      { issueId: sharedIssue.id },
    );
    expect([403, 404]).toContain(editRes.status);

    const uploadReq = new NextRequest(`${BASE}/issues/${sharedIssue.id}/attachments`, {
      method: "POST",
      headers: { host: "kivo.localhost:3500", authorization: `Bearer ${annaToken}` },
    });
    const uploadRes = await issueAttachmentsRoute.POST(uploadReq, {
      params: Promise.resolve({ issueId: sharedIssue.id }),
    });
    expect([403, 404]).toContain(uploadRes.status);

    const teamsRes = await call(teamsRoute.GET, "/teams", { token: annaToken });
    expect(teamsRes.status).toBe(403);

    // Przeniesienie zadania poza udostępniony projekt natychmiast odbiera Annie dostęp -> 404
    const moveRes = await call(
      issueByIdRoute.PATCH,
      `/issues/${sharedIssue.id}`,
      { method: "PATCH", body: { projectId: projectB.id }, token: janToken },
      { issueId: sharedIssue.id },
    );
    expect(moveRes.status).toBe(200);

    const afterMove = await call(
      issueByIdRoute.GET,
      `/issues/${sharedIssue.id}`,
      { token: annaToken },
      { issueId: sharedIssue.id },
    );
    expect(afterMove.status).toBe(404);
  });

  it("odmawia 403 osobie bez projects.manage przy dodawaniu gościa oraz mapuje 409 APP_ACCESS_REQUIRED z Core", async () => {
    const project = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Nowa strona", teamIds: [unitWebId], leadAccountId: piotr.accountId },
        token: janToken,
      })
    ).body.data;

    // Piotr (członek i nawet lead projektu, ale bez projects.manage) dostaje 403
    const nonManagerRes = await call(
      projectGuestsRoute.POST,
      `/projects/${project.id}/guests`,
      { method: "POST", body: { accountId: anna.accountId }, token: piotrToken },
      { projectId: project.id },
    );
    expect(nonManagerRes.status).toBe(403);
    expect(nonManagerRes.body.error.code).toBe("PERMISSION_DENIED");

    // Osoba bez włączonego KivoTasks -> 409 APP_ACCESS_REQUIRED z komunikatem dla użytkownika
    const noAppAccessRes = await call(
      projectGuestsRoute.POST,
      `/projects/${project.id}/guests`,
      { method: "POST", body: { accountId: bezDostepu.accountId }, token: janToken },
      { projectId: project.id },
    );
    expect(noAppAccessRes.status).toBe(409);
    expect(noAppAccessRes.body.error.code).toBe("APP_ACCESS_REQUIRED");
    expect(noAppAccessRes.body.error.message).toBe(
      "Ta osoba nie ma włączonego KivoTasks. Poproś administratora firmy o jego włączenie.",
    );

    // Udostępnienie samemu sobie -> 422, drugie udostępnienie tej samej osobie -> 409
    const selfRes = await call(
      projectGuestsRoute.POST,
      `/projects/${project.id}/guests`,
      { method: "POST", body: { accountId: jan.accountId }, token: janToken },
      { projectId: project.id },
    );
    expect(selfRes.status).toBe(422);

    const firstRes = await call(
      projectGuestsRoute.POST,
      `/projects/${project.id}/guests`,
      { method: "POST", body: { accountId: anna.accountId }, token: janToken },
      { projectId: project.id },
    );
    expect(firstRes.status).toBe(201);
    const duplicateRes = await call(
      projectGuestsRoute.POST,
      `/projects/${project.id}/guests`,
      { method: "POST", body: { accountId: anna.accountId }, token: janToken },
      { projectId: project.id },
    );
    expect(duplicateRes.status).toBe(409);
    expect(duplicateRes.body.error.message).toBe("Ta osoba ma już dostęp do projektu");
  });

  it("odrzuca 404 przy DELETE przypisania z innego projektu i odbiera dostęp dla własnego przypisania (204)", async () => {
    const projectA = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Projekt A", teamIds: [unitWebId] },
        token: janToken,
      })
    ).body.data;
    const projectB = (
      await call(projectsRoute.POST, "/projects", {
        method: "POST",
        body: { name: "Projekt B", teamIds: [unitWebId] },
        token: janToken,
      })
    ).body.data;

    const issueA = (
      await call(issuesRoute.POST, "/issues", {
        method: "POST",
        body: { teamId: unitWebId, title: "Zadanie w A", projectId: projectA.id },
        token: janToken,
      })
    ).body.data;

    const grantA = (
      await call(
        projectGuestsRoute.POST,
        `/projects/${projectA.id}/guests`,
        { method: "POST", body: { accountId: anna.accountId }, token: janToken },
        { projectId: projectA.id },
      )
    ).body.data;
    const grantB = (
      await call(
        projectGuestsRoute.POST,
        `/projects/${projectB.id}/guests`,
        { method: "POST", body: { accountId: anna.accountId }, token: janToken },
        { projectId: projectB.id },
      )
    ).body.data;

    // Próba usunięcia przypisania projektu B przez ścieżkę projektu A -> 404 (B zostaje nienaruszone)
    const crossDelete = await call(
      projectGuestByIdRoute.DELETE,
      `/projects/${projectA.id}/guests/${grantB.assignmentId}`,
      { method: "DELETE", token: janToken },
      { projectId: projectA.id, assignmentId: grantB.assignmentId },
    );
    expect(crossDelete.status).toBe(404);

    const listBStillThere = await call(
      projectGuestsRoute.GET,
      `/projects/${projectB.id}/guests`,
      { token: janToken },
      { projectId: projectB.id },
    );
    expect(listBStillThere.status).toBe(200);
    expect(listBStillThere.body.data.guests).toHaveLength(1);

    // Właściwe usunięcie przypisania projektu A -> 204 i natychmiastowa utrata dostępu Anny do projektu A i jego zadania
    const ownDelete = await call(
      projectGuestByIdRoute.DELETE,
      `/projects/${projectA.id}/guests/${grantA.assignmentId}`,
      { method: "DELETE", token: janToken },
      { projectId: projectA.id, assignmentId: grantA.assignmentId },
    );
    expect(ownDelete.status).toBe(204);

    const projectAAfterRevoke = await call(
      projectByIdRoute.GET,
      `/projects/${projectA.id}`,
      { token: annaToken },
      { projectId: projectA.id },
    );
    expect(projectAAfterRevoke.status).toBe(404);

    const issueAAfterRevoke = await call(
      issueByIdRoute.GET,
      `/issues/${issueA.id}`,
      { token: annaToken },
      { issueId: issueA.id },
    );
    expect(issueAAfterRevoke.status).toBe(404);

    // Dostęp do projektu B nadal działa
    const projectBStillVisible = await call(
      projectByIdRoute.GET,
      `/projects/${projectB.id}`,
      { token: annaToken },
      { projectId: projectB.id },
    );
    expect(projectBStillVisible.status).toBe(200);
  });

  it("GET /api/v1/people odmawia 403 bez projects.manage, wyszukuje bez znaków diakrytycznych i pomija wywołującego", async () => {
    // Piotr bez projects.manage dostaje 403
    const forbidden = await call(peopleRoute.GET, "/people?q=anna", { token: piotrToken });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe("PERMISSION_DENIED");

    // Jan (projects.manage w zespole Web) nie widzi na liście samego siebie i dostaje osoby posortowane według nazwy
    const allRes = await call(peopleRoute.GET, "/people", { token: janToken });
    expect(allRes.status).toBe(200);
    const allIds = allRes.body.data.people.map((person: { accountId: string }) => person.accountId);
    expect(allIds).not.toContain(jan.accountId);
    expect(allIds).toContain(anna.accountId);
    expect(allIds).toContain(owner.accountId);
    expect(allRes.body.data.people.map((person: { name: string }) => person.name)).toEqual([
      "Anna Nowak",
      "Karol BezKivo",
      "Ola Właścicielka",
      "Piotr Zespołowy",
    ]);

    // Dopasowanie bez rozróżniania wielkości liter i polskich znaków (ł, ś)
    const diacriticsRes = await call(peopleRoute.GET, "/people?q=wlascicielka", { token: janToken });
    expect(diacriticsRes.status).toBe(200);
    expect(diacriticsRes.body.data.people).toEqual([{ accountId: owner.accountId, name: "Ola Właścicielka" }]);

    // Limit ogranicza liczbę wyników
    const limitedRes = await call(peopleRoute.GET, "/people?limit=2", { token: janToken });
    expect(limitedRes.status).toBe(200);
    expect(limitedRes.body.data.people).toHaveLength(2);
  });
});
