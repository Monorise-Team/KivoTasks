/**
 * Testy tras zapisanych widoków etapu 3d-1 (KivoTasks#63, ADR-0103) na prawdziwych handlerach Next.js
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
import { KIVOTASKS_PERMISSIONS, MAX_SAVED_VIEWS_PER_OWNER } from "@kivotasks/contracts";
import { uuidv7, withUser } from "@kivotasks/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as teamsRoute from "@/app/api/v1/teams/route";
import * as viewByIdRoute from "@/app/api/v1/views/[viewId]/route";
import * as viewsRoute from "@/app/api/v1/views/route";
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
const FAKE_CORE_URL = "http://core.views.test";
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

let ola: CreatedEmployeeWithAccount; // Owner (tworzy zespoły)
let anna: CreatedEmployeeWithAccount; // Członek MAG: issues.read + issues.write w MAG
let goscMag: CreatedEmployeeWithAccount; // Gość MAG: tylko issues.read w MAG
let liderMag: CreatedEmployeeWithAccount; // Kierownik MAG: issues.read + issues.write + teams.manage w MAG
let beata: CreatedEmployeeWithAccount; // Członek FIN: issues.read + issues.write w FIN (brak dostępu do MAG)

let annaToken: string;
let goscMagToken: string;
let liderMagToken: string;
let beataToken: string;

async function setupSession(employee: CreatedEmployeeWithAccount) {
  const coreToken = await acme.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: acme.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-views-test",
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
    await tx.savedView.deleteMany({});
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
  const guestRoleId = acme.addRole({
    name: "Gość",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"]],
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
  goscMag = acme.addEmployee({
    firstName: "Gość",
    lastName: "Magazynowy",
    products: ["kivotasks"],
    unitIds: [unitMagId],
  });
  liderMag = acme.addEmployee({
    firstName: "Lider",
    lastName: "Magazynu",
    products: ["kivotasks"],
    unitIds: [unitMagId],
  });
  beata = acme.addEmployee({
    firstName: "Beata",
    lastName: "Finansowa",
    products: ["kivotasks"],
    unitIds: [unitFinId],
  });

  acme.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitMagId } });
  acme.assignRole({ accountId: goscMag.accountId, roleId: guestRoleId, scope: { type: "UNIT", unitId: unitMagId } });
  acme.assignRole({
    accountId: liderMag.accountId,
    roleId: managerRoleId,
    scope: { type: "UNIT", unitId: unitMagId },
  });
  acme.assignRole({ accountId: beata.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitFinId } });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(ola);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitMagId, key: "MAG" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitFinId, key: "FIN" } });
  restore();

  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  goscMagToken = await acme.signUserToken(goscMag.accountId, { audience: API });
  liderMagToken = await acme.signUserToken(liderMag.accountId, { audience: API });
  beataToken = await acme.signUserToken(beata.accountId, { audience: API });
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

describe("Zapisane widoki API (etap 3d-1, KivoTasks#63)", () => {
  it("widok osobisty: autor go tworzy, widzi na liście i w szczegółach, a inna osoba dostaje 404 i nie widzi go na liście", async () => {
    const created = await call(viewsRoute.POST, "/views", {
      method: "POST",
      token: annaToken,
      body: {
        name: "Moje pilne",
        description: "Zadania z priorytetem pilnym",
        filters: { priority: 1, assignee: "me" },
        sort: "priority",
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: "Moje pilne",
      description: "Zadania z priorytetem pilnym",
      scope: "PERSONAL",
      team: null,
      owner: { accountId: anna.accountId, name: "Anna Magazynowa" },
      filters: { priority: 1, assignee: "me" },
      layout: "LIST",
      sort: "priority",
      sortOrder: 1000,
      viewerCanEdit: true,
    });

    const viewId = created.body.data.id as string;

    const annaList = await call(viewsRoute.GET, "/views", { token: annaToken });
    expect(annaList.status).toBe(200);
    expect(annaList.body.data.views.map((v: { id: string }) => v.id)).toEqual([viewId]);

    const annaGet = await call(viewByIdRoute.GET, `/views/${viewId}`, { token: annaToken }, { viewId });
    expect(annaGet.status).toBe(200);
    expect(annaGet.body.data.id).toBe(viewId);

    const beataGet = await call(viewByIdRoute.GET, `/views/${viewId}`, { token: beataToken }, { viewId });
    expect(beataGet.status).toBe(404);
    expect(beataGet.body.error.code).toBe("NOT_FOUND");

    const beataList = await call(viewsRoute.GET, "/views", { token: beataToken });
    expect(beataList.status).toBe(200);
    expect(beataList.body.data.views).toEqual([]);
  });

  it("widok zespołu: issues.write tworzy go, issues.read widzi z viewerCanEdit: false i dostaje 403 przy PATCH, osoba spoza zespołu dostaje 404", async () => {
    const created = await call(viewsRoute.POST, "/views", {
      method: "POST",
      token: annaToken,
      body: {
        name: "Reklamacje",
        teamId: unitMagId,
        filters: { priority: 1 },
        layout: "BOARD",
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      name: "Reklamacje",
      scope: "TEAM",
      team: { id: unitMagId, key: "MAG", name: "Magazyn" },
      filters: { teamId: unitMagId.toLowerCase(), priority: 1 },
      layout: "BOARD",
      viewerCanEdit: true,
    });

    const viewId = created.body.data.id as string;

    const guestList = await call(viewsRoute.GET, `/views?teamId=${unitMagId}`, { token: goscMagToken });
    expect(guestList.status).toBe(200);
    expect(guestList.body.data.views).toHaveLength(1);
    expect(guestList.body.data.views[0]).toMatchObject({ id: viewId, viewerCanEdit: false });

    const guestPatch = await call(
      viewByIdRoute.PATCH,
      `/views/${viewId}`,
      { method: "PATCH", token: goscMagToken, body: { name: "Próba edycji" } },
      { viewId },
    );
    expect(guestPatch.status).toBe(403);
    expect(guestPatch.body.error.code).toBe("PERMISSION_DENIED");

    const outsiderGet = await call(viewByIdRoute.GET, `/views/${viewId}`, { token: beataToken }, { viewId });
    expect(outsiderGet.status).toBe(404);
    expect(outsiderGet.body.error.code).toBe("NOT_FOUND");

    const outsiderTeamList = await call(viewsRoute.GET, `/views?teamId=${unitMagId}`, { token: beataToken });
    expect(outsiderTeamList.status).toBe(404);
    expect(outsiderTeamList.body.error.code).toBe("NOT_FOUND");
  });

  it("teams.manage w zespole może edytować i usunąć cudzy widok zespołu, ale nie-autor nie może zmienić teamId (403)", async () => {
    const created = await call(viewsRoute.POST, "/views", {
      method: "POST",
      token: annaToken,
      body: {
        name: "Kolejka MAG",
        teamId: unitMagId,
      },
    });
    expect(created.status).toBe(201);
    const viewId = created.body.data.id as string;

    const managerGet = await call(viewByIdRoute.GET, `/views/${viewId}`, { token: liderMagToken }, { viewId });
    expect(managerGet.status).toBe(200);
    expect(managerGet.body.data.viewerCanEdit).toBe(true);

    const forbiddenUnshare = await call(
      viewByIdRoute.PATCH,
      `/views/${viewId}`,
      { method: "PATCH", token: liderMagToken, body: { teamId: null } },
      { viewId },
    );
    expect(forbiddenUnshare.status).toBe(403);
    expect(forbiddenUnshare.body.error.code).toBe("PERMISSION_DENIED");

    const managerEdit = await call(
      viewByIdRoute.PATCH,
      `/views/${viewId}`,
      { method: "PATCH", token: liderMagToken, body: { name: "Kolejka magazynu" } },
      { viewId },
    );
    expect(managerEdit.status).toBe(200);
    expect(managerEdit.body.data).toMatchObject({ name: "Kolejka magazynu", scope: "TEAM" });

    const managerDelete = await call(
      viewByIdRoute.DELETE,
      `/views/${viewId}`,
      { method: "DELETE", token: liderMagToken },
      { viewId },
    );
    expect(managerDelete.status).toBe(204);

    const afterDelete = await call(viewByIdRoute.GET, `/views/${viewId}`, { token: annaToken }, { viewId });
    expect(afterDelete.status).toBe(404);
  });

  it("walidacja: BOARD bez zespołu, nieznany klucz filtru oraz niedostępny filters.teamId dają 422", async () => {
    const boardWithoutTeam = await call(viewsRoute.POST, "/views", {
      method: "POST",
      token: annaToken,
      body: {
        name: "Tablica bez zespołu",
        layout: "BOARD",
        filters: { priority: 1 },
      },
    });
    expect(boardWithoutTeam.status).toBe(422);
    expect(boardWithoutTeam.body.error.code).toBe("VALIDATION_FAILED");
    expect(boardWithoutTeam.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "layout" })]),
    );

    const unknownFilterKey = await call(viewsRoute.POST, "/views", {
      method: "POST",
      token: annaToken,
      body: {
        name: "Nieznany filtr",
        filters: { priority: 2, unknownKey: "x" },
      },
    });
    expect(unknownFilterKey.status).toBe(422);
    expect(unknownFilterKey.body.error.code).toBe("VALIDATION_FAILED");

    const unreadableFilterTeam = await call(viewsRoute.POST, "/views", {
      method: "POST",
      token: annaToken,
      body: {
        name: "Cudzy zespół w filtrze",
        filters: { teamId: unitFinId },
      },
    });
    expect(unreadableFilterTeam.status).toBe(422);
    expect(unreadableFilterTeam.body.error.code).toBe("VALIDATION_FAILED");
    expect(unreadableFilterTeam.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: "filters.teamId" })]),
    );
  });

  it("udostępnianie widoku osobistego zespołowi i cofnięcie udostępnienia przez autora zmienia scope i filters.teamId", async () => {
    const created = await call(viewsRoute.POST, "/views", {
      method: "POST",
      token: annaToken,
      body: {
        name: "Priorytetowe",
        filters: { priority: 1, assignee: "me" },
      },
    });
    expect(created.status).toBe(201);
    const viewId = created.body.data.id as string;
    expect(created.body.data.scope).toBe("PERSONAL");
    expect(created.body.data.filters.teamId).toBeUndefined();

    const shared = await call(
      viewByIdRoute.PATCH,
      `/views/${viewId}`,
      { method: "PATCH", token: annaToken, body: { teamId: unitMagId } },
      { viewId },
    );
    expect(shared.status).toBe(200);
    expect(shared.body.data).toMatchObject({
      scope: "TEAM",
      team: { id: unitMagId, key: "MAG", name: "Magazyn" },
      filters: { priority: 1, assignee: "me", teamId: unitMagId.toLowerCase() },
    });

    const guestSeesShared = await call(viewByIdRoute.GET, `/views/${viewId}`, { token: goscMagToken }, { viewId });
    expect(guestSeesShared.status).toBe(200);
    expect(guestSeesShared.body.data.viewerCanEdit).toBe(false);

    const unshared = await call(
      viewByIdRoute.PATCH,
      `/views/${viewId}`,
      { method: "PATCH", token: annaToken, body: { teamId: null } },
      { viewId },
    );
    expect(unshared.status).toBe(200);
    expect(unshared.body.data).toMatchObject({
      scope: "PERSONAL",
      team: null,
      filters: { priority: 1, assignee: "me", teamId: unitMagId.toLowerCase() },
    });

    const guestAfterUnshare = await call(viewByIdRoute.GET, `/views/${viewId}`, { token: goscMagToken }, { viewId });
    expect(guestAfterUnshare.status).toBe(404);
  });

  it("limit 50 widoków osobistych zwraca 409 CONFLICT przy próbie dodania kolejnego", async () => {
    await withUser(getDb(), { organizationId: acme.id, accountId: anna.accountId }, async (tx) => {
      await tx.savedView.createMany({
        data: Array.from({ length: MAX_SAVED_VIEWS_PER_OWNER }, (_, idx) => ({
          id: uuidv7(),
          organizationId: acme.id,
          ownerAccountId: anna.accountId,
          teamId: null,
          name: `Widok ${idx + 1}`,
          description: null,
          filters: {},
          layout: "LIST",
          sort: "updated",
          sortOrder: (idx + 1) * 1000,
        })),
      });
    });

    const overLimit = await call(viewsRoute.POST, "/views", {
      method: "POST",
      token: annaToken,
      body: { name: "Pięćdziesiąty pierwszy" },
    });
    expect(overLimit.status).toBe(409);
    expect(overLimit.body.error.code).toBe("CONFLICT");
    expect(overLimit.body.error.message).toContain(String(MAX_SAVED_VIEWS_PER_OWNER));
  });
});
