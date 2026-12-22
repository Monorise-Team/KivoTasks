/**
 * Testy API integracji ze Slackiem, powrotu OAuth i zadania wysyłki kolejki (etap 4h-1b, ADR-0114)
 * na prawdziwym PostgreSQL z RLS i lokalną zaślepką Slack Web API (`node:http`, `SLACK_API_URL`):
 * - podgląd, potwierdzenie, lista i usuwanie własnych połączeń kont (w tym 404 dla przestrzeni innej firmy),
 * - ustawienia kanału zespołu (odrzucenie kanału `is_ext_shared`, zapis nazwy i prywatności ze Slacka),
 * - uprawnienia `/api/v1/integrations/slack` (GET/PATCH/DELETE + best-effort `auth.revoke`),
 * - powrót OAuth `/api/integrations/slack/callback` (`connected` i `TAKEN`),
 * - zadanie kolejki `runSlackOutboxJobOnce` (wysyłka, wstrzymanie przy `is_ext_shared`, backoff i `FAILED` po 8 próbach).
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`).
 */
import { randomBytes } from "node:crypto";
import type { Authenticated, Session } from "@monorise-team/auth/next";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { uuidv7, withUser } from "@kivotasks/db";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as slackCallbackRoute from "@/app/api/integrations/slack/callback/route";
import * as slackConnectRoute from "@/app/api/v1/integrations/slack/connect/route";
import * as slackInstallationByIdRoute from "@/app/api/v1/integrations/slack/installations/[installationId]/route";
import * as slackIntegrationRoute from "@/app/api/v1/integrations/slack/route";
import * as meSlackLinkByIdRoute from "@/app/api/v1/me/slack-links/[installationId]/route";
import * as meSlackLinksPreviewRoute from "@/app/api/v1/me/slack-links/preview/route";
import * as meSlackLinksRoute from "@/app/api/v1/me/slack-links/route";
import * as teamSlackChannelsRoute from "@/app/api/v1/teams/[teamId]/slack/channels/route";
import * as teamSlackRoute from "@/app/api/v1/teams/[teamId]/slack/route";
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
import { prismaIssuesStore } from "@/server/issues-store-prisma";
import { invalidatePermissionCache } from "@/server/permissions";
import { SLACK_CONNECT_COOKIE_NAME } from "@/server/slack-connect-state";
import { createSlackLinkToken } from "@/server/slack-link-token";
import { runSlackOutboxJobOnce, SLACK_OUTBOX_MAX_ATTEMPTS } from "@/server/slack-outbox-job";
import { saveConnectedSlackInstallation } from "@/server/slack-store-prisma";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";
import { startFakeSlackApiServer, type FakeSlackApiServer } from "./helpers/slack-stub";

const API = "http://kivo.localhost:3500";
const APP_URL = "http://kivotasks.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.slack-api.test";
const CLIENT_ID = "kivotasks-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const SLACK_SIGNING_SECRET = "sekret-podpisu-slack-api-test";
const SLACK_STATE_SECRET = "sekret-stanu-slack-api-test";
const SLACK_ENCRYPTION_KEY = `k1:${randomBytes(32).toString("base64")}`;

const originalFetch = globalThis.fetch;

const SAVED_ENV_KEYS = [
  "CORE_AUTH_URL",
  "CORE_API_URL",
  "KIVOTASKS_APP_URL",
  "KIVOTASKS_CORE_JWKS",
  "SLACK_SIGNING_SECRET",
  "SLACK_STATE_SECRET",
  "SLACK_TOKEN_ENCRYPTION_KEYS",
  "SLACK_CLIENT_ID",
  "SLACK_CLIENT_SECRET",
  "SLACK_API_URL",
] as const;
const originalEnv = Object.fromEntries(SAVED_ENV_KEYS.map((key) => [key, process.env[key]]));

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
    headers: response.headers,
    body:
      response.status === 204
        ? ({ data: null, meta: null, error: null } as TestEnvelope)
        : ((await response.json()) as TestEnvelope),
  }));
}

let fakeCore: FakeCore;
let slackServer: FakeSlackApiServer;
let acme: FakeOrganizationBuilder;
let beta: FakeOrganizationBuilder;
let unitMagId: string;
let ola: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount;
let marek: CreatedEmployeeWithAccount;
let olaToken: string;
let annaToken: string;
let marekToken: string;

async function mockSessionFor(org: FakeOrganizationBuilder, employee: CreatedEmployeeWithAccount) {
  const coreToken = await org.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: org.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-slack-test",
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
    await tx.slackInstallation.deleteMany({});
    await tx.$executeRaw`DELETE FROM "public"."issue_events"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"`;
    await tx.$executeRaw`DELETE FROM "public"."inbox_items"`;
    await tx.issue.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  await getDb().teamOrganization.deleteMany({ where: { organizationId } });
}

beforeAll(async () => {
  slackServer = await startFakeSlackApiServer();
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
  process.env.KIVOTASKS_APP_URL = APP_URL;
  process.env.SLACK_SIGNING_SECRET = SLACK_SIGNING_SECRET;
  process.env.SLACK_STATE_SECRET = SLACK_STATE_SECRET;
  process.env.SLACK_TOKEN_ENCRYPTION_KEYS = SLACK_ENCRYPTION_KEY;
  process.env.SLACK_CLIENT_ID = "slack-client-id-test";
  process.env.SLACK_CLIENT_SECRET = "slack-client-secret-test";
  process.env.SLACK_API_URL = slackServer.baseUrl;
  delete process.env.KIVOTASKS_CORE_JWKS;
});

beforeEach(async () => {
  fakeCore.reset();
  slackServer.reset();
  setCoreRetryForTests(false);
  invalidatePermissionCache();
  invalidateDirectoryNamesCache();
  resetMachineCoreTokenCache();

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("kivotasks");
  unitMagId = acme.addUnit({ name: "Magazyn", type: "TEAM" }).id;

  const memberRoleId = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
  }).id;

  ola = acme.addEmployee({ firstName: "Ola", lastName: "Właścicielska", isOwner: true, unitIds: [unitMagId] });
  anna = acme.addEmployee({
    firstName: "Anna",
    lastName: "Magazynowa",
    products: ["kivotasks"],
    unitIds: [unitMagId],
  });
  acme.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitMagId } });

  beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
  beta.grantEntitlement("kivotasks");
  marek = beta.addEmployee({ firstName: "Marek", lastName: "Inny", isOwner: true });

  const coreFetch = createFakeCoreWithUnitsFetch(fakeCore);
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(slackServer.baseUrl)) {
      return originalFetch(input, init);
    }
    return coreFetch(input, init);
  });

  await prismaIssuesStore.createTeamWithDefaultStates(
    { organizationId: acme.id, accountId: ola.accountId },
    { id: unitMagId, key: "MAG", name: "Magazyn" },
  );

  olaToken = await acme.signUserToken(ola.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  marekToken = await beta.signUserToken(marek.accountId, { audience: API });
});

afterEach(async () => {
  await cleanupOrg(acme.id, ola.accountId);
  await cleanupOrg(beta.id, marek.accountId);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await slackServer.close();
  await getDb().$disconnect();
  for (const key of SAVED_ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("API integracji ze Slackiem, OAuth i kolejka wysyłki", () => {
  it("obsługuje podgląd, potwierdzenie, listę i usuwanie własnych połączeń kont oraz zwraca 404 dla przestrzeni innej firmy", async () => {
    const slackTeamId = `T${uuidv7().replace(/-/g, "").slice(-10).toUpperCase()}`;
    const saved = await saveConnectedSlackInstallation(
      { organizationId: acme.id, accountId: ola.accountId },
      {
        slackTeamId,
        teamName: "Acme Slack",
        botUserId: "U0BOT0001",
        scopes: "commands,chat:write",
        botToken: "xoxb-test-token-1",
        refreshToken: null,
        botTokenExpiresAt: null,
      },
    );
    expect(saved.status).toBe("SAVED");
    const installationId = saved.status === "SAVED" ? saved.installationId : "";

    const token1 = createSlackLinkToken({ slackTeamId, slackUserId: "U0ANNA0001", slackUserName: "anna" });

    // Niepoprawny token -> 400 VALIDATION_FAILED
    const invalid = await call(meSlackLinksPreviewRoute.POST, "/me/slack-links/preview", {
      method: "POST",
      token: annaToken,
      body: { token: "zly.token" },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe("VALIDATION_FAILED");

    // Przestrzeń Acme dla osoby z firmy Beta -> 404
    const foreignPreview = await call(meSlackLinksPreviewRoute.POST, "/me/slack-links/preview", {
      method: "POST",
      token: marekToken,
      body: { token: token1 },
    });
    expect(foreignPreview.status).toBe(404);

    // Poprawny podgląd i potwierdzenie dla Anny
    const preview = await call(meSlackLinksPreviewRoute.POST, "/me/slack-links/preview", {
      method: "POST",
      token: annaToken,
      body: { token: token1 },
    });
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ slackTeamName: "Acme Slack", slackUserName: "anna" });

    const confirmed = await call(meSlackLinksRoute.POST, "/me/slack-links", {
      method: "POST",
      token: annaToken,
      body: { token: token1 },
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toMatchObject({
      installationId,
      slackTeamName: "Acme Slack",
      slackUserId: "U0ANNA0001",
      slackUserName: "anna",
    });

    // Zastąpienie konta Slack dla tej samej osoby w tej samej instalacji
    const token2 = createSlackLinkToken({ slackTeamId, slackUserId: "U0ANNA0002", slackUserName: "anna-nowa" });
    const replaced = await call(meSlackLinksRoute.POST, "/me/slack-links", {
      method: "POST",
      token: annaToken,
      body: { token: token2 },
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body.data.slackUserId).toBe("U0ANNA0002");

    // Lista zawiera wyłącznie własne połączenia
    const annaList = await call(meSlackLinksRoute.GET, "/me/slack-links", { token: annaToken });
    expect(annaList.status).toBe(200);
    expect(annaList.body.data.links).toHaveLength(1);
    const olaList = await call(meSlackLinksRoute.GET, "/me/slack-links", { token: olaToken });
    expect(olaList.body.data.links).toEqual([]);

    const removed = await call(
      meSlackLinkByIdRoute.DELETE,
      `/me/slack-links/${installationId}`,
      { method: "DELETE", token: annaToken },
      { installationId },
    );
    expect(removed.status).toBe(204);
  });

  it("odrzuca kanał współdzielony z inną firmą (is_ext_shared) i zapisuje kanał zespołu ze Slacka", async () => {
    const slackTeamId = `T${uuidv7().replace(/-/g, "").slice(-10).toUpperCase()}`;
    const saved = await saveConnectedSlackInstallation(
      { organizationId: acme.id, accountId: ola.accountId },
      {
        slackTeamId,
        teamName: "Acme Slack",
        botUserId: "U0BOT0001",
        scopes: "commands,chat:write,channels:read,groups:read",
        botToken: "xoxb-test-token-2",
        refreshToken: null,
        botTokenExpiresAt: null,
      },
    );
    const installationId = saved.status === "SAVED" ? saved.installationId : "";

    slackServer.on("conversations.list", () => ({
      body: {
        ok: true,
        channels: [
          { id: "C0EXT0001", name: "partner-wspolny", is_private: false, is_archived: false, is_ext_shared: true },
          { id: "C0MAGAZYN", name: "magazyn-zadania", is_private: true, is_archived: false, is_ext_shared: false },
          { id: "C0BIURO01", name: "biuro", is_private: false, is_archived: false, is_ext_shared: false },
        ],
      },
    }));

    const listRes = await call(
      teamSlackChannelsRoute.GET,
      `/teams/${unitMagId}/slack/channels?installationId=${installationId}`,
      { token: olaToken },
      { teamId: unitMagId },
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.channels).toEqual([
      { id: "C0BIURO01", name: "biuro", isPrivate: false },
      { id: "C0MAGAZYN", name: "magazyn-zadania", isPrivate: true },
    ]);

    slackServer.on("conversations.info", (recorded) => {
      if (recorded.params.channel === "C0EXT0001") {
        return {
          body: {
            ok: true,
            channel: { id: "C0EXT0001", name: "partner", is_private: false, is_archived: false, is_ext_shared: true },
          },
        };
      }
      return {
        body: {
          ok: true,
          channel: {
            id: "C0MAGAZYN",
            name: "magazyn-zadania",
            is_private: true,
            is_archived: false,
            is_ext_shared: false,
          },
        },
      };
    });

    const rejected = await call(
      teamSlackRoute.PUT,
      `/teams/${unitMagId}/slack`,
      {
        method: "PUT",
        token: olaToken,
        body: { installationId, channelId: "C0EXT0001", events: ["ISSUE_CREATED"] },
      },
      { teamId: unitMagId },
    );
    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe("VALIDATION_FAILED");

    const updated = await call(
      teamSlackRoute.PUT,
      `/teams/${unitMagId}/slack`,
      {
        method: "PUT",
        token: olaToken,
        body: { installationId, channelId: "C0MAGAZYN", events: ["ISSUE_CREATED", "SLA_BREACHED"] },
      },
      { teamId: unitMagId },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.data.channel).toMatchObject({
      installationId,
      slackTeamName: "Acme Slack",
      channelId: "C0MAGAZYN",
      channelName: "magazyn-zadania",
      isPrivate: true,
      events: ["ISSUE_CREATED", "SLA_BREACHED"],
      pausedReason: null,
    });
  });

  it("egzekwuje uprawnienia GET/PATCH/DELETE na /api/v1/integrations/slack i odwołuje token przy odłączaniu", async () => {
    const slackTeamId = `T${uuidv7().replace(/-/g, "").slice(-10).toUpperCase()}`;
    const saved = await saveConnectedSlackInstallation(
      { organizationId: acme.id, accountId: ola.accountId },
      {
        slackTeamId,
        teamName: "Acme Slack",
        botUserId: "U0BOT0001",
        scopes: "commands,chat:write",
        botToken: "xoxb-test-token-revoke",
        refreshToken: null,
        botTokenExpiresAt: null,
      },
    );
    const installationId = saved.status === "SAVED" ? saved.installationId : "";

    // Członek bez integrations.manage -> 403
    expect((await call(slackIntegrationRoute.GET, "/integrations/slack", { token: annaToken })).status).toBe(403);
    expect(
      (
        await call(
          slackInstallationByIdRoute.PATCH,
          `/integrations/slack/installations/${installationId}`,
          { method: "PATCH", token: annaToken, body: { linkPreviewsEnabled: false } },
          { installationId },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          slackInstallationByIdRoute.DELETE,
          `/integrations/slack/installations/${installationId}`,
          { method: "DELETE", token: annaToken },
          { installationId },
        )
      ).status,
    ).toBe(403);

    // Owner firmy -> 200, 200, 204 + auth.revoke
    const listed = await call(slackIntegrationRoute.GET, "/integrations/slack", { token: olaToken });
    expect(listed.status).toBe(200);
    expect(listed.body.data).toMatchObject({ configured: true, connectAvailable: true });
    expect(listed.body.data.installations).toHaveLength(1);

    const patched = await call(
      slackInstallationByIdRoute.PATCH,
      `/integrations/slack/installations/${installationId}`,
      { method: "PATCH", token: olaToken, body: { linkPreviewsEnabled: false } },
      { installationId },
    );
    expect(patched.status).toBe(200);
    expect(patched.body.data.linkPreviewsEnabled).toBe(false);

    const deleted = await call(
      slackInstallationByIdRoute.DELETE,
      `/integrations/slack/installations/${installationId}`,
      { method: "DELETE", token: olaToken },
      { installationId },
    );
    expect(deleted.status).toBe(204);
    expect(slackServer.calls.some((c) => c.method === "auth.revoke")).toBe(true);
  });

  it("obsługuje powrót OAuth Slacka (sukces i TAKEN dla przestrzeni innej firmy)", async () => {
    const slackTeamId = `T${uuidv7().replace(/-/g, "").slice(-10).toUpperCase()}`;
    slackServer.on("oauth.v2.access", () => ({
      body: {
        ok: true,
        access_token: "xoxb-test-oauth-token",
        bot_user_id: "U0BOT0099",
        scope: "commands,chat:write,chat:write.public,channels:read,groups:read,links:read,links:write",
        team: { id: slackTeamId, name: "Acme OAuth" },
        is_enterprise_install: false,
      },
    }));

    const startAcme = await call(slackConnectRoute.POST, "/integrations/slack/connect", {
      method: "POST",
      token: olaToken,
    });
    expect(startAcme.status).toBe(200);
    const authorizeUrl = new URL(startAcme.body.data.url as string);
    const stateAcme = authorizeUrl.searchParams.get("state")!;
    const setCookieAcme = startAcme.headers.get("set-cookie") ?? "";
    const nonceAcme = new RegExp(`${SLACK_CONNECT_COOKIE_NAME}=([^;]+)`).exec(setCookieAcme)?.[1] ?? "";
    expect(nonceAcme.length).toBeGreaterThan(0);

    const restoreOla = await mockSessionFor(acme, ola);
    const callbackRes = await slackCallbackRoute.GET(
      new NextRequest(
        `${APP_URL}/api/integrations/slack/callback?code=kod-123&state=${encodeURIComponent(stateAcme)}`,
        {
          headers: { cookie: `${SLACK_CONNECT_COOKIE_NAME}=${nonceAcme}` },
        },
      ),
    );
    restoreOla();
    expect(callbackRes.status).toBe(303);
    expect(callbackRes.headers.get("location")).toBe(`${APP_URL}/settings/integrations?slack=connected`);

    // Druga firma próbuje podłączyć tę samą przestrzeń -> TAKEN
    const startBeta = await call(slackConnectRoute.POST, "/integrations/slack/connect", {
      method: "POST",
      token: marekToken,
    });
    const stateBeta = new URL(startBeta.body.data.url as string).searchParams.get("state")!;
    const nonceBeta =
      new RegExp(`${SLACK_CONNECT_COOKIE_NAME}=([^;]+)`).exec(startBeta.headers.get("set-cookie") ?? "")?.[1] ?? "";

    const restoreMarek = await mockSessionFor(beta, marek);
    const takenRes = await slackCallbackRoute.GET(
      new NextRequest(
        `${APP_URL}/api/integrations/slack/callback?code=kod-456&state=${encodeURIComponent(stateBeta)}`,
        {
          headers: { cookie: `${SLACK_CONNECT_COOKIE_NAME}=${nonceBeta}` },
        },
      ),
    );
    restoreMarek();
    expect(takenRes.status).toBe(303);
    expect(takenRes.headers.get("location")).toBe(`${APP_URL}/settings/integrations?slack=error&reason=TAKEN`);
  });

  it("zadanie kolejki wysyła powiadomienia, wstrzymuje kanał przy is_ext_shared oraz stosuje backoff i FAILED po 8 próbach", async () => {
    const ownerActor = { organizationId: acme.id, accountId: ola.accountId };
    const slackTeamId = `T${uuidv7().replace(/-/g, "").slice(-10).toUpperCase()}`;
    const saved = await saveConnectedSlackInstallation(ownerActor, {
      slackTeamId,
      teamName: "Acme Slack",
      botUserId: "U0BOT0001",
      scopes: "commands,chat:write,channels:read",
      botToken: "xoxb-test-outbox",
      refreshToken: null,
      botTokenExpiresAt: null,
    });
    const installationId = saved.status === "SAVED" ? saved.installationId : "";

    await withUser(getDb(), ownerActor, (tx) =>
      tx.teamSlackChannel.create({
        data: {
          organizationId: acme.id,
          teamId: unitMagId,
          installationId,
          channelId: "C0MAGAZYN",
          channelName: "magazyn-zadania",
          isPrivate: false,
          events: ["ISSUE_CREATED"],
          updatedByAccountId: ola.accountId,
        },
      }),
    );

    const issue = await prismaIssuesStore.createIssue(ownerActor, {
      teamId: unitMagId,
      title: "Przegląd regałów",
      description: "Opis zadania nie trafia do Slacka.",
      priority: 2,
      assigneeAccountId: anna.accountId,
      creatorAccountId: ola.accountId,
      labelIds: [],
      dueDate: null,
      estimate: null,
      parentId: null,
    });

    // 1. Wysyłka powiadomienia na aktywny kanał firmowy
    slackServer.on("conversations.info", () => ({
      body: {
        ok: true,
        channel: {
          id: "C0MAGAZYN",
          name: "magazyn-zadania",
          is_private: false,
          is_archived: false,
          is_ext_shared: false,
        },
      },
    }));

    // Kolejka zapisuje termin pierwszej próby zegarem aplikacji, więc zadanie liczy od bieżącej chwili.
    const now = new Date(Date.now() + 1_000);
    const run1 = await runSlackOutboxJobOnce({ organizationIds: [acme.id], now });
    expect(run1.sent).toBe(1);
    const postCall = slackServer.calls.find((c) => c.method === "chat.postMessage");
    expect(postCall).toBeDefined();
    expect(JSON.stringify(postCall?.params)).toContain("Przegląd regałów");
    expect(JSON.stringify(postCall?.params)).not.toContain("Opis zadania nie trafia do Slacka.");

    // 2. Kanał stał się współdzielony zewnętrznie -> pauza EXTERNALLY_SHARED i FAILED
    await withUser(getDb(), ownerActor, (tx) =>
      tx.slackOutboxMessage.create({
        data: {
          id: uuidv7(),
          organizationId: acme.id,
          installationId,
          kind: "CHANNEL_NOTIFICATION",
          issueId: issue.id,
          teamId: unitMagId,
          event: "ISSUE_CREATED",
          channelId: "C0MAGAZYN",
          nextAttemptAt: now,
        },
      }),
    );
    slackServer.on("conversations.info", () => ({
      body: {
        ok: true,
        channel: {
          id: "C0MAGAZYN",
          name: "magazyn-zadania",
          is_private: false,
          is_archived: false,
          is_ext_shared: true,
        },
      },
    }));

    const run2 = await runSlackOutboxJobOnce({ organizationIds: [acme.id], now });
    expect(run2.paused).toBe(1);
    expect(run2.failed).toBe(1);

    const pausedChannel = await withUser(getDb(), ownerActor, (tx) =>
      tx.teamSlackChannel.findUnique({ where: { teamId: unitMagId }, select: { pausedReason: true } }),
    );
    expect(pausedChannel?.pausedReason).toBe("EXTERNALLY_SHARED");

    // 3. Błąd przejściowy -> backoff, a na 8. próbie -> FAILED
    const retryRowId = uuidv7();
    const finalRowId = uuidv7();
    await withUser(getDb(), ownerActor, (tx) =>
      tx.slackOutboxMessage.createMany({
        data: [
          {
            id: retryRowId,
            organizationId: acme.id,
            installationId,
            kind: "THREAD_REPLY",
            issueId: issue.id,
            channelId: "C0MAGAZYN",
            messageTs: "1734264000.111111",
            attempts: 0,
            nextAttemptAt: now,
          },
          {
            id: finalRowId,
            organizationId: acme.id,
            installationId,
            kind: "THREAD_REPLY",
            issueId: issue.id,
            channelId: "C0MAGAZYN",
            messageTs: "1734264000.222222",
            attempts: SLACK_OUTBOX_MAX_ATTEMPTS - 1,
            nextAttemptAt: now,
          },
        ],
      }),
    );

    slackServer.on("chat.postMessage", () => ({
      body: { ok: false, error: "internal_error" },
    }));

    const run3 = await runSlackOutboxJobOnce({ organizationIds: [acme.id], now });
    expect(run3.rescheduled).toBe(1);
    expect(run3.failed).toBe(1);

    const rowsAfter = await withUser(getDb(), ownerActor, (tx) =>
      tx.slackOutboxMessage.findMany({
        where: { id: { in: [retryRowId, finalRowId] } },
        select: { id: true, state: true, attempts: true, lastError: true, nextAttemptAt: true },
      }),
    );
    const retried = rowsAfter.find((row) => row.id === retryRowId)!;
    const failed = rowsAfter.find((row) => row.id === finalRowId)!;
    expect(retried).toMatchObject({ state: "PENDING", attempts: 1, lastError: "internal_error" });
    expect(retried.nextAttemptAt.getTime()).toBe(now.getTime() + 30_000);
    expect(failed).toMatchObject({ state: "FAILED", attempts: SLACK_OUTBOX_MAX_ATTEMPTS, lastError: "internal_error" });
  });
});
