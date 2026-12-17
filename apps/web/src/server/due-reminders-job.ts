import "server-only";
import { setTransactionOrganization, uuidv7, type PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { addCalendarDays } from "./cycle-helpers";
import { getDb } from "./db";
import { computeDueReminders, type DueReminderCandidate } from "./due-reminders-helpers";
import { requestInboxEmailDelivery } from "./inbox-email-job";
import { resolveSlaClock } from "./sla-clock";
import { toWallClock } from "./sla-helpers";

/**
 * Zadanie w tle przypomnień o terminach zadań (K-14): dla każdej firmy strefa czasowa i dni wolne z Core (ten sam
 * zegar co SLA, przy braku Core same weekendy), otwarte zadania z osobą przypisaną i terminem w oknie wokół dzisiaj,
 * a należne przypomnienia (`computeDueReminders`) trafiają do skrzynki jako wpisy systemowe `DUE_SOON` i `OVERDUE`.
 * Unikalny indeks częściowy daje jedno przypomnienie na zadanie, osobę, rodzaj i termin (`ON CONFLICT DO NOTHING`),
 * a wyzwalacz w bazie dodaje e-mail do kolejki. Bez zadań zakończonych, anulowanych, w triage, w archiwum, usuniętych
 * i w zarchiwizowanych zespołach.
 */

/** Okno terminów sprawdzanych w jednym przebiegu (dni kalendarzowe wokół dzisiaj w strefie firmy). */
export const DUE_REMINDERS_LOOKBACK_DAYS = 21;
export const DUE_REMINDERS_LOOKAHEAD_DAYS = 10;

interface RawCandidateRow {
  issueId: string;
  assigneeAccountId: string;
  dueDate: string;
}

export interface RunDueRemindersJobOnceOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  /** Ogranicza przebieg do tych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
}

export interface DueRemindersJobRunSummary {
  readonly organizationsProcessed: number;
  readonly organizationsFailed: number;
  readonly remindersCreated: number;
}

/** Tworzy należne przypomnienia jednej firmy; zwraca liczbę nowych wpisów w skrzynce. */
export async function createOrganizationDueReminders(params: {
  readonly organizationId: string;
  readonly now: Date;
  readonly db?: PrismaClient;
}): Promise<number> {
  const db = params.db ?? getDb();
  const clock = await resolveSlaClock(params.organizationId, params.now);
  const today = toWallClock(params.now, clock.timeZone).date;
  const from = addCalendarDays(today, -DUE_REMINDERS_LOOKBACK_DAYS);
  const to = addCalendarDays(today, DUE_REMINDERS_LOOKAHEAD_DAYS);

  return db.$transaction(async (tx) => {
    await setTransactionOrganization(tx, params.organizationId);
    const candidates = await tx.$queryRaw<RawCandidateRow[]>`
      SELECT i."id"::text AS "issueId",
             i."assignee_account_id"::text AS "assigneeAccountId",
             to_char(i."due_date", 'YYYY-MM-DD') AS "dueDate"
      FROM "public"."issues" i
      JOIN "public"."workflow_states" s ON s."organization_id" = i."organization_id" AND s."id" = i."state_id"
      JOIN "public"."teams" t ON t."organization_id" = i."organization_id" AND t."id" = i."team_id"
      WHERE i."due_date" BETWEEN ${from}::date AND ${to}::date
        AND i."assignee_account_id" IS NOT NULL
        AND i."deleted_at" IS NULL
        AND i."archived_at" IS NULL
        AND t."archived_at" IS NULL
        AND s."category" NOT IN (
          'COMPLETED'::"public"."WorkflowStateCategory",
          'CANCELED'::"public"."WorkflowStateCategory",
          'TRIAGE'::"public"."WorkflowStateCategory"
        )
    `;
    const reminders = computeDueReminders(candidates satisfies DueReminderCandidate[], { now: params.now, clock });

    let created = 0;
    for (const reminder of reminders) {
      created += await tx.$executeRaw`
        INSERT INTO "public"."inbox_items"
          ("id", "organization_id", "recipient_account_id", "kind", "issue_id", "actor_account_id", "comment_id",
           "due_date", "created_at")
        VALUES (${uuidv7()}::uuid, ${params.organizationId}::uuid, ${reminder.recipientAccountId}::uuid,
                ${reminder.kind}::"public"."InboxItemKind", ${reminder.issueId}::uuid, NULL, NULL,
                ${reminder.dueDate}::date, ${params.now})
        ON CONFLICT ("organization_id", "issue_id", "recipient_account_id", "kind", "due_date")
          WHERE "due_date" IS NOT NULL
          DO NOTHING
      `;
    }
    return created;
  });
}

/** Jeden przebieg: firmy z `team_organizations` (bez RLS), każda w osobnej transakcji. */
export async function runDueRemindersJobOnce(
  options: RunDueRemindersJobOnceOptions = {},
): Promise<DueRemindersJobRunSummary> {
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
  let remindersCreated = 0;
  for (const { organizationId } of organizations) {
    try {
      const created = await createOrganizationDueReminders({ organizationId, now, db });
      remindersCreated += created;
      organizationsProcessed += 1;
      if (created > 0) requestInboxEmailDelivery(organizationId);
    } catch (error) {
      console.error(`[kivotasks.due-reminders] Błąd przypomnień o terminach firmy ${organizationId}:`, error);
      organizationsFailed += 1;
    }
  }
  return { organizationsProcessed, organizationsFailed, remindersCreated };
}

// Strażnik „jedno zadanie na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopDueRemindersJob?: (() => void) | null };

/** Uruchamia zadanie w tle przypomnień raz na proces, gdy `config.dueRemindersIntervalMs > 0`. */
export function startDueRemindersJob(): () => void {
  if (processGlobal.__kivotasksStopDueRemindersJob) return processGlobal.__kivotasksStopDueRemindersJob;
  const intervalMs = config.dueRemindersIntervalMs;
  if (intervalMs <= 0) return () => {};

  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped || running) return scheduleNext();
      running = true;
      void runDueRemindersJobOnce()
        .catch((error: unknown) => {
          console.error("[kivotasks.due-reminders] Nieoczekiwany błąd zadania w tle przypomnień:", error);
        })
        .finally(() => {
          running = false;
          scheduleNext();
        });
    }, intervalMs);
    timer.unref?.();
  };
  scheduleNext();

  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (processGlobal.__kivotasksStopDueRemindersJob === stop) processGlobal.__kivotasksStopDueRemindersJob = null;
  };
  processGlobal.__kivotasksStopDueRemindersJob = stop;
  return stop;
}
