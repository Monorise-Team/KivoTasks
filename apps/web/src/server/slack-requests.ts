import "server-only";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import type { PermissionSnapshot } from "@monorise-team/permissions";
import { after, NextResponse, type NextRequest } from "next/server";
import { ApiFailure } from "./api";
import { config } from "./config";
import { listTeamMembersWithAccount } from "./core-directory";
import { isUuid } from "./issue-helpers";
import { createIssueWithSnapshot } from "./issues-service";
import { getIssuesStore } from "./issues-store";
import { canWriteTeamIssues, getFreshPermissionSnapshot, readableIssueScope, teamFilterFromScope } from "./permissions";
import {
  extractSlackErrorCode,
  fetchSlackChannelInfo,
  getSlackWebClientForInstallation,
  SLACK_FATAL_AUTH_ERRORS,
} from "./slack-api";
import { createSlackLinkToken, normalizeSlackUserName } from "./slack-link-token";
import {
  buildCreatedIssueEphemeralMessage,
  buildSlackAccountLinkUrl,
  buildSlackIssueModalView,
  buildSlackLinkAccountBlocks,
  buildSlackMessagePermalink,
  decodeSlackModalMetadata,
  extractInitialIssueDescription,
  extractInitialIssueTitle,
  extractSlackModalValues,
  parseKivotasksIssueUrl,
  sanitizeSlackMessageUrl,
  SLACK_ISSUE_MODAL_CALLBACK_ID,
  SLACK_LINK_ACCOUNT_TEXT,
  SLACK_MESSAGE_SHORTCUT_CALLBACK_ID,
  SLACK_MODAL_ACTIONS,
  SLACK_MODAL_BLOCKS,
  SLACK_MODAL_MAX_OPTIONS,
  SLACK_MODAL_TITLE_MAX_LENGTH,
  SLACK_NO_WRITE_TEAMS_TEXT,
  SLACK_UNKNOWN_WORKSPACE_TEXT,
  type SlackIssueModalMetadata,
  type SlackModalAssigneeOption,
  type SlackModalTeamOption,
} from "./slack-modal";
import { SLACK_REQUEST_MAX_BYTES, verifySlackSignature } from "./slack-signature";
import {
  claimSlackEventDelivery,
  deleteSlackInstallationByIdSystem,
  deleteSlackInstallationByTeamIdSystem,
  enqueueSlackLinkUnfurls,
  enqueueSlackThreadReply,
  findOrganizationIdBySlackTeamId,
  findSlackInstallationByTeamId,
  findSlackUserLinkBySlackUserId,
  updateSlackEventDeliveryResult,
  type PendingSlackLinkUnfurl,
  type SlackUnfurlSource,
} from "./slack-store-prisma";
import { scopeOf } from "@monorise-team/permissions";

/**
 * Publiczne trasy odbierające żądania od Slacka (bez sesji, poza `/api/v1`, ADR-0114):
 * - `POST /api/integrations/slack/events` (Events API: `url_verification`, `app_uninstalled`, `tokens_revoked`, `link_shared`),
 * - `POST /api/integrations/slack/commands` (`/kivotasks`),
 * - `POST /api/integrations/slack/interactions` (skrót na wiadomości, wybór zespołu w oknie, wysłanie okna).
 */

const SLACK_ID_PATTERN = /^[A-Z0-9]{2,32}$/;
const SLACK_TS_PATTERN = /^[0-9]{1,20}\.[0-9]{1,10}$/;
const MAX_UNFURL_LINKS_PER_EVENT = 20;

class PayloadTooLargeSignal extends Error {
  constructor() {
    super("Payload too large");
  }
}

class UnreadableBodySignal extends Error {
  constructor() {
    super("Unreadable body");
  }
}

const pendingBackgroundTasks = new Set<Promise<void>>();

/** Czeka na zakończenie zadań `after()` uruchomionych poza kontekstem Next.js (do testów). */
export async function flushSlackBackgroundTasksForTests(): Promise<void> {
  while (pendingBackgroundTasks.size > 0) {
    await Promise.allSettled([...pendingBackgroundTasks]);
  }
}

function scheduleAfterResponse(task: () => Promise<void>): void {
  const run = async () => {
    try {
      await task();
    } catch (error) {
      console.error(
        "[kivotasks.slack] Nieoczekiwany błąd zadania w tle po odpowiedzi:",
        error instanceof Error ? error.name : "UnknownError",
      );
    }
  };
  try {
    after(run);
  } catch {
    const promise = run().finally(() => {
      pendingBackgroundTasks.delete(promise);
    });
    pendingBackgroundTasks.add(promise);
  }
}

function slackJson(status: number, body: unknown): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function emptyOk(): NextResponse {
  return new NextResponse(null, { status: 200, headers: { "Cache-Control": "no-store" } });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readBoundedSlackBody(request: NextRequest, maxBytes: number): Promise<Uint8Array> {
  const body = request.body;
  if (!body) {
    return new Uint8Array(0);
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new PayloadTooLargeSignal();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof PayloadTooLargeSignal) throw error;
    throw new UnreadableBodySignal();
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function verifyIncomingSlackRequest(
  request: NextRequest,
): Promise<
  { readonly ok: true; readonly rawBody: Uint8Array } | { readonly ok: false; readonly response: NextResponse }
> {
  if (!config.slackConfigured) {
    return { ok: false, response: slackJson(503, { error: "Integracja ze Slackiem nie jest skonfigurowana" }) };
  }

  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const parsedLength = Number(rawContentLength.trim());
    if (Number.isFinite(parsedLength) && parsedLength > SLACK_REQUEST_MAX_BYTES) {
      return { ok: false, response: slackJson(413, { error: "Treść żądania przekracza dozwolony rozmiar" }) };
    }
  }

  let rawBody: Uint8Array;
  try {
    rawBody = await readBoundedSlackBody(request, SLACK_REQUEST_MAX_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeSignal) {
      return { ok: false, response: slackJson(413, { error: "Treść żądania przekracza dozwolony rozmiar" }) };
    }
    return { ok: false, response: slackJson(400, { error: "Niepoprawne żądanie" }) };
  }

  const valid = verifySlackSignature({
    secret: config.slackSigningSecret,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
    rawBody,
  });
  if (!valid) {
    return { ok: false, response: slackJson(401, { error: "Niepoprawny podpis" }) };
  }

  return { ok: true, rawBody };
}

async function listWritableTeamsForAccount(
  organizationId: string,
  accountId: string,
  snapshot: PermissionSnapshot,
): Promise<SlackModalTeamOption[]> {
  if (!snapshot.products.includes(KIVOTASKS_PERMISSIONS.product)) {
    return [];
  }
  const writeScope = teamFilterFromScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.write"]));
  if (writeScope !== "ALL" && writeScope.length === 0) {
    return [];
  }
  const teams = await getIssuesStore().listTeams({ organizationId, accountId }, writeScope);
  return teams.slice(0, SLACK_MODAL_MAX_OPTIONS).map((team) => ({ id: team.id, key: team.key, name: team.name }));
}

async function loadTeamAssigneeOptions(organizationId: string, teamId: string): Promise<SlackModalAssigneeOption[]> {
  try {
    const members = await listTeamMembersWithAccount(organizationId, teamId);
    return members.slice(0, SLACK_MODAL_MAX_OPTIONS).map((member) => ({
      accountId: member.accountId,
      name: `${member.firstName} ${member.lastName}`.trim() || member.accountId,
    }));
  } catch {
    return [];
  }
}

async function maybeHandleFatalSlackAuthError(
  organizationId: string,
  installationId: string,
  error: unknown,
): Promise<string> {
  const code = extractSlackErrorCode(error);
  console.warn(`[kivotasks.slack] Błąd wywołania Slack API (${code})`);
  if (SLACK_FATAL_AUTH_ERRORS.has(code)) {
    await deleteSlackInstallationByIdSystem(organizationId, installationId).catch(() => undefined);
  }
  return code;
}

// ── 1. Events API (`POST /api/integrations/slack/events`) ─────────────────────

async function processSlackEventCallback(params: {
  readonly eventId: string;
  readonly eventType: string;
  readonly slackTeamId: string;
  readonly organizationId: string;
  readonly event: Record<string, unknown>;
  readonly now: Date;
}): Promise<void> {
  const { eventId, eventType, slackTeamId, organizationId, event, now } = params;

  try {
    if (eventType === "app_uninstalled") {
      const deleted = await deleteSlackInstallationByTeamIdSystem(organizationId, slackTeamId);
      await updateSlackEventDeliveryResult(eventId, {
        organizationId,
        result: deleted ? "PROCESSED" : "IGNORED",
      });
      return;
    }

    if (eventType === "tokens_revoked") {
      const tokens = isPlainRecord(event.tokens) ? event.tokens : null;
      const botTokens = Array.isArray(tokens?.bot)
        ? tokens.bot.filter((item) => typeof item === "string" && item.trim().length > 0)
        : [];
      if (botTokens.length === 0) {
        await updateSlackEventDeliveryResult(eventId, { organizationId, result: "IGNORED" });
        return;
      }
      const deleted = await deleteSlackInstallationByTeamIdSystem(organizationId, slackTeamId);
      await updateSlackEventDeliveryResult(eventId, {
        organizationId,
        result: deleted ? "PROCESSED" : "IGNORED",
      });
      return;
    }

    if (eventType === "link_shared") {
      const result = await processLinkSharedEvent({ organizationId, slackTeamId, event, now });
      await updateSlackEventDeliveryResult(eventId, { organizationId, result });
      return;
    }

    await updateSlackEventDeliveryResult(eventId, { organizationId, result: "IGNORED" });
  } catch (error) {
    console.error(
      `[kivotasks.slack.events] Błąd przetwarzania zdarzenia ${eventType} (${extractSlackErrorCode(error)})`,
    );
    await updateSlackEventDeliveryResult(eventId, { organizationId, result: "FAILED" }).catch(() => undefined);
  }
}

async function processLinkSharedEvent(params: {
  readonly organizationId: string;
  readonly slackTeamId: string;
  readonly event: Record<string, unknown>;
  readonly now: Date;
}): Promise<"PROCESSED" | "IGNORED"> {
  const { organizationId, slackTeamId, event, now } = params;
  const channelId = typeof event.channel === "string" ? event.channel.trim() : "";
  const slackUserId = typeof event.user === "string" ? event.user.trim() : "";
  const messageTs = typeof event.message_ts === "string" ? event.message_ts.trim() : "";
  const rawLinks = Array.isArray(event.links) ? event.links : [];

  if (
    !SLACK_ID_PATTERN.test(channelId) ||
    !SLACK_ID_PATTERN.test(slackUserId) ||
    !SLACK_TS_PATTERN.test(messageTs) ||
    rawLinks.length === 0
  ) {
    return "IGNORED";
  }

  const installation = await findSlackInstallationByTeamId(organizationId, slackTeamId);
  if (!installation || !installation.linkPreviewsEnabled) {
    return "IGNORED";
  }

  const userLink = await findSlackUserLinkBySlackUserId(organizationId, installation.id, slackUserId);
  if (!userLink) {
    return "IGNORED";
  }

  // Dopasowanie adresów zadań na originie aplikacji (tak jak w `buildIssueActionUrl`)
  const parsedLinks: { readonly key: string; readonly number: number; readonly url: string }[] = [];
  const seenUrls = new Set<string>();
  for (const item of rawLinks) {
    if (parsedLinks.length >= MAX_UNFURL_LINKS_PER_EVENT) break;
    if (!isPlainRecord(item) || typeof item.url !== "string") continue;
    const parsed = parseKivotasksIssueUrl(item.url, config.appUrl);
    if (!parsed || seenUrls.has(parsed.url)) continue;
    seenUrls.add(parsed.url);
    parsedLinks.push(parsed);
  }
  if (parsedLinks.length === 0) {
    return "IGNORED";
  }

  // Fail-closed: pomijamy kanały współdzielone z inną firmą albo niemożliwe do zweryfikowania
  const installationClient = await getSlackWebClientForInstallation(organizationId, installation.id, { now });
  if (!installationClient) {
    return "IGNORED";
  }
  try {
    const channelInfo = await fetchSlackChannelInfo(installationClient.client, channelId);
    if (!channelInfo || channelInfo.isExtShared) {
      return "IGNORED";
    }
  } catch (error) {
    await maybeHandleFatalSlackAuthError(organizationId, installation.id, error);
    return "IGNORED";
  }

  // Świeża migawka uprawnień powiązanego konta (pomijamy pamięć podręczną 5 min)
  const snapshot = await getFreshPermissionSnapshot({ organizationId, accountId: userLink.accountId });
  if (!snapshot.products.includes(KIVOTASKS_PERMISSIONS.product)) {
    return "IGNORED";
  }
  const readScope = readableIssueScope(snapshot);

  const rawUnfurlId = typeof event.unfurl_id === "string" ? event.unfurl_id.trim() : "";
  const unfurlId = rawUnfurlId.length > 0 && rawUnfurlId.length <= 200 ? rawUnfurlId : null;
  const rawSource = typeof event.source === "string" ? event.source.trim() : "";
  const unfurlSource: SlackUnfurlSource | null =
    rawSource === "composer" || rawSource === "conversations_history" ? rawSource : null;

  const actor = { organizationId, accountId: userLink.accountId };
  const store = getIssuesStore();
  const toEnqueue: PendingSlackLinkUnfurl[] = [];

  for (const link of parsedLinks) {
    const detail = await store.findIssueDetail(
      actor,
      { type: "identifier", key: link.key, number: link.number },
      readScope,
    );
    if (!detail) continue;
    toEnqueue.push({
      installationId: installation.id,
      issueId: detail.id,
      channelId,
      messageTs,
      unfurlId,
      unfurlSource,
      url: link.url,
    });
  }

  if (toEnqueue.length === 0) {
    return "IGNORED";
  }

  await enqueueSlackLinkUnfurls(organizationId, toEnqueue, now);
  return "PROCESSED";
}

export async function handleSlackEventsRequest(request: NextRequest): Promise<NextResponse> {
  const verified = await verifyIncomingSlackRequest(request);
  if (!verified.ok) return verified.response;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(verified.rawBody).toString("utf8"));
  } catch {
    return slackJson(400, { error: "Niepoprawne żądanie" });
  }
  if (!isPlainRecord(payload) || typeof payload.type !== "string") {
    return slackJson(400, { error: "Niepoprawne żądanie" });
  }

  if (payload.type === "url_verification") {
    const challenge = typeof payload.challenge === "string" ? payload.challenge : "";
    if (!challenge) {
      return slackJson(400, { error: "Niepoprawne żądanie" });
    }
    return slackJson(200, { challenge });
  }

  if (payload.type !== "event_callback") {
    return slackJson(200, { ok: true });
  }

  const eventId = typeof payload.event_id === "string" ? payload.event_id.trim() : "";
  const event = isPlainRecord(payload.event) ? payload.event : null;
  const eventType = event && typeof event.type === "string" ? event.type.trim() : "";
  const rawTeamId = typeof payload.team_id === "string" ? payload.team_id.trim() : "";
  const slackTeamId = SLACK_ID_PATTERN.test(rawTeamId) ? rawTeamId : null;

  if (!eventId || eventId.length > 100 || !event || !eventType || eventType.length > 100) {
    return slackJson(400, { error: "Niepoprawne żądanie" });
  }

  const now = new Date();
  const claimed = await claimSlackEventDelivery({
    eventId,
    eventType,
    slackTeamId,
    organizationId: null,
    receivedAt: now,
  });
  if (!claimed) {
    return slackJson(200, { ok: true });
  }

  if (!slackTeamId) {
    return slackJson(200, { ok: true });
  }

  const organizationId = await findOrganizationIdBySlackTeamId(slackTeamId);
  if (!organizationId) {
    return slackJson(200, { ok: true });
  }

  scheduleAfterResponse(() =>
    processSlackEventCallback({
      eventId,
      eventType,
      slackTeamId,
      organizationId,
      event,
      now,
    }),
  );

  return slackJson(200, { ok: true });
}

// ── 2. Slash command (`/kivotasks`, `POST /api/integrations/slack/commands`) ──

async function openIssueModalInBackground(params: {
  readonly organizationId: string;
  readonly installationId: string;
  readonly accountId: string;
  readonly slackUserId: string;
  readonly channelId: string | null;
  readonly triggerId: string;
  readonly initialTitle: string;
  readonly initialDescription?: string;
  readonly includeReplyInThread?: boolean;
  readonly metadata: SlackIssueModalMetadata;
}): Promise<void> {
  const installationClient = await getSlackWebClientForInstallation(params.organizationId, params.installationId);
  if (!installationClient) return;

  const snapshot = await getFreshPermissionSnapshot({
    organizationId: params.organizationId,
    accountId: params.accountId,
  });
  const teams = await listWritableTeamsForAccount(params.organizationId, params.accountId, snapshot);

  if (teams.length === 0) {
    if (params.channelId) {
      try {
        await installationClient.client.chat.postEphemeral({
          channel: params.channelId,
          user: params.slackUserId,
          text: SLACK_NO_WRITE_TEAMS_TEXT,
        });
      } catch (error) {
        await maybeHandleFatalSlackAuthError(params.organizationId, params.installationId, error);
      }
    }
    return;
  }

  const firstTeam = teams[0]!;
  const assignees = await loadTeamAssigneeOptions(params.organizationId, firstTeam.id);
  const view = buildSlackIssueModalView({
    teams,
    selectedTeamId: firstTeam.id,
    assignees,
    title: params.initialTitle,
    description: params.initialDescription,
    priority: 0,
    includeReplyInThread: params.includeReplyInThread,
    metadata: params.metadata,
  });

  try {
    await installationClient.client.views.open({
      trigger_id: params.triggerId,
      view,
    });
  } catch (error) {
    await maybeHandleFatalSlackAuthError(params.organizationId, params.installationId, error);
  }
}

export async function handleSlackCommandsRequest(request: NextRequest): Promise<NextResponse> {
  const verified = await verifyIncomingSlackRequest(request);
  if (!verified.ok) return verified.response;

  const form = new URLSearchParams(Buffer.from(verified.rawBody).toString("utf8"));
  const slackTeamId = form.get("team_id")?.trim() ?? "";
  const slackUserId = form.get("user_id")?.trim() ?? "";
  const slackUserName = normalizeSlackUserName(form.get("user_name") ?? "") || slackUserId;
  const rawChannelId = form.get("channel_id")?.trim() ?? "";
  const channelId = SLACK_ID_PATTERN.test(rawChannelId) ? rawChannelId : null;
  const triggerId = form.get("trigger_id")?.trim() ?? "";
  const text = form.get("text") ?? "";

  if (!SLACK_ID_PATTERN.test(slackTeamId) || !SLACK_ID_PATTERN.test(slackUserId)) {
    return slackJson(400, { error: "Niepoprawne żądanie" });
  }

  const organizationId = await findOrganizationIdBySlackTeamId(slackTeamId);
  if (!organizationId) {
    return slackJson(200, {
      response_type: "ephemeral",
      text: SLACK_UNKNOWN_WORKSPACE_TEXT,
    });
  }

  const installation = await findSlackInstallationByTeamId(organizationId, slackTeamId);
  if (!installation) {
    return slackJson(200, {
      response_type: "ephemeral",
      text: SLACK_UNKNOWN_WORKSPACE_TEXT,
    });
  }

  const userLink = await findSlackUserLinkBySlackUserId(organizationId, installation.id, slackUserId);
  if (!userLink) {
    const token = createSlackLinkToken({ slackTeamId, slackUserId, slackUserName });
    const linkUrl = buildSlackAccountLinkUrl(config.appUrl, token);
    return slackJson(200, {
      response_type: "ephemeral",
      text: SLACK_LINK_ACCOUNT_TEXT,
      blocks: buildSlackLinkAccountBlocks(linkUrl),
    });
  }

  if (!triggerId) {
    return slackJson(200, {
      response_type: "ephemeral",
      text: "Nie udało się otworzyć okna nowego zadania. Spróbuj ponownie.",
    });
  }

  const initialTitle = extractInitialIssueTitle(text);
  scheduleAfterResponse(() =>
    openIssueModalInBackground({
      organizationId,
      installationId: installation.id,
      accountId: userLink.accountId,
      slackUserId,
      channelId,
      triggerId,
      initialTitle,
      includeReplyInThread: false,
      metadata: channelId ? { channelId } : {},
    }),
  );

  return emptyOk();
}

// ── 3. Interakcje (`POST /api/integrations/slack/interactions`) ───────────────

async function handleMessageShortcutInBackground(params: {
  readonly organizationId: string;
  readonly slackTeamId: string;
  readonly slackUserId: string;
  readonly slackUserName: string;
  readonly triggerId: string;
  readonly channelId: string | null;
  readonly messageTs: string | null;
  readonly threadTs: string | null;
  readonly messageText: string;
  readonly teamDomain: string | null;
}): Promise<void> {
  const installation = await findSlackInstallationByTeamId(params.organizationId, params.slackTeamId);
  if (!installation) return;

  const userLink = await findSlackUserLinkBySlackUserId(params.organizationId, installation.id, params.slackUserId);
  if (!userLink) {
    if (!params.channelId) return;
    const installationClient = await getSlackWebClientForInstallation(params.organizationId, installation.id);
    if (!installationClient) return;
    const token = createSlackLinkToken({
      slackTeamId: params.slackTeamId,
      slackUserId: params.slackUserId,
      slackUserName: params.slackUserName,
    });
    const linkUrl = buildSlackAccountLinkUrl(config.appUrl, token);
    try {
      await installationClient.client.chat.postEphemeral({
        channel: params.channelId,
        user: params.slackUserId,
        text: SLACK_LINK_ACCOUNT_TEXT,
        blocks: buildSlackLinkAccountBlocks(linkUrl),
      });
    } catch (error) {
      await maybeHandleFatalSlackAuthError(params.organizationId, installation.id, error);
    }
    return;
  }

  if (!params.triggerId) return;
  const permalink = buildSlackMessagePermalink({
    teamDomain: params.teamDomain,
    channelId: params.channelId,
    messageTs: params.messageTs,
  });

  const metadata: SlackIssueModalMetadata = {
    ...(params.channelId ? { channelId: params.channelId } : {}),
    ...(params.messageTs ? { messageTs: params.messageTs } : {}),
    ...(params.threadTs ? { threadTs: params.threadTs } : {}),
    ...(permalink ? { permalink } : {}),
    fromShortcut: true,
  };

  await openIssueModalInBackground({
    organizationId: params.organizationId,
    installationId: installation.id,
    accountId: userLink.accountId,
    slackUserId: params.slackUserId,
    channelId: params.channelId,
    triggerId: params.triggerId,
    initialTitle: extractInitialIssueTitle(params.messageText),
    initialDescription: extractInitialIssueDescription(params.messageText),
    includeReplyInThread: Boolean(params.channelId && params.messageTs),
    metadata,
  });
}

async function handleTeamSelectInBackground(params: {
  readonly organizationId: string;
  readonly slackTeamId: string;
  readonly slackUserId: string;
  readonly selectedTeamId: string;
  readonly viewId: string;
  readonly viewHash: string | null;
  readonly rawPrivateMetadata: string | null;
  readonly rawStateValues: unknown;
}): Promise<void> {
  const installation = await findSlackInstallationByTeamId(params.organizationId, params.slackTeamId);
  if (!installation) return;

  const userLink = await findSlackUserLinkBySlackUserId(params.organizationId, installation.id, params.slackUserId);
  if (!userLink) return;

  const installationClient = await getSlackWebClientForInstallation(params.organizationId, installation.id);
  if (!installationClient) return;

  const snapshot = await getFreshPermissionSnapshot({
    organizationId: params.organizationId,
    accountId: userLink.accountId,
  });
  const teams = await listWritableTeamsForAccount(params.organizationId, userLink.accountId, snapshot);
  if (teams.length === 0) return;

  const validTeamId = teams.some((team) => team.id === params.selectedTeamId) ? params.selectedTeamId : teams[0]!.id;
  const assignees = await loadTeamAssigneeOptions(params.organizationId, validTeamId);
  const current = extractSlackModalValues(params.rawStateValues);
  const metadata = decodeSlackModalMetadata(params.rawPrivateMetadata);
  const preservedAssignee =
    current.assigneeAccountId && assignees.some((member) => member.accountId === current.assigneeAccountId)
      ? current.assigneeAccountId
      : null;

  const updatedView = buildSlackIssueModalView({
    teams,
    selectedTeamId: validTeamId,
    assignees,
    selectedAssigneeAccountId: preservedAssignee,
    title: current.title,
    description: current.description ?? "",
    priority: current.priority,
    includeReplyInThread: Boolean(metadata.fromShortcut && metadata.channelId && metadata.messageTs),
    replyInThreadChecked: current.replyInThread,
    metadata,
  });

  try {
    await installationClient.client.views.update({
      view_id: params.viewId,
      ...(params.viewHash ? { hash: params.viewHash } : {}),
      view: updatedView,
    });
  } catch (error) {
    await maybeHandleFatalSlackAuthError(params.organizationId, installation.id, error);
  }
}

function mapApiFailureToModalErrors(failure: ApiFailure): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const detail of failure.details) {
    if (detail.field === "title") {
      errors[SLACK_MODAL_BLOCKS.title] = detail.message;
    } else if (detail.field === "description") {
      errors[SLACK_MODAL_BLOCKS.description] = detail.message;
    } else if (detail.field === "priority") {
      errors[SLACK_MODAL_BLOCKS.priority] = detail.message;
    } else if (detail.field === "assigneeAccountId") {
      errors[SLACK_MODAL_BLOCKS.assignee] = detail.message;
    } else if (detail.field === "teamId") {
      errors[SLACK_MODAL_BLOCKS.team] = detail.message;
    }
  }
  if (Object.keys(errors).length === 0) {
    errors[SLACK_MODAL_BLOCKS.team] = failure.message;
  }
  return errors;
}

async function handleViewSubmission(params: {
  readonly organizationId: string | null;
  readonly slackTeamId: string | null;
  readonly slackUserId: string | null;
  readonly view: Record<string, unknown>;
}): Promise<NextResponse> {
  if (params.view.callback_id !== SLACK_ISSUE_MODAL_CALLBACK_ID) {
    return emptyOk();
  }

  if (!params.organizationId || !params.slackTeamId || !params.slackUserId) {
    return slackJson(200, {
      response_action: "errors",
      errors: { [SLACK_MODAL_BLOCKS.team]: SLACK_UNKNOWN_WORKSPACE_TEXT },
    });
  }

  const state = isPlainRecord(params.view.state) ? params.view.state : null;
  const parsed = extractSlackModalValues(state?.values);
  const errors: Record<string, string> = {};

  if (!parsed.teamId || !isUuid(parsed.teamId)) {
    errors[SLACK_MODAL_BLOCKS.team] = "Wybierz zespół.";
  }
  if (parsed.title.length === 0) {
    errors[SLACK_MODAL_BLOCKS.title] = "Podaj tytuł zadania.";
  } else if (Array.from(parsed.title).length > SLACK_MODAL_TITLE_MAX_LENGTH) {
    errors[SLACK_MODAL_BLOCKS.title] = `Tytuł może mieć najwyżej ${SLACK_MODAL_TITLE_MAX_LENGTH} znaków.`;
  } else if (parsed.title.includes("\u0000")) {
    errors[SLACK_MODAL_BLOCKS.title] = "Tytuł zawiera niedozwolony znak.";
  }
  if (parsed.description && parsed.description.includes("\u0000")) {
    errors[SLACK_MODAL_BLOCKS.description] = "Opis zawiera niedozwolony znak.";
  }
  if (!parsed.priorityValid) {
    errors[SLACK_MODAL_BLOCKS.priority] = "Wybierz poprawny priorytet.";
  }
  if (parsed.assigneeAccountId !== null && !isUuid(parsed.assigneeAccountId)) {
    errors[SLACK_MODAL_BLOCKS.assignee] = "Wybierz poprawną osobę przypisaną.";
  }
  if (Object.keys(errors).length > 0) {
    return slackJson(200, { response_action: "errors", errors });
  }

  const installation = await findSlackInstallationByTeamId(params.organizationId, params.slackTeamId);
  if (!installation) {
    return slackJson(200, {
      response_action: "errors",
      errors: { [SLACK_MODAL_BLOCKS.team]: SLACK_UNKNOWN_WORKSPACE_TEXT },
    });
  }

  const userLink = await findSlackUserLinkBySlackUserId(params.organizationId, installation.id, params.slackUserId);
  if (!userLink) {
    return slackJson(200, {
      response_action: "errors",
      errors: { [SLACK_MODAL_BLOCKS.team]: "Połącz konto Slack z KivoTasks, aby tworzyć zadania." },
    });
  }

  let snapshot: PermissionSnapshot;
  try {
    snapshot = await getFreshPermissionSnapshot({
      organizationId: params.organizationId,
      accountId: userLink.accountId,
    });
  } catch {
    return slackJson(200, {
      response_action: "errors",
      errors: { [SLACK_MODAL_BLOCKS.team]: "Nie udało się sprawdzić uprawnień. Spróbuj ponownie." },
    });
  }

  if (!snapshot.products.includes(KIVOTASKS_PERMISSIONS.product)) {
    return slackJson(200, {
      response_action: "errors",
      errors: { [SLACK_MODAL_BLOCKS.team]: "KivoTasks nie jest włączony dla Twojego konta." },
    });
  }
  if (!canWriteTeamIssues(snapshot, parsed.teamId!)) {
    return slackJson(200, {
      response_action: "errors",
      errors: { [SLACK_MODAL_BLOCKS.team]: "Nie masz uprawnień do tworzenia zadań w tym zespole." },
    });
  }

  const metadata = decodeSlackModalMetadata(
    typeof params.view.private_metadata === "string" ? params.view.private_metadata : null,
  );
  const slackMessageUrl = sanitizeSlackMessageUrl(metadata.permalink);

  let created: Awaited<ReturnType<typeof createIssueWithSnapshot>>;
  try {
    created = await createIssueWithSnapshot(
      {
        actor: { organizationId: params.organizationId, accountId: userLink.accountId },
        snapshot,
      },
      {
        teamId: parsed.teamId!,
        title: parsed.title,
        description: parsed.description,
        priority: parsed.priority,
        assigneeAccountId: parsed.assigneeAccountId,
      },
      {
        slackMessageUrl,
        allowTriageFallback: false,
      },
    );
  } catch (error) {
    if (error instanceof ApiFailure) {
      return slackJson(200, {
        response_action: "errors",
        errors: mapApiFailureToModalErrors(error),
      });
    }
    console.error(
      "[kivotasks.slack.interactions] Błąd tworzenia zadania:",
      error instanceof Error ? error.name : "UnknownError",
    );
    return slackJson(200, {
      response_action: "errors",
      errors: { [SLACK_MODAL_BLOCKS.team]: "Nie udało się utworzyć zadania. Spróbuj ponownie." },
    });
  }

  const organizationId = params.organizationId;
  const installationId = installation.id;
  const slackUserId = params.slackUserId;
  const replyTs = metadata.threadTs ?? metadata.messageTs ?? null;

  scheduleAfterResponse(async () => {
    if (metadata.channelId) {
      const installationClient = await getSlackWebClientForInstallation(organizationId, installationId);
      if (installationClient) {
        const message = buildCreatedIssueEphemeralMessage(
          { identifier: created.identifier, title: created.title },
          config.appUrl,
        );
        try {
          await installationClient.client.chat.postEphemeral({
            channel: metadata.channelId,
            user: slackUserId,
            text: message.text,
            blocks: message.blocks,
          });
        } catch (error) {
          await maybeHandleFatalSlackAuthError(organizationId, installationId, error);
        }
      }
    }

    if (parsed.replyInThread && metadata.channelId && replyTs) {
      await enqueueSlackThreadReply(organizationId, {
        installationId,
        issueId: created.id,
        channelId: metadata.channelId,
        messageTs: replyTs,
      });
    }
  });

  return emptyOk();
}

export async function handleSlackInteractionsRequest(request: NextRequest): Promise<NextResponse> {
  const verified = await verifyIncomingSlackRequest(request);
  if (!verified.ok) return verified.response;

  const form = new URLSearchParams(Buffer.from(verified.rawBody).toString("utf8"));
  const rawPayload = form.get("payload");
  if (!rawPayload) {
    return slackJson(400, { error: "Niepoprawne żądanie" });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawPayload);
  } catch {
    return slackJson(400, { error: "Niepoprawne żądanie" });
  }
  if (!isPlainRecord(payload) || typeof payload.type !== "string") {
    return slackJson(400, { error: "Niepoprawne żądanie" });
  }

  const team = isPlainRecord(payload.team) ? payload.team : null;
  const user = isPlainRecord(payload.user) ? payload.user : null;
  const rawTeamId =
    (typeof team?.id === "string" ? team.id.trim() : "") ||
    (typeof user?.team_id === "string" ? user.team_id.trim() : "");
  const slackTeamId = SLACK_ID_PATTERN.test(rawTeamId) ? rawTeamId : null;
  const rawUserId = typeof user?.id === "string" ? user.id.trim() : "";
  const slackUserId = SLACK_ID_PATTERN.test(rawUserId) ? rawUserId : null;
  const rawUserName =
    (typeof user?.username === "string" ? user.username : "") || (typeof user?.name === "string" ? user.name : "");
  const slackUserName = normalizeSlackUserName(rawUserName) || slackUserId || "uzytkownik";

  const organizationId = slackTeamId ? await findOrganizationIdBySlackTeamId(slackTeamId) : null;

  if (payload.type === "view_submission") {
    const view = isPlainRecord(payload.view) ? payload.view : null;
    if (!view) return slackJson(400, { error: "Niepoprawne żądanie" });
    return handleViewSubmission({ organizationId, slackTeamId, slackUserId, view });
  }

  if (payload.type === "message_action") {
    if (payload.callback_id !== SLACK_MESSAGE_SHORTCUT_CALLBACK_ID) {
      return emptyOk();
    }
    if (!organizationId || !slackTeamId || !slackUserId) {
      return emptyOk();
    }
    const channel = isPlainRecord(payload.channel) ? payload.channel : null;
    const message = isPlainRecord(payload.message) ? payload.message : null;
    const rawChannelId = typeof channel?.id === "string" ? channel.id.trim() : "";
    const channelId = SLACK_ID_PATTERN.test(rawChannelId) ? rawChannelId : null;
    const rawMessageTs = typeof message?.ts === "string" ? message.ts.trim() : "";
    const messageTs = SLACK_TS_PATTERN.test(rawMessageTs) ? rawMessageTs : null;
    const rawThreadTs = typeof message?.thread_ts === "string" ? message.thread_ts.trim() : "";
    const threadTs = SLACK_TS_PATTERN.test(rawThreadTs) ? rawThreadTs : null;
    const messageText = typeof message?.text === "string" ? message.text : "";
    const triggerId = typeof payload.trigger_id === "string" ? payload.trigger_id.trim() : "";
    const teamDomain = typeof team?.domain === "string" ? team.domain.trim() : null;

    scheduleAfterResponse(() =>
      handleMessageShortcutInBackground({
        organizationId,
        slackTeamId,
        slackUserId,
        slackUserName,
        triggerId,
        channelId,
        messageTs,
        threadTs,
        messageText,
        teamDomain,
      }),
    );
    return emptyOk();
  }

  if (payload.type === "block_actions") {
    if (!organizationId || !slackTeamId || !slackUserId) {
      return emptyOk();
    }
    const actions = Array.isArray(payload.actions) ? payload.actions : [];
    const teamAction = actions.find((action) => isPlainRecord(action) && action.action_id === SLACK_MODAL_ACTIONS.team);
    if (!isPlainRecord(teamAction)) {
      return emptyOk();
    }
    const selectedOption = isPlainRecord(teamAction.selected_option) ? teamAction.selected_option : null;
    const selectedTeamId = typeof selectedOption?.value === "string" ? selectedOption.value.trim() : "";
    const view = isPlainRecord(payload.view) ? payload.view : null;
    const viewId = typeof view?.id === "string" ? view.id.trim() : "";
    const viewHash = typeof view?.hash === "string" ? view.hash.trim() : null;
    const rawPrivateMetadata = typeof view?.private_metadata === "string" ? view.private_metadata : null;
    const viewState = isPlainRecord(view?.state) ? view.state : null;

    if (!viewId || !isUuid(selectedTeamId)) {
      return emptyOk();
    }

    scheduleAfterResponse(() =>
      handleTeamSelectInBackground({
        organizationId,
        slackTeamId,
        slackUserId,
        selectedTeamId,
        viewId,
        viewHash,
        rawPrivateMetadata,
        rawStateValues: viewState?.values,
      }),
    );
    return emptyOk();
  }

  return emptyOk();
}
