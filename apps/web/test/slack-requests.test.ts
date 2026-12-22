/**
 * Testy publicznych tras Slacka (`/api/integrations/slack/{events,commands,interactions}`, etap 4h-1b, ADR-0114)
 * na prawdziwym PostgreSQL z RLS i lokalną zaślepką Slack Web API (`node:http`, `SLACK_API_URL`):
 * podpis żądań (401), `url_verification`, deduplikacja `event_id`, `app_uninstalled`, `/kivotasks` dla osoby
 * bez połączonego konta, `view_submission` z `slackMessageUrl` i odpowiedzią w wątku oraz `link_shared` z kontrolą
 * uprawnień odczytu zadania.
 *
 * Wymaga uruchomionej bazy testowej (`pnpm db:up && pnpm db:migrate`).
 */
import { randomBytes } from "node:crypto";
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
import * as commandsRoute from "@/app/api/integrations/slack/commands/route";
import * as eventsRoute from "@/app/api/integrations/slack/events/route";
import * as interactionsRoute from "@/app/api/integrations/slack/interactions/route";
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
import {
  encodeSlackModalMetadata,
  SLACK_ISSUE_MODAL_CALLBACK_ID,
  SLACK_MODAL_ACTIONS,
  SLACK_MODAL_BLOCKS,
} from "@/server/slack-modal";
import { flushSlackBackgroundTasksForTests } from "@/server/slack-requests";
import { computeSlackSignature } from "@/server/slack-signature";
import { saveConnectedSlackInstallation } from "@/server/slack-store-prisma";
import { createFakeCoreWithUnitsFetch } from "./helpers/fake-core-units";
import { startFakeSlackApiServer, type FakeSlackApiServer } from "./helpers/slack-stub";

const API = "http://kivo.localhost:3500";
const APP_URL = "http://kivotasks.localhost:3500";
const FAKE_CORE_URL = "http://core.slack-requests.test";
const CLIENT_ID = "kivotasks-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const SLACK_SIGNING_SECRET = "sekret-podpisu-slack-tylko-do-testow";
const SLACK_STATE_SECRET = "sekret-stanu-slack-tylko-do-testow";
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
  "SLACK_API_URL",
] as const;
const originalEnv = Object.fromEntries(SAVED_ENV_KEYS.map((key) => [key, process.env[key]]));

let fakeCore: FakeCore;
let slackServer: FakeSlackApiServer;
let acme: FakeOrganizationBuilder;
let unitMagId: string;
let unitFinId: string;
let ola: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount;
let slackTeamId: string;
let installationId: string;
const recordedEventIds: string[] = [];

function signedRequest(
  path: string,
  body: string,
  contentType: "application/json" | "application/x-www-form-urlencoded",
  options: { readonly signature?: string; readonly timestamp?: string } = {},
): NextRequest {
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature = options.signature ?? computeSlackSignature(SLACK_SIGNING_SECRET, timestamp, body);
  return new NextRequest(`${API}${path}`, {
    method: "POST",
    headers: {
      "content-type": contentType,
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": signature,
    },
    body,
  });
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
  if (recordedEventIds.length > 0) {
    await getDb().slackEventDelivery.deleteMany({ where: { eventId: { in: recordedEventIds } } });
    recordedEventIds.length = 0;
  }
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
  unitFinId = acme.addUnit({ name: "Finanse", type: "TEAM" }).id;

  const memberRoleId = acme.addRole({
    name: "Członek KivoTasks",
    product: "kivotasks",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.write"]],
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
  acme.assignRole({ accountId: anna.accountId, roleId: memberRoleId, scope: { type: "UNIT", unitId: unitMagId } });

  const coreFetch = createFakeCoreWithUnitsFetch(fakeCore);
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(slackServer.baseUrl)) {
      return originalFetch(input, init);
    }
    return coreFetch(input, init);
  });

  const ownerActor = { organizationId: acme.id, accountId: ola.accountId };
  await prismaIssuesStore.createTeamWithDefaultStates(ownerActor, { id: unitMagId, key: "MAG", name: "Magazyn" });
  await prismaIssuesStore.createTeamWithDefaultStates(ownerActor, { id: unitFinId, key: "FIN", name: "Finanse" });

  slackTeamId = `T${uuidv7().replace(/-/g, "").slice(-10).toUpperCase()}`;
  const saved = await saveConnectedSlackInstallation(ownerActor, {
    slackTeamId,
    teamName: "Acme Slack",
    botUserId: "U0BOT0001",
    scopes: "commands,chat:write,chat:write.public,channels:read,groups:read,links:read,links:write",
    botToken: "xoxb-test-token-tylko-do-testow",
    refreshToken: null,
    botTokenExpiresAt: null,
  });
  expect(saved.status).toBe("SAVED");
  installationId = saved.status === "SAVED" ? saved.installationId : "";
});

afterEach(async () => {
  await flushSlackBackgroundTasksForTests();
  await cleanupOrg(acme.id, ola.accountId);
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

describe("Publiczne trasy Slacka (events, commands, interactions)", () => {
  it("odrzuca niepoprawny podpis kodem 401 i odpowiada na url_verification", async () => {
    const badReq = signedRequest(
      "/api/integrations/slack/events",
      JSON.stringify({ type: "url_verification", challenge: "test-123" }),
      "application/json",
      { signature: "v0=" + "0".repeat(64) },
    );
    const badRes = await eventsRoute.POST(badReq);
    expect(badRes.status).toBe(401);

    const verifyBody = JSON.stringify({ type: "url_verification", challenge: "wyzwanie-abc" });
    const verifyRes = await eventsRoute.POST(
      signedRequest("/api/integrations/slack/events", verifyBody, "application/json"),
    );
    expect(verifyRes.status).toBe(200);
    expect(await verifyRes.json()).toEqual({ challenge: "wyzwanie-abc" });
  });

  it("przetwarza duplikat event_id tylko raz i usuwa instalację po app_uninstalled z zachowaniem slackMessageUrl", async () => {
    const ownerActor = { organizationId: acme.id, accountId: ola.accountId };
    const issue = await prismaIssuesStore.createIssue(ownerActor, {
      teamId: unitMagId,
      title: "Zadanie ze Slacka",
      description: null,
      priority: 2,
      assigneeAccountId: null,
      creatorAccountId: ola.accountId,
      labelIds: [],
      dueDate: null,
      estimate: null,
      parentId: null,
      slackMessageUrl: "https://acme.slack.com/archives/C0MAGAZYN/p1734264000123456",
    });

    const eventId = `Ev${uuidv7().replace(/-/g, "").slice(0, 16)}`;
    recordedEventIds.push(eventId);
    const payload = JSON.stringify({
      type: "event_callback",
      event_id: eventId,
      team_id: slackTeamId,
      event: { type: "app_uninstalled" },
    });

    const first = await eventsRoute.POST(signedRequest("/api/integrations/slack/events", payload, "application/json"));
    expect(first.status).toBe(200);
    await flushSlackBackgroundTasksForTests();

    const remainingAfterFirst = await withUser(getDb(), ownerActor, (tx) => tx.slackInstallation.count());
    expect(remainingAfterFirst).toBe(0);

    // Ponowna instalacja nie może zostać usunięta przez powtórzony event_id (deduplikacja).
    await saveConnectedSlackInstallation(ownerActor, {
      slackTeamId,
      teamName: "Acme Slack Ponownie",
      botUserId: "U0BOT0002",
      scopes: "commands,chat:write",
      botToken: "xoxb-test-token-2",
      refreshToken: null,
      botTokenExpiresAt: null,
    });

    const duplicate = await eventsRoute.POST(
      signedRequest("/api/integrations/slack/events", payload, "application/json"),
    );
    expect(duplicate.status).toBe(200);
    await flushSlackBackgroundTasksForTests();

    const remainingAfterDup = await withUser(getDb(), ownerActor, (tx) => tx.slackInstallation.count());
    expect(remainingAfterDup).toBe(1);

    const preservedIssue = await withUser(getDb(), ownerActor, (tx) =>
      tx.issue.findUnique({ where: { id: issue.id }, select: { slackMessageUrl: true } }),
    );
    expect(preservedIssue?.slackMessageUrl).toBe("https://acme.slack.com/archives/C0MAGAZYN/p1734264000123456");
  });

  it("polecenie /kivotasks od niepołączonej osoby zwraca wiadomość z przyciskiem „Połącz konto”", async () => {
    const form = new URLSearchParams({
      team_id: slackTeamId,
      user_id: "U0NOWA0001",
      user_name: "anna",
      channel_id: "C0MAGAZYN",
      trigger_id: "trigger-1",
      command: "/kivotasks",
      text: "Sprawdzić skaner",
    }).toString();

    const res = await commandsRoute.POST(
      signedRequest("/api/integrations/slack/commands", form, "application/x-www-form-urlencoded"),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { response_type: string; text: string; blocks: unknown[] };
    expect(json.response_type).toBe("ephemeral");
    expect(json.text).toContain("Link jest ważny 10 minut.");
    expect(JSON.stringify(json.blocks)).toContain("Połącz konto");
    expect(JSON.stringify(json.blocks)).toContain(`${APP_URL}/settings/slack?link=`);
  });

  it("view_submission połączonej osoby tworzy zadanie z autorem, slackMessageUrl, potwierdzeniem i THREAD_REPLY", async () => {
    const annaActor = { organizationId: acme.id, accountId: anna.accountId };
    await withUser(getDb(), annaActor, (tx) =>
      tx.slackUserLink.create({
        data: {
          organizationId: acme.id,
          installationId,
          slackUserId: "U0ANNA0001",
          slackUserName: "anna",
          accountId: anna.accountId,
        },
      }),
    );

    const permalink = "https://acme.slack.com/archives/C0MAGAZYN/p1734264000123456";
    const interactionPayload = {
      type: "view_submission",
      team: { id: slackTeamId, domain: "acme" },
      user: { id: "U0ANNA0001", username: "anna" },
      view: {
        callback_id: SLACK_ISSUE_MODAL_CALLBACK_ID,
        private_metadata: encodeSlackModalMetadata({
          channelId: "C0MAGAZYN",
          messageTs: "1734264000.123456",
          threadTs: "1734264000.123456",
          permalink,
          fromShortcut: true,
        }),
        state: {
          values: {
            [SLACK_MODAL_BLOCKS.team]: {
              [SLACK_MODAL_ACTIONS.team]: { selected_option: { value: unitMagId } },
            },
            [SLACK_MODAL_BLOCKS.title]: {
              [SLACK_MODAL_ACTIONS.title]: { value: "Naprawa czytnika przy rampie" },
            },
            [SLACK_MODAL_BLOCKS.description]: {
              [SLACK_MODAL_ACTIONS.description]: { value: "Czytnik nie skanuje kodów kreskowych." },
            },
            [SLACK_MODAL_BLOCKS.priority]: {
              [SLACK_MODAL_ACTIONS.priority]: { selected_option: { value: "2" } },
            },
            [SLACK_MODAL_BLOCKS.replyInThread]: {
              [SLACK_MODAL_ACTIONS.replyInThread]: { selected_options: [{ value: "reply" }] },
            },
          },
        },
      },
    };

    const form = new URLSearchParams({ payload: JSON.stringify(interactionPayload) }).toString();
    const res = await interactionsRoute.POST(
      signedRequest("/api/integrations/slack/interactions", form, "application/x-www-form-urlencoded"),
    );
    expect(res.status).toBe(200);
    await flushSlackBackgroundTasksForTests();

    const issues = await withUser(getDb(), annaActor, (tx) =>
      tx.issue.findMany({
        select: { id: true, title: true, creatorAccountId: true, slackMessageUrl: true, priority: true },
      }),
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      title: "Naprawa czytnika przy rampie",
      creatorAccountId: anna.accountId,
      slackMessageUrl: permalink,
      priority: 2,
    });

    const ephemeralCall = slackServer.calls.find((call) => call.method === "chat.postEphemeral");
    expect(ephemeralCall).toBeDefined();
    expect(ephemeralCall?.params.channel).toBe("C0MAGAZYN");
    expect(ephemeralCall?.params.user).toBe("U0ANNA0001");
    expect(String(ephemeralCall?.params.text)).toContain("Utworzono zadanie MAG-1");

    const outboxRows = await withUser(getDb(), annaActor, (tx) =>
      tx.slackOutboxMessage.findMany({
        select: { kind: true, issueId: true, channelId: true, messageTs: true },
      }),
    );
    expect(outboxRows).toEqual([
      {
        kind: "THREAD_REPLY",
        issueId: issues[0]!.id,
        channelId: "C0MAGAZYN",
        messageTs: "1734264000.123456",
      },
    ]);
  });

  it("link_shared dodaje podgląd do kolejki wyłącznie dla zadania, które osoba może odczytać", async () => {
    const ownerActor = { organizationId: acme.id, accountId: ola.accountId };
    const magIssue = await prismaIssuesStore.createIssue(ownerActor, {
      teamId: unitMagId,
      title: "Zadanie magazynu",
      description: null,
      priority: 3,
      assigneeAccountId: null,
      creatorAccountId: ola.accountId,
      labelIds: [],
      dueDate: null,
      estimate: null,
      parentId: null,
    });
    const finIssue = await prismaIssuesStore.createIssue(ownerActor, {
      teamId: unitFinId,
      title: "Poufne zadanie finansów",
      description: null,
      priority: 1,
      assigneeAccountId: null,
      creatorAccountId: ola.accountId,
      labelIds: [],
      dueDate: null,
      estimate: null,
      parentId: null,
    });

    await withUser(getDb(), ownerActor, (tx) =>
      tx.slackUserLink.create({
        data: {
          organizationId: acme.id,
          installationId,
          slackUserId: "U0ANNA0002",
          slackUserName: "anna",
          accountId: anna.accountId,
        },
      }),
    );

    slackServer.on("conversations.info", () => ({
      body: {
        ok: true,
        channel: { id: "C0MAGAZYN", name: "magazyn", is_private: false, is_archived: false, is_ext_shared: false },
      },
    }));

    const eventId = `Ev${uuidv7().replace(/-/g, "").slice(0, 16)}`;
    recordedEventIds.push(eventId);
    const body = JSON.stringify({
      type: "event_callback",
      event_id: eventId,
      team_id: slackTeamId,
      event: {
        type: "link_shared",
        channel: "C0MAGAZYN",
        user: "U0ANNA0002",
        message_ts: "1734264000.654321",
        unfurl_id: "unfurl-1",
        source: "conversations_history",
        links: [
          { domain: "kivotasks.localhost", url: `${APP_URL}/issue/${magIssue.identifier}` },
          { domain: "kivotasks.localhost", url: `${APP_URL}/issue/${finIssue.identifier}` },
          { domain: "example.test", url: "https://example.test/issue/MAG-1" },
        ],
      },
    });

    const res = await eventsRoute.POST(signedRequest("/api/integrations/slack/events", body, "application/json"));
    expect(res.status).toBe(200);
    await flushSlackBackgroundTasksForTests();

    const unfurls = await withUser(getDb(), ownerActor, (tx) =>
      tx.slackOutboxMessage.findMany({
        select: { kind: true, issueId: true, url: true, unfurlId: true, unfurlSource: true, messageTs: true },
      }),
    );
    expect(unfurls).toEqual([
      {
        kind: "LINK_UNFURL",
        issueId: magIssue.id,
        url: `${APP_URL}/issue/${magIssue.identifier}`,
        unfurlId: "unfurl-1",
        unfurlSource: "conversations_history",
        messageTs: "1734264000.654321",
      },
    ]);
  });
});
