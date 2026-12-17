import "server-only";
import type { PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { getDb } from "./db";
import { getOrganizationTimeZone } from "./organization-time-zone";
import { flushTimeOutbox } from "./time-events";
import { autoStopTimersForOrganization } from "./time-store-prisma";

export interface RunTimerJobOnceOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  /** Ogranicza przebieg do tych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
}

export interface TimerJobRunSummary {
  readonly organizationsProcessed: number;
  readonly organizationsFailed: number;
  readonly timersStopped: number;
}

export interface TimerJobRunner {
  runOnce(options?: RunTimerJobOnceOptions): Promise<TimerJobRunSummary>;
  start(): () => void;
}

export interface CreateTimerJobRunnerOptions {
  readonly db?: PrismaClient;
  readonly intervalMs?: number;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

/**
 * Jeden przebieg zadania w tle liczników czasu pracy (K-09, ADR-0115): firmy z `team_organizations` (bez RLS), a w każdej
 * liczniki uruchomione co najmniej 12 h temu zatrzymane na `startedAt + 12 h` (osobne krótkie transakcje z RLS firmy),
 * wpis `TIMER_AUTO_STOPPED` w skrzynce osoby i wysyłka nowych dziennych sum do Core. Błąd jednej firmy nie blokuje innych.
 */
export async function runTimerJobOnce(options: RunTimerJobOnceOptions = {}): Promise<TimerJobRunSummary> {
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
  let timersStopped = 0;

  for (const { organizationId } of organizations) {
    try {
      const timeZone = await getOrganizationTimeZone({ organizationId, mode: "lenient", nowMs: now.getTime() });
      const stopped = await autoStopTimersForOrganization(db, { organizationId, now, timeZone });
      if (stopped > 0) {
        await flushTimeOutbox({ organizationId, ...(options.db ? { db: options.db } : {}) });
      }
      timersStopped += stopped;
      organizationsProcessed += 1;
    } catch (error) {
      console.error(`[kivotasks.timers] Błąd liczników czasu firmy ${organizationId}:`, error);
      organizationsFailed += 1;
    }
  }

  return { organizationsProcessed, organizationsFailed, timersStopped };
}

/**
 * Zarządca cyklicznego zadania w tle liczników czasu pracy z ochroną przed nakładającymi się przebiegami i pętlą `setTimeout`
 * z `unref()` (jak zadania cykli i archiwum).
 */
export function createTimerJobRunner(options: CreateTimerJobRunnerOptions = {}): TimerJobRunner {
  const intervalMs = options.intervalMs ?? config.timerIntervalMs;
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.error("[kivotasks.timers] Nieoczekiwany błąd zadania w tle liczników czasu:", error);
    });

  let inFlight: Promise<TimerJobRunSummary> | null = null;

  function runOnce(override?: RunTimerJobOnceOptions): Promise<TimerJobRunSummary> {
    if (inFlight) return inFlight;

    const promise = runTimerJobOnce({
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

// Strażnik „jedno zadanie na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopTimerJob?: (() => void) | null };

/** Uruchamia zadanie w tle liczników czasu pracy raz na proces, gdy `config.timerIntervalMs > 0`. Zwraca funkcję zatrzymującą. */
export function startTimerJob(options: CreateTimerJobRunnerOptions = {}): () => void {
  if (processGlobal.__kivotasksStopTimerJob) {
    return processGlobal.__kivotasksStopTimerJob;
  }

  const intervalMs = options.intervalMs ?? config.timerIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  const runner = createTimerJobRunner({ ...options, intervalMs });
  const stop = runner.start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__kivotasksStopTimerJob === wrappedStop) {
      processGlobal.__kivotasksStopTimerJob = null;
    }
  };
  processGlobal.__kivotasksStopTimerJob = wrappedStop;
  return wrappedStop;
}
