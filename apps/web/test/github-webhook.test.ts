/**
 * Testy integracji z GitHubem etapu 4g-1 (KivoTasks#116, ADR-0112) na prawdziwym PostgreSQL z RLS:
 * podpisany webhook (zapis pull requesta, wykrywanie identyfikatorów, automatyczne przesuwanie statusów,
 * deduplikacja po `X-GitHub-Delivery`), ustawienia automatyzacji zespołu i ręczne powiązania pull requestów.
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`).
 */
import { createHmac } from "node:crypto";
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
import * as webhookRoute from "@/app/api/integrations/github/webhook/route";
import * as githubIntegrationRoute from "@/app/api/v1/integrations/github/route";
import * as issueByIdRoute from "@/app/api/v1/issues/[issueId]/route";
import * as issuePullRequestsRoute from "@/app/api/v1/issues/[issueId]/pull-requests/route";
import * as issuePullRequestByIdRoute from "@/app/api/v1/issues/[issueId]/pull-requests/[pullRequestId]/route";
import * as issuesRoute from "@/app/api/v1/issues/route";
import * as teamGithubAutomationRoute from "@/app/api/v1/teams/[teamId]/github-automation/route";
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
import { listGithubInstallations, saveConnectedGithubInstallation } from "@/server/github-store-prisma";
import { invalidatePermissionCache } from "@/server/permissions";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";

const API = "http://kivo.localhost:3500";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.github.test";
const CLIENT_ID = "kivotasks-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const WEBHOOK_SECRET = "sekret-webhooka-tylko-do-testow";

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

function sendSignedWebhook(event: string, deliveryId: string, payload: unknown) {
  const raw = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex")}`;
  const request = new NextRequest(`${API}/api/integrations/github/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": signature,
    },
    body: raw,
  });
  return webhookRoute.POST(request).then(async (response) => ({
    status: response.status,
    body: (await response.json()) as { data?: { result?: string }; error?: { code: string; message: string } },
  }));
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let unitMagId: string;
let ola: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount;
let olaToken: string;
let annaToken: string;
let installationNumber: number;
const recordedDeliveryIds: string[] = [];

async function setupSession(employee: CreatedEmployeeWithAccount) {
  const coreToken = await acme.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: acme.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-github-test",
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
    await tx.githubInstallation.deleteMany({});
    await tx.teamGithubAutomation.deleteMany({});
    await tx.$executeRaw`DELETE FROM "public"."issue_events"`;
    await tx.$executeRaw`DELETE FROM "public"."issue_subscribers"`;
    await tx.issue.deleteMany({});
    await tx.workflowState.deleteMany({});
    await tx.team.deleteMany({});
  });
  await getDb().teamOrganization.deleteMany({ where: { organizationId } });
  if (recordedDeliveryIds.length > 0) {
    await getDb().githubWebhookDelivery.deleteMany({ where: { deliveryId: { in: recordedDeliveryIds } } });
    recordedDeliveryIds.length = 0;
  }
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
  process.env.GITHUB_WEBHOOK_SECRET = WEBHOOK_SECRET;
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

  vi.spyOn(globalThis, "fetch").mockImplementation(createFakeCoreWithUnitsFetch(fakeCore));

  const restore = await setupSession(ola);
  await call(teamsRoute.POST, "/teams", { method: "POST", body: { unitId: unitMagId, key: "MAG" } });
  restore();

  olaToken = await acme.signUserToken(ola.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });

  installationNumber = Math.floor(1_000_000 + Math.random() * 8_000_000);
  await withUser(getDb(), { organizationId: acme.id, accountId: ola.accountId }, async (tx) => {
    await tx.githubInstallation.create({
      data: {
        id: uuidv7(),
        organizationId: acme.id,
        githubInstallationId: BigInt(installationNumber),
        accountLogin: "acme",
        accountType: "ORGANIZATION",
        repositorySelection: "SELECTED",
        connectedByAccountId: ola.accountId,
      },
    });
    await tx.githubInstallationRoute.create({
      data: {
        githubInstallationId: BigInt(installationNumber),
        organizationId: acme.id,
      },
    });
  });
});

afterEach(async () => {
  await cleanupOrg(acme.id, ola.accountId);
  vi.restoreAllMocks();
});

afterAll(() => {
  delete process.env.GITHUB_WEBHOOK_SECRET;
});

describe("Integracja z GitHubem API i webhook (etap 4g-1, KivoTasks#116)", () => {
  it("zapisuje pull request z podpisanego webhooka, łączy z zadaniem, przesuwa status i ignoruje duplikat dostarczenia", async () => {
    const createdIssue = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitMagId, title: "Wymiana skanera" },
    });
    expect(createdIssue.status).toBe(201);
    const issueId = createdIssue.body.data.id as string;

    const delivery1 = `del-open-${uuidv7()}`;
    recordedDeliveryIds.push(delivery1);
    const prPayload = {
      action: "opened",
      installation: { id: installationNumber },
      repository: { id: installationNumber + 10, full_name: "acme/skaner" },
      pull_request: {
        id: installationNumber + 100,
        number: 7,
        title: "Obsługa nowego skanera",
        html_url: "https://github.com/acme/skaner/pull/7",
        state: "open",
        draft: false,
        merged: false,
        head: { ref: "feat/scanner" },
        user: { login: "anna" },
        body: "Fixes MAG-1",
        updated_at: "2026-12-13T12:00:00Z",
        merged_at: null,
        closed_at: null,
      },
    };

    const first = await sendSignedWebhook("pull_request", delivery1, prPayload);
    expect(first.status).toBe(200);
    expect(first.body.data?.result).toBe("PROCESSED");

    const detail = await call(issueByIdRoute.GET, `/issues/${issueId}`, { token: annaToken }, { issueId });
    expect(detail.status).toBe(200);
    expect(detail.body.data.state.name).toBe("Do przeglądu");
    expect(detail.body.data.pullRequests).toHaveLength(1);
    expect(detail.body.data.pullRequests[0]).toMatchObject({
      repository: "acme/skaner",
      number: 7,
      kind: "CLOSES",
      source: "DESCRIPTION",
      state: "OPEN",
    });

    // Duplikat X-GitHub-Delivery zwraca 200 i nie powiela wpisów historii
    const duplicate = await sendSignedWebhook("pull_request", delivery1, prPayload);
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.data?.result).toBe("IGNORED");

    const events = await withUser(getDb(), { organizationId: acme.id, accountId: anna.accountId }, (tx) =>
      tx.issueEvent.findMany({ where: { issueId }, orderBy: { createdAt: "asc" } }),
    );
    expect(events.filter((event) => event.type === "PULL_REQUEST_LINKED")).toHaveLength(1);
    expect(events.filter((event) => event.type === "STATE_CHANGED")).toHaveLength(1);

    // Scalenie przesuwa zadanie do COMPLETED
    const delivery2 = `del-merge-${uuidv7()}`;
    recordedDeliveryIds.push(delivery2);
    const merged = await sendSignedWebhook("pull_request", delivery2, {
      ...prPayload,
      action: "closed",
      pull_request: {
        ...prPayload.pull_request,
        state: "closed",
        merged: true,
        updated_at: "2026-12-13T13:00:00Z",
        merged_at: "2026-12-13T13:00:00Z",
        closed_at: "2026-12-13T13:00:00Z",
      },
    });
    expect(merged.status).toBe(200);
    expect(merged.body.data?.result).toBe("PROCESSED");

    const afterMerge = await call(issueByIdRoute.GET, `/issues/${issueId}`, { token: annaToken }, { issueId });
    expect(afterMerge.body.data.state.category).toBe("COMPLETED");
    expect(afterMerge.body.data.completedAt).not.toBeNull();

    const integration = await call(githubIntegrationRoute.GET, "/integrations/github", { token: olaToken });
    expect(integration.status).toBe(200);
    // Ustawiono wyłącznie GITHUB_WEBHOOK_SECRET bez pełnych ustawień aplikacji GitHub (etap 4g-2)
    expect(integration.body.data.configured).toBe(false);
    expect(integration.body.data.installations[0].repositories).toHaveLength(1);
  });

  it("obsługuje ustawienia automatyzacji zespołu oraz ręczne dodanie i usunięcie pull requesta", async () => {
    const automation = await call(
      teamGithubAutomationRoute.GET,
      `/teams/${unitMagId}/github-automation`,
      { token: annaToken },
      { teamId: unitMagId },
    );
    expect(automation.status).toBe(200);
    expect(automation.body.data.rules.map((r: { event: string }) => r.event)).toEqual(["DRAFT", "READY", "MERGED"]);

    const updatedAutomation = await call(
      teamGithubAutomationRoute.PUT,
      `/teams/${unitMagId}/github-automation`,
      {
        method: "PUT",
        token: olaToken,
        body: { rules: [{ event: "DRAFT", mode: "NONE" }] },
      },
      { teamId: unitMagId },
    );
    expect(updatedAutomation.status).toBe(200);
    expect(updatedAutomation.body.data.rules[0]).toMatchObject({
      event: "DRAFT",
      mode: "NONE",
      effectiveStateId: null,
    });

    const createdIssue = await call(issuesRoute.POST, "/issues", {
      method: "POST",
      token: annaToken,
      body: { teamId: unitMagId, title: "Zadanie do ręcznego powiązania" },
    });
    const issueId = createdIssue.body.data.id as string;

    const delivery = `del-pr-only-${uuidv7()}`;
    recordedDeliveryIds.push(delivery);
    await sendSignedWebhook("pull_request", delivery, {
      action: "opened",
      installation: { id: installationNumber },
      repository: { id: installationNumber + 20, full_name: "acme/skaner" },
      pull_request: {
        id: installationNumber + 200,
        number: 15,
        title: "Bez identyfikatora",
        html_url: "https://github.com/acme/skaner/pull/15",
        state: "open",
        draft: false,
        merged: false,
        head: { ref: "chore/no-id" },
        user: { login: "anna" },
        body: null,
        updated_at: "2026-12-13T14:00:00Z",
        merged_at: null,
        closed_at: null,
      },
    });

    const linked = await call(
      issuePullRequestsRoute.POST,
      `/issues/${issueId}/pull-requests`,
      {
        method: "POST",
        token: annaToken,
        body: { url: "https://github.com/ACME/SKANER/pull/15/files" },
      },
      { issueId },
    );
    expect(linked.status).toBe(201);
    expect(linked.body.data).toMatchObject({ repository: "acme/skaner", number: 15, source: "MANUAL" });
    const pullRequestId = linked.body.data.id as string;

    const linkedAgain = await call(
      issuePullRequestsRoute.POST,
      `/issues/${issueId}/pull-requests`,
      {
        method: "POST",
        token: annaToken,
        body: { url: "https://github.com/acme/skaner/pull/15" },
      },
      { issueId },
    );
    expect(linkedAgain.status).toBe(200);

    const unlinked = await call(
      issuePullRequestByIdRoute.DELETE,
      `/issues/${issueId}/pull-requests/${pullRequestId}`,
      { method: "DELETE", token: annaToken },
      { issueId, pullRequestId },
    );
    expect(unlinked.status).toBe(204);
  });

  it("saveConnectedGithubInstallation zapisuje instalację, zastępuje repozytoria i blokuje przejęcie przez inną firmę (TAKEN)", async () => {
    const connectedInstallationId = BigInt(installationNumber + 500_000);
    const beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
    beta.grantEntitlement("kivotasks");
    const betaOwner = beta.addEmployee({ firstName: "Jan", lastName: "Nowak", isOwner: true });

    try {
      const firstSave = await saveConnectedGithubInstallation(
        { organizationId: acme.id, accountId: ola.accountId },
        {
          githubInstallationId: connectedInstallationId,
          accountLogin: "acme-org",
          accountType: "ORGANIZATION",
          repositorySelection: "SELECTED",
          suspendedAt: null,
          repositories: [
            { id: installationNumber + 501, full_name: "acme-org/skaner" },
            { id: installationNumber + 502, full_name: "acme-org/stare" },
          ],
        },
      );
      expect(firstSave.status).toBe("SAVED");

      const routeRow = await getDb().githubInstallationRoute.findUnique({
        where: { githubInstallationId: connectedInstallationId },
      });
      expect(routeRow?.organizationId).toBe(acme.id);

      const afterFirst = await listGithubInstallations({ organizationId: acme.id, accountId: ola.accountId });
      const created = afterFirst.find((item) => item.githubInstallationId === Number(connectedInstallationId));
      expect(created).toBeDefined();
      expect(created?.connectedByAccountId).toBe(ola.accountId);
      expect(created?.repositories.map((repo) => repo.fullName)).toEqual(["acme-org/skaner", "acme-org/stare"]);

      // Drugi zapis zastępuje listę repozytoriów, odświeża nazwę i zachowuje pierwotną osobę łączącą
      const secondSave = await saveConnectedGithubInstallation(
        { organizationId: acme.id, accountId: anna.accountId },
        {
          githubInstallationId: connectedInstallationId,
          accountLogin: "acme-org",
          accountType: "ORGANIZATION",
          repositorySelection: "SELECTED",
          suspendedAt: null,
          repositories: [
            { id: installationNumber + 501, full_name: "acme-org/skaner-v2" },
            { id: installationNumber + 503, full_name: "acme-org/nowe" },
          ],
        },
      );
      expect(secondSave.status).toBe("SAVED");

      const afterSecond = await listGithubInstallations({ organizationId: acme.id, accountId: ola.accountId });
      const updated = afterSecond.find((item) => item.githubInstallationId === Number(connectedInstallationId));
      expect(updated?.connectedByAccountId).toBe(ola.accountId);
      expect(updated?.repositories.map((repo) => repo.fullName)).toEqual(["acme-org/nowe", "acme-org/skaner-v2"]);

      // Próba zapisania tej samej instalacji w firmie B zwraca TAKEN bez zapisów
      const takenSave = await saveConnectedGithubInstallation(
        { organizationId: beta.id, accountId: betaOwner.accountId },
        {
          githubInstallationId: connectedInstallationId,
          accountLogin: "acme-org",
          accountType: "ORGANIZATION",
          repositorySelection: "ALL",
          suspendedAt: null,
          repositories: [{ id: installationNumber + 504, full_name: "acme-org/przejete" }],
        },
      );
      expect(takenSave).toEqual({ status: "TAKEN" });

      const routeAfterTaken = await getDb().githubInstallationRoute.findUnique({
        where: { githubInstallationId: connectedInstallationId },
      });
      expect(routeAfterTaken?.organizationId).toBe(acme.id);

      const betaInstallations = await listGithubInstallations({
        organizationId: beta.id,
        accountId: betaOwner.accountId,
      });
      expect(betaInstallations).toHaveLength(0);

      const acmeAfterTaken = await listGithubInstallations({ organizationId: acme.id, accountId: ola.accountId });
      const unchanged = acmeAfterTaken.find((item) => item.githubInstallationId === Number(connectedInstallationId));
      expect(unchanged?.repositories.map((repo) => repo.fullName)).toEqual(["acme-org/nowe", "acme-org/skaner-v2"]);
    } finally {
      await cleanupOrg(beta.id, betaOwner.accountId);
    }
  });
});
