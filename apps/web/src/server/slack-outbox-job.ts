import "server-only";
import type { PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { tryResolveOrganizationMemberNames } from "./core-directory";
import { getDb } from "./db";
import {
  extractSlackErrorCode,
  extractSlackRetryAfterSeconds,
  fetchSlackChannelInfo,
  getSlackWebClientForInstallation,
  SLACK_CHANNEL_UNAVAILABLE_ERRORS,
  SLACK_FATAL_AUTH_ERRORS,
} from "./slack-api";
import {
  buildChannelNotificationMessage,
  buildLinkUnfurlBlocks,
  buildThreadReplyMessage,
  type SlackIssueDisplayData,
} from "./slack-modal";
import {
  claimDueSlackOutboxMessages,
  cleanupOldSlackEventDeliveries,
  cleanupOrganizationSlackOutbox,
  deleteSlackInstallationByIdSystem,
  listSlackRouteOrganizationIds,
  loadSlackOutboxIssueSnapshot,
  markSlackOutboxFailed,
  markSlackOutboxSent,
  pauseTeamSlackChannelSystem,
  rescheduleSlackOutbox,
  type ClaimedSlackOutboxRow,
  type SlackOutboxIssueSnapshot,
} from "./slack-store-prisma";

/**
 * Zadanie w tle wysyłki kolejki wiadomości Slacka (`slack_outbox`, etap 4h, ADR-0114):
 * - firmy pochodzą z `slack_installation_routes` (bez RLS);
 * - w krótkiej transakcji firmy rezerwuje do 50 należnych wierszy `PENDING` (`FOR UPDATE SKIP LOCKED`, dzierżawa);
 * - wywołania HTTP Slacka działają poza transakcją bazy;
 * - wynik zapisywany jest w kolejnej krótkiej transakcji (z wstrzymaniem kanału, wykładniczym opóźnieniem,
 *   ponowieniem po `Retry-After` bez liczenia próby albo usunięciem instalacji przy cofniętym tokenie);
 * - sprząta stare wiersze `SENT` (> 7 dni), `FAILED` (> 30 dni) i `slack_event_deliveries` (> 7 dni).
 */

export const SLACK_OUTBOX_BATCH_SIZE = 50;
export const SLACK_OUTBOX_LEASE_MS = 2 * 60_000;
export const SLACK_OUTBOX_MAX_ATTEMPTS = 8;
export const SLACK_OUTBOX_BASE_BACKOFF_MS = 30_000;
export const SLACK_OUTBOX_MAX_BACKOFF_MS = 3_600_000;

/** Wykładnicze opóźnienie ponowienia: `30 s × 2^attempts`, najwyżej 1 godzina. */
export function computeSlackOutboxBackoffMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(20, Math.trunc(attempts)));
  return Math.min(SLACK_OUTBOX_MAX_BACKOFF_MS, SLACK_OUTBOX_BASE_BACKOFF_MS * 2 ** exponent);
}

export interface RunSlackOutboxJobOnceOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  /** Ogranicza przebieg do wskazanych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
}

export interface SlackOutboxJobRunSummary {
  readonly organizationsProcessed: number;
  readonly organizationsFailed: number;
  readonly sent: number;
  readonly rescheduled: number;
  readonly failed: number;
  readonly paused: number;
  readonly installationsRemoved: number;
  readonly cleanedOutbox: number;
  readonly cleanedDeliveries: number;
}

export interface SlackOutboxJobRunner {
  runOnce(options?: RunSlackOutboxJobOnceOptions): Promise<SlackOutboxJobRunSummary>;
  start(): () => void;
}

export interface CreateSlackOutboxJobRunnerOptions {
  readonly db?: PrismaClient;
  readonly intervalMs?: number;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

async function sendClaimedRow(params: {
  readonly db: PrismaClient;
  readonly now: Date;
  readonly row: ClaimedSlackOutboxRow;
  readonly issue: SlackOutboxIssueSnapshot | null;
  readonly assigneeNames: Map<string, string>;
  readonly deletedInstallations: Set<string>;
  readonly counters: {
    sent: number;
    rescheduled: number;
    failed: number;
    paused: number;
    installationsRemoved: number;
  };
}): Promise<void> {
  const { db, now, row, issue, assigneeNames, deletedInstallations, counters } = params;
  const organizationId = row.organizationId;

  if (deletedInstallations.has(row.installationId)) {
    return;
  }

  if (!issue || issue.deletedAt !== null) {
    await markSlackOutboxFailed(organizationId, row.id, { lastError: "issue_deleted" }, db);
    counters.failed += 1;
    return;
  }

  const displayData: SlackIssueDisplayData = {
    identifier: issue.identifier,
    title: issue.title,
    stateName: issue.stateName,
    priority: issue.priority,
    assigneeName: issue.assigneeAccountId ? (assigneeNames.get(issue.assigneeAccountId.toLowerCase()) ?? null) : null,
  };

  try {
    const installationClient = await getSlackWebClientForInstallation(organizationId, row.installationId, { db, now });
    if (!installationClient) {
      return;
    }

    if (row.kind === "CHANNEL_NOTIFICATION") {
      if (!row.event || !row.teamId) {
        await markSlackOutboxFailed(organizationId, row.id, { lastError: "invalid_outbox_row" }, db);
        counters.failed += 1;
        return;
      }

      // Przed każdym powiadomieniem zespołu sprawdzamy, czy kanał nadal należy wyłącznie do firmy i jest aktywny
      const channelInfo = await fetchSlackChannelInfo(installationClient.client, row.channelId);
      if (!channelInfo) {
        await pauseTeamSlackChannelSystem(organizationId, row.teamId, "CHANNEL_UNAVAILABLE", now, db);
        await markSlackOutboxFailed(
          organizationId,
          row.id,
          { lastError: "channel_not_found", nextAttempts: row.attempts + 1 },
          db,
        );
        counters.paused += 1;
        counters.failed += 1;
        return;
      }
      if (channelInfo.isExtShared) {
        await pauseTeamSlackChannelSystem(organizationId, row.teamId, "EXTERNALLY_SHARED", now, db);
        await markSlackOutboxFailed(
          organizationId,
          row.id,
          { lastError: "externally_shared", nextAttempts: row.attempts + 1 },
          db,
        );
        counters.paused += 1;
        counters.failed += 1;
        return;
      }
      if (channelInfo.isArchived) {
        await pauseTeamSlackChannelSystem(organizationId, row.teamId, "CHANNEL_UNAVAILABLE", now, db);
        await markSlackOutboxFailed(
          organizationId,
          row.id,
          { lastError: "is_archived", nextAttempts: row.attempts + 1 },
          db,
        );
        counters.paused += 1;
        counters.failed += 1;
        return;
      }

      const message = buildChannelNotificationMessage(row.event, displayData, config.appUrl);
      await installationClient.client.chat.postMessage({
        channel: row.channelId,
        text: message.text,
        blocks: message.blocks,
        unfurl_links: false,
        unfurl_media: false,
      });
    } else if (row.kind === "THREAD_REPLY") {
      if (!row.messageTs) {
        await markSlackOutboxFailed(organizationId, row.id, { lastError: "invalid_outbox_row" }, db);
        counters.failed += 1;
        return;
      }
      const message = buildThreadReplyMessage(
        { identifier: displayData.identifier, title: displayData.title },
        config.appUrl,
      );
      await installationClient.client.chat.postMessage({
        channel: row.channelId,
        thread_ts: row.messageTs,
        text: message.text,
        blocks: message.blocks,
        unfurl_links: false,
        unfurl_media: false,
      });
    } else if (row.kind === "LINK_UNFURL") {
      if (!row.url || !row.messageTs) {
        await markSlackOutboxFailed(organizationId, row.id, { lastError: "invalid_outbox_row" }, db);
        counters.failed += 1;
        return;
      }
      const blocks = buildLinkUnfurlBlocks(displayData, config.appUrl);
      const unfurls = { [row.url]: { blocks } };
      if (row.unfurlId && (row.unfurlSource === "composer" || row.unfurlSource === "conversations_history")) {
        await installationClient.client.chat.unfurl({
          unfurl_id: row.unfurlId,
          source: row.unfurlSource,
          unfurls,
        });
      } else {
        await installationClient.client.chat.unfurl({
          channel: row.channelId,
          ts: row.messageTs,
          unfurls,
        });
      }
    }

    await markSlackOutboxSent(organizationId, row.id, now, db);
    counters.sent += 1;
  } catch (error) {
    const code = extractSlackErrorCode(error);
    const retryAfterSeconds = extractSlackRetryAfterSeconds(error);
    console.warn(`[kivotasks.slack.outbox] Błąd wysyłki (${code})`);

    if (SLACK_FATAL_AUTH_ERRORS.has(code)) {
      await deleteSlackInstallationByIdSystem(organizationId, row.installationId, db);
      deletedInstallations.add(row.installationId);
      counters.installationsRemoved += 1;
      return;
    }

    if (row.kind === "CHANNEL_NOTIFICATION" && row.teamId && SLACK_CHANNEL_UNAVAILABLE_ERRORS.has(code)) {
      await pauseTeamSlackChannelSystem(organizationId, row.teamId, "CHANNEL_UNAVAILABLE", now, db);
      await markSlackOutboxFailed(organizationId, row.id, { lastError: code, nextAttempts: row.attempts + 1 }, db);
      counters.paused += 1;
      counters.failed += 1;
      return;
    }

    if (code === "ratelimited" || retryAfterSeconds !== null) {
      const delaySec = Math.max(1, Math.min(3600, retryAfterSeconds ?? 30));
      await rescheduleSlackOutbox(
        organizationId,
        row.id,
        {
          nextAttemptAt: new Date(now.getTime() + delaySec * 1000),
          lastError: "ratelimited",
        },
        db,
      );
      counters.rescheduled += 1;
      return;
    }

    const nextAttempts = row.attempts + 1;
    if (nextAttempts >= SLACK_OUTBOX_MAX_ATTEMPTS) {
      await markSlackOutboxFailed(organizationId, row.id, { lastError: code, nextAttempts }, db);
      counters.failed += 1;
      return;
    }

    const backoffMs = computeSlackOutboxBackoffMs(row.attempts);
    await rescheduleSlackOutbox(
      organizationId,
      row.id,
      {
        nextAttemptAt: new Date(now.getTime() + backoffMs),
        lastError: code,
        nextAttempts,
      },
      db,
    );
    counters.rescheduled += 1;
  }
}

/** Jeden przebieg zadania w tle kolejki wiadomości Slacka. */
export async function runSlackOutboxJobOnce(
  options: RunSlackOutboxJobOnceOptions = {},
): Promise<SlackOutboxJobRunSummary> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();

  const organizationIds = await listSlackRouteOrganizationIds(options.organizationIds, db);
  let organizationsProcessed = 0;
  let organizationsFailed = 0;
  let cleanedOutbox = 0;
  const counters = {
    sent: 0,
    rescheduled: 0,
    failed: 0,
    paused: 0,
    installationsRemoved: 0,
  };

  for (const organizationId of organizationIds) {
    try {
      const claimed = await claimDueSlackOutboxMessages(
        organizationId,
        { limit: SLACK_OUTBOX_BATCH_SIZE, leaseMs: SLACK_OUTBOX_LEASE_MS, now },
        db,
      );

      if (claimed.length > 0) {
        const issueSnapshots = new Map<string, SlackOutboxIssueSnapshot | null>();
        const assigneeIds = new Set<string>();
        for (const row of claimed) {
          if (!issueSnapshots.has(row.issueId)) {
            const snapshot = await loadSlackOutboxIssueSnapshot(organizationId, row.issueId, db);
            issueSnapshots.set(row.issueId, snapshot);
            if (snapshot?.assigneeAccountId) {
              assigneeIds.add(snapshot.assigneeAccountId);
            }
          }
        }

        const assigneeNames =
          assigneeIds.size > 0
            ? await tryResolveOrganizationMemberNames(organizationId, assigneeIds)
            : new Map<string, string>();
        const deletedInstallations = new Set<string>();

        for (const row of claimed) {
          await sendClaimedRow({
            db,
            now,
            row,
            issue: issueSnapshots.get(row.issueId) ?? null,
            assigneeNames,
            deletedInstallations,
            counters,
          });
        }
      }

      const cleaned = await cleanupOrganizationSlackOutbox(organizationId, now, db);
      cleanedOutbox += cleaned.sentDeleted + cleaned.failedDeleted;
      organizationsProcessed += 1;
    } catch (error) {
      console.error(
        `[kivotasks.slack.outbox] Błąd kolejki firmy ${organizationId}:`,
        error instanceof Error ? error.name : "UnknownError",
      );
      organizationsFailed += 1;
    }
  }

  let cleanedDeliveries = 0;
  try {
    cleanedDeliveries = await cleanupOldSlackEventDeliveries(now, db);
  } catch (error) {
    console.error(
      "[kivotasks.slack.outbox] Błąd czyszczenia dziennika zdarzeń Slacka:",
      error instanceof Error ? error.name : "UnknownError",
    );
  }

  return {
    organizationsProcessed,
    organizationsFailed,
    sent: counters.sent,
    rescheduled: counters.rescheduled,
    failed: counters.failed,
    paused: counters.paused,
    installationsRemoved: counters.installationsRemoved,
    cleanedOutbox,
    cleanedDeliveries,
  };
}

/** Zarządca cyklicznego zadania w tle kolejki Slacka z ochroną przed nakładającymi się przebiegami. */
export function createSlackOutboxJobRunner(options: CreateSlackOutboxJobRunnerOptions = {}): SlackOutboxJobRunner {
  const intervalMs = options.intervalMs ?? config.slackOutboxIntervalMs;
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.error(
        "[kivotasks.slack.outbox] Nieoczekiwany błąd zadania w tle:",
        error instanceof Error ? error.name : "UnknownError",
      );
    });

  let inFlight: Promise<SlackOutboxJobRunSummary> | null = null;

  function runOnce(override?: RunSlackOutboxJobOnceOptions): Promise<SlackOutboxJobRunSummary> {
    if (inFlight) return inFlight;

    const promise = runSlackOutboxJobOnce({
      db: override?.db ?? options.db,
      now: override?.now ?? options.now?.() ?? new Date(),
      ...(override?.organizationIds !== undefined ? { organizationIds: override.organizationIds } : {}),
    }).finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });

    inFlight = promise;
    return promise;
  }

  function start(): () => void {
    if (intervalMs <= 0) {
      return () => {};
    }

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (stopped) return;
      timer = setTimeout(() => {
        timer = null;
        if (stopped) return;
        void runOnce()
          .catch(onError)
          .finally(() => {
            scheduleNext();
          });
      }, intervalMs);
      timer.unref?.();
    };

    scheduleNext();

    return () => {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
  }

  return { runOnce, start };
}

const processGlobal = globalThis as typeof globalThis & { __kivotasksStopSlackOutboxJob?: (() => void) | null };

/** Uruchamia zadanie w tle kolejki Slacka raz na proces, gdy Slack jest skonfigurowany i interwał > 0. */
export function startSlackOutboxJob(options: CreateSlackOutboxJobRunnerOptions = {}): () => void {
  if (processGlobal.__kivotasksStopSlackOutboxJob) {
    return processGlobal.__kivotasksStopSlackOutboxJob;
  }

  if (!config.slackConfigured) {
    return () => {};
  }

  const intervalMs = options.intervalMs ?? config.slackOutboxIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  const runner = createSlackOutboxJobRunner({ ...options, intervalMs });
  const stop = runner.start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__kivotasksStopSlackOutboxJob === wrappedStop) {
      processGlobal.__kivotasksStopSlackOutboxJob = null;
    }
  };
  processGlobal.__kivotasksStopSlackOutboxJob = wrappedStop;
  return wrappedStop;
}
