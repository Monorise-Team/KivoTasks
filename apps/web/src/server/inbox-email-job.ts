import "server-only";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import type { PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { getMachineCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";
import { tryResolveOrganizationMemberNames, UNKNOWN_PERSON_NAME } from "./core-directory";
import { getDb } from "./db";
import {
  buildInboxEmailIdempotencyKey,
  buildInboxEmailMessage,
  buildInboxPushBody,
  INBOX_EMAIL_CATEGORY_BY_KIND,
} from "./inbox-email-messages";
import {
  claimDueInboxEmails,
  cleanupOldInboxEmails,
  saveInboxEmailOutcomes,
  type ClaimedInboxEmail,
  type InboxEmailOutcome,
} from "./inbox-email-store-prisma";
import { buildIssueActionUrl, buildIssuePath } from "./notifications";

/**
 * Wysyłka e-maili i powiadomień na telefon o wpisach w skrzynce przez Core (K-14, ADR-0048, ADR-0124):
 * - wiersze kolejki `inbox_email_outbox` dodaje wyzwalacz w tej samej transakcji co wpis w skrzynce;
 * - serwis po zapisie od razu prosi o wysyłkę dla firmy (`requestInboxEmailDelivery`), a pętla w tle co kilka sekund
 *   ponawia resztę; obie drogi rezerwują wiersze `FOR UPDATE SKIP LOCKED` z dzierżawą;
 * - wywołanie Core działa poza transakcją bazy, z `Idempotency-Key` jednym na wpis, więc ponowienie nie zdubluje e-maila;
 * - błąd chwilowy (sieć, limit czasu, 401, 408, 429, 5xx) ponawiamy z wykładniczym opóźnieniem, a po 24 godzinach
 *   albo 30 próbach wiersz dostaje `FAILED`; błąd trwały (np. 403 bez dostępu firmy do produktu, 422) to od razu
 *   `FAILED`. Preferencję osoby i jej dostęp do produktu sprawdza Core (`SKIPPED` po stronie Core to dla nas wysyłka).
 */

// Paczka × limit czasu wywołania (25 × 5 s) mieści się w dzierżawie, więc wiersz nie wraca do kolejki w trakcie wysyłki
export const INBOX_EMAIL_BATCH_SIZE = 25;
export const INBOX_EMAIL_LEASE_MS = 5 * 60_000;
export const INBOX_EMAIL_MAX_ATTEMPTS = 30;
export const INBOX_EMAIL_MAX_AGE_MS = 24 * 60 * 60_000;
export const INBOX_EMAIL_BASE_BACKOFF_MS = 30_000;
export const INBOX_EMAIL_MAX_BACKOFF_MS = 60 * 60_000;
export const INBOX_EMAIL_TIMEOUT_MS = 5_000;

const RETRYABLE_CORE_STATUSES = new Set([401, 408, 429, 500, 502, 503, 504]);

/** Wykładnicze opóźnienie ponowienia: `30 s × 2^attempts`, najwyżej 1 godzina. */
export function computeInboxEmailBackoffMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(20, Math.trunc(attempts)));
  return Math.min(INBOX_EMAIL_MAX_BACKOFF_MS, INBOX_EMAIL_BASE_BACKOFF_MS * 2 ** exponent);
}

/** Krótki kod błędu do kolumny `last_error` (bez danych osobowych i tokenów). */
export function describeInboxEmailError(error: unknown): { code: string; retryable: boolean } {
  if (error instanceof CoreApiError) {
    return { code: `core_${error.status}`.slice(0, 100), retryable: RETRYABLE_CORE_STATUSES.has(error.status) };
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { code: "timeout", retryable: true };
  }
  if (error instanceof CoreMachineTokenError) {
    return { code: "machine_token", retryable: true };
  }
  return { code: "network", retryable: true };
}

export type InboxEmailCoreClient = Pick<CoreClient, "sendNotification">;

export interface DeliverInboxEmailsOptions {
  readonly organizationId: string;
  readonly db?: PrismaClient;
  readonly now?: Date;
  readonly core?: InboxEmailCoreClient;
  readonly appUrl?: string;
  readonly limit?: number;
}

export interface InboxEmailDeliverySummary {
  readonly sent: number;
  readonly rescheduled: number;
  readonly failed: number;
}

async function resolveActorNames(organizationId: string, rows: readonly ClaimedInboxEmail[]) {
  const actorIds = new Set(rows.map((row) => row.actorAccountId).filter((id): id is string => id !== null));
  if (actorIds.size === 0) return new Map<string, string>();
  try {
    return await tryResolveOrganizationMemberNames(organizationId, actorIds);
  } catch {
    // Brak katalogu Core: treść bez imienia osoby wykonującej
    return new Map<string, string>();
  }
}

/** Wysyła należne e-maile jednej firmy (jedna paczka). */
export async function deliverOrganizationInboxEmails(
  options: DeliverInboxEmailsOptions,
): Promise<InboxEmailDeliverySummary> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const organizationId = options.organizationId;

  const rows = await claimDueInboxEmails(
    organizationId,
    { limit: options.limit ?? INBOX_EMAIL_BATCH_SIZE, leaseMs: INBOX_EMAIL_LEASE_MS, now },
    db,
  );
  if (rows.length === 0) return { sent: 0, rescheduled: 0, failed: 0 };

  const core = options.core ?? getMachineCoreClient();
  const appUrl = options.appUrl ?? config.appUrl;
  const names = await resolveActorNames(organizationId, rows);
  const outcomes: InboxEmailOutcome[] = [];

  for (const row of rows) {
    const attempts = row.attempts + 1;
    if (!row.kind) {
      outcomes.push({ inboxItemId: row.inboxItemId, state: "FAILED", attempts, lastError: "unsupported_kind" });
      continue;
    }
    if (row.issueDeleted) {
      outcomes.push({ inboxItemId: row.inboxItemId, state: "FAILED", attempts, lastError: "issue_deleted" });
      continue;
    }
    if (row.commentDeleted) {
      outcomes.push({ inboxItemId: row.inboxItemId, state: "FAILED", attempts, lastError: "comment_deleted" });
      continue;
    }

    const actorName = row.actorAccountId ? (names.get(row.actorAccountId.toLowerCase()) ?? null) : null;
    const message = buildInboxEmailMessage({
      kind: row.kind,
      identifier: row.identifier,
      issueTitle: row.issueTitle,
      teamName: row.teamName,
      actorName: actorName === UNKNOWN_PERSON_NAME ? null : actorName,
      commentExcerpt: row.commentExcerpt,
      dueDate: row.dueDate,
    });
    const actionUrl = buildIssueActionUrl(appUrl, row.identifier);

    try {
      await core.sendNotification({
        path: { organizationId },
        body: {
          recipientAccountId: row.recipientAccountId,
          category: INBOX_EMAIL_CATEGORY_BY_KIND[row.kind],
          title: message.title,
          body: message.body,
          ...(actionUrl ? { actionUrl } : {}),
          // O tym, czy idzie e-mail, telefon, czy oba, decydują ustawienia osoby w Core
          push: { body: buildInboxPushBody(row.kind, row.identifier), path: buildIssuePath(row.identifier) },
        },
        headers: { "Idempotency-Key": buildInboxEmailIdempotencyKey(row.inboxItemId) },
        signal: AbortSignal.timeout(INBOX_EMAIL_TIMEOUT_MS),
      });
      outcomes.push({ inboxItemId: row.inboxItemId, state: "SENT", attempts });
    } catch (error) {
      const { code, retryable } = describeInboxEmailError(error);
      const tooOld = now.getTime() - row.createdAt.getTime() >= INBOX_EMAIL_MAX_AGE_MS;
      if (!retryable || tooOld || attempts >= INBOX_EMAIL_MAX_ATTEMPTS) {
        outcomes.push({ inboxItemId: row.inboxItemId, state: "FAILED", attempts, lastError: code });
      } else {
        outcomes.push({
          inboxItemId: row.inboxItemId,
          state: "PENDING",
          attempts,
          nextAttemptAt: new Date(now.getTime() + computeInboxEmailBackoffMs(row.attempts)),
          lastError: code,
        });
      }
    }
  }

  await saveInboxEmailOutcomes(organizationId, outcomes, now, db);
  return {
    sent: outcomes.filter((outcome) => outcome.state === "SENT").length,
    rescheduled: outcomes.filter((outcome) => outcome.state === "PENDING").length,
    failed: outcomes.filter((outcome) => outcome.state === "FAILED").length,
  };
}

export interface RunInboxEmailJobOnceOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  readonly core?: InboxEmailCoreClient;
  /** Ogranicza przebieg do tych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
}

export interface InboxEmailJobRunSummary extends InboxEmailDeliverySummary {
  readonly organizationsProcessed: number;
  readonly organizationsFailed: number;
  readonly cleaned: number;
}

/**
 * Jeden przebieg pętli w tle: firmy z `team_organizations` (bez RLS), dla każdej paczka wysyłki i sprzątanie starych
 * wierszy w osobnych krótkich transakcjach, żeby błąd jednej firmy nie blokował innych.
 */
export async function runInboxEmailJobOnce(
  options: RunInboxEmailJobOnceOptions = {},
): Promise<InboxEmailJobRunSummary> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const organizations = await db.teamOrganization.findMany({
    ...(options.organizationIds !== undefined
      ? { where: { organizationId: { in: [...options.organizationIds] } } }
      : {}),
    select: { organizationId: true },
    orderBy: { organizationId: "asc" },
  });

  let organizationsProcessed = 0;
  let organizationsFailed = 0;
  let sent = 0;
  let rescheduled = 0;
  let failed = 0;
  let cleaned = 0;

  for (const { organizationId } of organizations) {
    try {
      const result = await deliverOrganizationInboxEmails({
        organizationId,
        db,
        now,
        ...(options.core ? { core: options.core } : {}),
      });
      sent += result.sent;
      rescheduled += result.rescheduled;
      failed += result.failed;
      cleaned += await cleanupOldInboxEmails(organizationId, now, db);
      organizationsProcessed += 1;
    } catch (error) {
      console.error(`[kivotasks.inbox-email] Błąd wysyłki e-maili firmy ${organizationId}:`, error);
      organizationsFailed += 1;
    }
  }

  return { organizationsProcessed, organizationsFailed, sent, rescheduled, failed, cleaned };
}

/**
 * Prosi o wysyłkę e-maili firmy zaraz po zapisie (bez czekania na pętlę w tle). Działa w tle i nigdy nie przerywa
 * żądania osoby. Wyłączona razem z pętlą, gdy `config.inboxEmailIntervalMs` to 0 (np. w testach).
 */
export function requestInboxEmailDelivery(organizationId: string): void {
  if (config.inboxEmailIntervalMs <= 0) return;
  void deliverOrganizationInboxEmails({ organizationId }).catch((error: unknown) => {
    console.error(`[kivotasks.inbox-email] Błąd wysyłki e-maili firmy ${organizationId} po zapisie:`, error);
  });
}

export interface InboxEmailJobRunner {
  runOnce(options?: RunInboxEmailJobOnceOptions): Promise<InboxEmailJobRunSummary>;
  start(): () => void;
}

/** Zarządca pętli w tle z ochroną przed nakładającymi się przebiegami (jak zadanie SLA i kolejka Slacka). */
export function createInboxEmailJobRunner(
  options: {
    readonly db?: PrismaClient;
    readonly intervalMs?: number;
    readonly onError?: (error: unknown) => void;
  } = {},
): InboxEmailJobRunner {
  const intervalMs = options.intervalMs ?? config.inboxEmailIntervalMs;
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.error("[kivotasks.inbox-email] Nieoczekiwany błąd zadania w tle e-maili:", error);
    });

  let inFlight: Promise<InboxEmailJobRunSummary> | null = null;

  function runOnce(override?: RunInboxEmailJobOnceOptions): Promise<InboxEmailJobRunSummary> {
    if (inFlight) return inFlight;
    const promise = runInboxEmailJobOnce({
      db: override?.db ?? options.db,
      now: override?.now ?? new Date(),
      ...(override?.core ? { core: override.core } : {}),
      ...(override?.organizationIds !== undefined ? { organizationIds: override.organizationIds } : {}),
    }).finally(() => {
      if (inFlight === promise) inFlight = null;
    });
    inFlight = promise;
    return promise;
  }

  function start(): () => void {
    if (intervalMs <= 0) return () => {};
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = () => {
      if (stopped) return;
      timer = setTimeout(() => {
        timer = null;
        if (stopped) return;
        void runOnce()
          .catch(onError)
          .finally(() => scheduleNext());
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

// Strażnik „jedno zadanie na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopInboxEmailJob?: (() => void) | null };

/** Uruchamia pętlę wysyłki e-maili raz na proces, gdy `config.inboxEmailIntervalMs > 0`. */
export function startInboxEmailJob(): () => void {
  if (processGlobal.__kivotasksStopInboxEmailJob) return processGlobal.__kivotasksStopInboxEmailJob;
  if (config.inboxEmailIntervalMs <= 0) return () => {};
  const stop = createInboxEmailJobRunner().start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__kivotasksStopInboxEmailJob === wrappedStop) processGlobal.__kivotasksStopInboxEmailJob = null;
  };
  processGlobal.__kivotasksStopInboxEmailJob = wrappedStop;
  return wrappedStop;
}
