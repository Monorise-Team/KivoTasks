/**
 * Testy tras triage etapu 3c-3a (KivoTasks#59, ADR-0108) na prawdziwych handlerach Next.js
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
import * as inboxRoute from "@/app/api/v1/inbox/route";
import * as intakeTeamsRoute from "@/app/api/v1/intake-teams/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issueActivityRoute from "@/app/api/v1/issues/[issueId]/activity/route";
import * as commentsRoute from "@/app/api/v1/issues/[issueId]/comments/route";
import * as triageAcceptRoute from "@/app/api/v1/issues/[issueId]/triage/accept/route";
import * as triageDeclineRoute from "@/app/api/v1/issues/[issueId]/triage/decline/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as labelsRoute from "@/app/api/v1/teams/[teamId]/labels/route";
import * as statesRoute from "@/app/api/v1/teams/[teamId]/states/route";
import * as triageSettingsRoute from "@/app/api/v1/teams/[teamId]/triage-settings/route";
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
const FAKE_CORE_URL = "http://core.triage.test";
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

let unitPrdId: string;
let unitMagId: string;

let ola: CreatedEmployeeWithAccount; // Owner (ma pełny dostęp w PRD i MAG)
let anna: CreatedEmployeeWithAccount; // Członek MAG (issues.read + issues.write tylko w MAG, brak dostępu do PRD)
let goscPrd: CreatedEmployeeWithAccount; // Gość PRD (tylko issues.read w PRD, brak write gdziekolwiek)

let olaToken: string;
let annaToken: string;
let goscPrdToken: string;

async function setupSession(employee: CreatedEmployeeWithAccount) {
  const coreToken = await acme.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: acme.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-triage-test",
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
    await tx.$executeRaw`DELETE FROM "public"."comment_reactions"`;
    await tx.$executeRaw`DELETE FROM "public"."comment_mentions"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_comments"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_events"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"`;
    await tx.issueRelation.deleteMany({});
    await tx.issueLabel.deleteMany({});
    await tx.issue.updateMany({ where: { parentId: { not: null } }, data: { parentId: null } });
    await tx.issue.deleteMany({});
    await tx.label.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
}

async function enableTriage(teamId: string) {
  const res = await call(
    triageSettingsRoute.PUT,
    `/teams/${teamId}/triage-settings`,
    { method: "PUT", body: { enabled: true }, token: olaToken },
    { teamId },
  );
  expect(res.status).toBe(200);
  return res.body.data as { enabled: boolean; stateId: string; pendingCount: number };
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

  unitPrdId = acme.addUnit({ name: "Produkt", type: "TEAM" }).id;
  unitMagId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;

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

  ola = acme.addEmployee({
    firstName: "Ola",
    lastName: "Produktowa",
    isOwner: true,
    unitIds: [unitPrdId, unitMagId],
  });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Magazynowa",
    products: ["kivotasks"],
    unitIds: [unitMagId],
  });
  goscPrd = acme.addEmployee({
    firstName: "Gość",
    lastName: "Produktowy",
    products: ["kivotasks"],
    unitIds: [unitPrdId],
  });

  acme.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitMagId } });
  acme.assignRole({ accountId: goscPrd.accountId, roleId: guestRoleId, scope: { type: "UNIT", unitId: unitPrdId } });

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(ola);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitPrdId, key: "PRD" } });
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitMagId, key: "MAG" } });
  restore();

  olaToken = await acme.signUserToken(ola.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  goscPrdToken = await acme.signUserToken(goscPrd.accountId, { audience: API });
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

describe("Triage API (etap 3c-3a, ADR-0108)", () => {
  it("włączenie triage tworzy status kategorii TRIAGE na pierwszej pozycji i ujawnia zespół w intake-teams", async () => {
    const enabled = await enableTriage(unitPrdId);
    expect(enabled.enabled).toBe(true);
    expect(enabled.stateId).toBeTruthy();
    expect(enabled.pendingCount).toBe(0);

    const statesRes = await call(
      statesRoute.GET,
      `/teams/${unitPrdId}/states`,
      { token: olaToken },
      { teamId: unitPrdId },
    );
    expect(statesRes.status).toBe(200);
    expect(statesRes.body.data.states[0]).toMatchObject({
      id: enabled.stateId,
      name: "Triage",
      category: "TRIAGE",
      color: "gray",
      position: 0,
    });
    expect(statesRes.body.data.states[1].position).toBeGreaterThan(0);

    const intakeRes = await call(intakeTeamsRoute.GET, "/intake-teams", { token: annaToken });
    expect(intakeRes.status).toBe(200);
    expect(intakeRes.body.data.teams).toEqual([{ id: unitPrdId, key: "PRD", name: "Produkt" }]);
  });

  it("osoba z write tylko w innym zespole zgłasza sprawę (201), widzi ją w widoku REQUESTER i może komentować, ale nie widzi innych zadań zespołu", async () => {
    await enableTriage(unitPrdId);

    const labelRes = await call(
      labelsRoute.POST,
      `/teams/${unitPrdId}/labels`,
      { method: "POST", body: { name: "Bug", color: "red" }, token: olaToken },
      { teamId: unitPrdId },
    );
    const bugLabelId = labelRes.body.data.id as string;

    const otherPrdIssue = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Poufne zadanie PRD" },
      token: olaToken,
    });
    expect(otherPrdIssue.status).toBe(201);

    const submitted = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: {
        teamId: unitPrdId,
        title: "Eksport CSV gubi polskie znaki",
        description: "Brakuje liter ą, ć, ł w pliku eksportu.",
        priority: 2,
      },
      token: annaToken,
    });
    expect(submitted.status).toBe(201);
    expect(submitted.body.data).toMatchObject({
      teamId: unitPrdId,
      title: "Eksport CSV gubi polskie znaki",
      priority: 2,
      requesterAccountId: anna.accountId,
      viewerAccess: "REQUESTER",
      labels: [],
      project: null,
      milestone: null,
      cycle: null,
      parent: null,
      children: [],
      isSubscribed: true,
    });
    expect(submitted.body.data.state.category).toBe("TRIAGE");

    const requestId = submitted.body.data.id as string;
    const requestIdentifier = submitted.body.data.identifier as string;

    // Zespół dodaje etykietę: zgłaszająca nadal widzi labels: []
    const patched = await call(
      issueByIdRoute.PATCH,
      `/issues/${requestId}`,
      { method: "PATCH", body: { labelIds: [bugLabelId] }, token: olaToken },
      { issueId: requestId },
    );
    expect(patched.status).toBe(200);
    expect(patched.body.data.labels).toHaveLength(1);

    // GET po id oraz po identyfikatorze w widoku REQUESTER
    const byId = await call(issueByIdRoute.GET, `/issues/${requestId}`, { token: annaToken }, { issueId: requestId });
    expect(byId.status).toBe(200);
    expect(byId.body.data.viewerAccess).toBe("REQUESTER");
    expect(byId.body.data.labels).toEqual([]);

    const byIdentifier = await call(
      issueByIdRoute.GET,
      `/issues/${requestIdentifier}`,
      { token: annaToken },
      { issueId: requestIdentifier },
    );
    expect(byIdentifier.status).toBe(200);
    expect(byIdentifier.body.data.id).toBe(requestId);
    expect(byIdentifier.body.data.viewerAccess).toBe("REQUESTER");
    expect(byIdentifier.body.data.labels).toEqual([]);

    // Inne zadanie zespołu PRD -> 404; zwykła lista zespołu PRD -> pusta
    const otherRes = await call(
      issueByIdRoute.GET,
      `/issues/${otherPrdIssue.body.data.id}`,
      { token: annaToken },
      { issueId: otherPrdIssue.body.data.id as string },
    );
    expect(otherRes.status).toBe(404);

    const listPrd = await call(issuesRoute.GET, `/issues?teamId=${unitPrdId}`, { token: annaToken });
    expect(listPrd.status).toBe(200);
    expect(listPrd.body.data).toEqual([]);

    // Zgłaszająca może komentować swoje zgłoszenie
    const commentRes = await call(
      commentsRoute.POST,
      `/issues/${requestId}/comments`,
      { method: "POST", body: { body: "Dotyczy także eksportu miesięcznego." }, token: annaToken },
      { issueId: requestId },
    );
    expect(commentRes.status).toBe(201);
    expect(commentRes.body.data.authorAccountId).toBe(anna.accountId);
  });

  it("odrzuca niedozwolone pole w zgłoszeniu (422) i zachowuje 404/403, gdy triage jest wyłączony", async () => {
    // Bez włączonego triage: Anna (brak odczytu PRD) -> 404; Gość PRD (odczyt bez zapisu) -> 403
    const withoutTriageAnna = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Próba bez triage" },
      token: annaToken,
    });
    expect(withoutTriageAnna.status).toBe(404);

    const withoutTriageGuest = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Próba gościa" },
      token: goscPrdToken,
    });
    expect(withoutTriageGuest.status).toBe(403);

    await enableTriage(unitPrdId);

    const disallowed = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Z niedozwolonym polem", estimate: 3, dueDate: "2026-12-20" },
      token: annaToken,
    });
    expect(disallowed.status).toBe(422);
    expect(disallowed.body.error.code).toBe("VALIDATION_FAILED");
    expect(disallowed.body.error.details).toEqual(
      expect.arrayContaining([
        { field: "dueDate", message: "Zgłoszenie do innego zespołu może mieć tylko tytuł, opis i priorytet" },
        { field: "estimate", message: "Zgłoszenie do innego zespołu może mieć tylko tytuł, opis i priorytet" },
      ]),
    );
  });

  it("przyjęcie zgłoszenia zmienia status, zapisuje TRIAGE_ACCEPTED i wysyła powiadomienie zgłaszającej", async () => {
    await enableTriage(unitPrdId);

    const statesRes = await call(
      statesRoute.GET,
      `/teams/${unitPrdId}/states`,
      { token: olaToken },
      { teamId: unitPrdId },
    );
    const todoState = statesRes.body.data.states.find((s: { category: string }) => s.category === "UNSTARTED");
    expect(todoState).toBeTruthy();

    const submitted = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Eksport CSV gubi polskie znaki" },
      token: annaToken,
    });
    const issueId = submitted.body.data.id as string;

    // Zgłaszająca nie może sama przyjąć zgłoszenia (404)
    const selfAccept = await call(
      triageAcceptRoute.POST,
      `/issues/${issueId}/triage/accept`,
      { method: "POST", body: { stateId: todoState.id }, token: annaToken },
      { issueId },
    );
    expect(selfAccept.status).toBe(404);

    const accepted = await call(
      triageAcceptRoute.POST,
      `/issues/${issueId}/triage/accept`,
      { method: "POST", body: { stateId: todoState.id, assigneeAccountId: ola.accountId }, token: olaToken },
      { issueId },
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.stateId).toBe(todoState.id);
    expect(accepted.body.data.assigneeAccountId).toBe(ola.accountId);
    expect(accepted.body.data.viewerAccess).toBe("TEAM");

    const activityRes = await call(
      issueActivityRoute.GET,
      `/issues/${issueId}/activity`,
      { token: annaToken },
      { issueId },
    );
    expect(activityRes.status).toBe(200);
    const eventTypes = activityRes.body.data
      .filter((item: { kind: string }) => item.kind === "event")
      .map((item: { event: { type: string } }) => item.event.type);
    expect(eventTypes).toContain("TRIAGE_ACCEPTED");
    expect(eventTypes).not.toContain("STATE_CHANGED");

    const inboxRes = await call(inboxRoute.GET, "/inbox", { token: annaToken });
    expect(inboxRes.status).toBe(200);
    expect(inboxRes.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "TRIAGE_ACCEPTED",
          issueId,
          actorAccountId: ola.accountId,
        }),
      ]),
    );
  });

  it("odrzucenie jako duplikat przenosi do CANCELED, tworzy relację DUPLICATE, zdarzenie TRIAGE_DECLINED i wpis w skrzynce", async () => {
    await enableTriage(unitPrdId);

    const canonical = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Znany problem z kodowaniem CSV" },
      token: olaToken,
    });
    expect(canonical.status).toBe(201);
    const canonicalId = canonical.body.data.id as string;

    const submitted = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Duplikat problemu CSV" },
      token: annaToken,
    });
    const issueId = submitted.body.data.id as string;

    const declined = await call(
      triageDeclineRoute.POST,
      `/issues/${issueId}/triage/decline`,
      {
        method: "POST",
        body: { duplicateOfId: canonicalId, comment: "Już nad tym pracujemy w głównym zgłoszeniu." },
        token: olaToken,
      },
      { issueId },
    );
    expect(declined.status).toBe(200);
    expect(declined.body.data.state.category).toBe("CANCELED");
    expect(declined.body.data.canceledAt).toBeTruthy();
    expect(declined.body.data.relations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "DUPLICATE",
          direction: "OUTGOING",
          relatedIssue: expect.objectContaining({ id: canonicalId }),
        }),
      ]),
    );

    // W aktywności zespołu widoczny jest identyfikator duplikatu; w aktywności Anny pola duplikatu są zredagowane
    const teamActivity = await call(
      issueActivityRoute.GET,
      `/issues/${issueId}/activity`,
      { token: olaToken },
      { issueId },
    );
    const teamDeclineEvent = teamActivity.body.data.find(
      (item: { kind: string; event?: { type: string } }) =>
        item.kind === "event" && item.event?.type === "TRIAGE_DECLINED",
    );
    expect(teamDeclineEvent.event.after).toMatchObject({
      reason: "DUPLICATE",
      duplicateOfId: canonicalId,
      duplicateOfIdentifier: canonical.body.data.identifier,
      duplicateOfTeamId: unitPrdId,
    });

    const annaActivity = await call(
      issueActivityRoute.GET,
      `/issues/${issueId}/activity`,
      { token: annaToken },
      { issueId },
    );
    const annaDeclineEvent = annaActivity.body.data.find(
      (item: { kind: string; event?: { type: string } }) =>
        item.kind === "event" && item.event?.type === "TRIAGE_DECLINED",
    );
    expect(annaDeclineEvent.event.after).toMatchObject({
      reason: "DUPLICATE",
      duplicateOfId: null,
      duplicateOfIdentifier: null,
      duplicateOfTeamId: null,
    });

    // Anna dostaje wyłącznie TRIAGE_DECLINED z commentId, bez osobnego COMMENTED
    const inboxRes = await call(inboxRoute.GET, "/inbox", { token: annaToken });
    expect(inboxRes.status).toBe(200);
    const issueInbox = inboxRes.body.data.filter((item: { issueId: string }) => item.issueId === issueId);
    expect(issueInbox).toHaveLength(1);
    expect(issueInbox[0]).toMatchObject({
      kind: "TRIAGE_DECLINED",
      actorAccountId: ola.accountId,
    });
    expect(issueInbox[0].commentId).toBeTruthy();
  });

  it("blokuje wyłączenie triage kodem 409, gdy w kolejce czekają nierozpatrzone zgłoszenia", async () => {
    await enableTriage(unitPrdId);

    const submitted = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Oczekujące zgłoszenie" },
      token: annaToken,
    });
    expect(submitted.status).toBe(201);

    const disableRes = await call(
      triageSettingsRoute.PUT,
      `/teams/${unitPrdId}/triage-settings`,
      { method: "PUT", body: { enabled: false }, token: olaToken },
      { teamId: unitPrdId },
    );
    expect(disableRes.status).toBe(409);
    expect(disableRes.body.error.code).toBe("CONFLICT");
    expect(disableRes.body.error.message).toBe("Najpierw rozpatrz zgłoszenia w kolejce triage");
  });

  it("domyślna lista zadań pomija zgłoszenia z TRIAGE, a triage=true zwraca je od najstarszego", async () => {
    await enableTriage(unitPrdId);

    const normal = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Zwykłe zadanie PRD" },
      token: olaToken,
    });
    expect(normal.status).toBe(201);

    const first = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Pierwsze zgłoszenie" },
      token: annaToken,
    });
    const second = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      body: { teamId: unitPrdId, title: "Drugie zgłoszenie" },
      token: annaToken,
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const defaultList = await call(issuesRoute.GET, `/issues?teamId=${unitPrdId}`, { token: olaToken });
    expect(defaultList.status).toBe(200);
    expect(defaultList.body.data.map((item: { id: string }) => item.id)).toEqual([normal.body.data.id]);

    const triageList = await call(issuesRoute.GET, `/issues?teamId=${unitPrdId}&triage=true&sort=updated`, {
      token: olaToken,
    });
    expect(triageList.status).toBe(200);
    expect(triageList.body.data.map((item: { id: string }) => item.id)).toEqual([
      first.body.data.id,
      second.body.data.id,
    ]);
  });
});
