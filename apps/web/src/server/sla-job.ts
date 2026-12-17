import "server-only";
import { setTransactionOrganization, type PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { getDb } from "./db";
import { requestInboxEmailDelivery } from "./inbox-email-job";
import { runSlaMaintenance } from "./sla-store-prisma";

export interface RunSlaJobOnceOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  /** Ogranicza przebieg do tych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
}

export interface SlaJobRunSummary {
  readonly organizationsProcessed: number;
  readonly organizationsFailed: number;
  readonly issuesWarned: number;
  readonly issuesBreached: number;
}

export interface SlaJobRunner {
  runOnce(options?: RunSlaJobOnceOptions): Promise<SlaJobRunSummary>;
  start(): () => void;
}

export interface CreateSlaJobRunnerOptions {
  readonly db?: PrismaClient;
  readonly intervalMs?: number;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

/**
 * Jeden przebieg zadania w tle SLA (etap 4e): firmy z `team_organizations` (bez RLS), a dla każdej osobna krótka
 * transakcja z RLS tej firmy (`runSlaMaintenance`), żeby błąd jednej firmy nie blokował innych.
 */
export async function runSlaJobOnce(options: RunSlaJobOnceOptions = {}): Promise<SlaJobRunSummary> {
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
  let issuesWarned = 0;
  let issuesBreached = 0;

  for (const { organizationId } of organizations) {
    try {
      const result = await db.$transaction(async (tx) => {
        await setTransactionOrganization(tx, organizationId);
        return runSlaMaintenance(tx, { organizationId, now });
      });
      issuesWarned += result.warned;
      issuesBreached += result.breached;
      organizationsProcessed += 1;
      // Ostrzeżenia i przekroczenia trafiły do skrzynki i kolejki e-maili (K-14)
      if (result.warned + result.breached > 0) requestInboxEmailDelivery(organizationId);
    } catch (error) {
      console.error(`[kivotasks.sla] Błąd SLA firmy ${organizationId}:`, error);
      organizationsFailed += 1;
    }
  }

  return { organizationsProcessed, organizationsFailed, issuesWarned, issuesBreached };
}

/**
 * Zarządca cyklicznego zadania w tle SLA z ochroną przed nakładającymi się przebiegami i pętlą `setTimeout`
 * z `unref()` (jak zadania cykli i archiwum).
 */
export function createSlaJobRunner(options: CreateSlaJobRunnerOptions = {}): SlaJobRunner {
  const intervalMs = options.intervalMs ?? config.slaIntervalMs;
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.error("[kivotasks.sla] Nieoczekiwany błąd zadania w tle SLA:", error);
    });

  let inFlight: Promise<SlaJobRunSummary> | null = null;

  function runOnce(override?: RunSlaJobOnceOptions): Promise<SlaJobRunSummary> {
    if (inFlight) return inFlight;

    const promise = runSlaJobOnce({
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
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopSlaJob?: (() => void) | null };

/** Uruchamia zadanie w tle SLA raz na proces, gdy `config.slaIntervalMs > 0`. Zwraca funkcję zatrzymującą. */
export function startSlaJob(options: CreateSlaJobRunnerOptions = {}): () => void {
  if (processGlobal.__kivotasksStopSlaJob) {
    return processGlobal.__kivotasksStopSlaJob;
  }

  const intervalMs = options.intervalMs ?? config.slaIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  const runner = createSlaJobRunner({ ...options, intervalMs });
  const stop = runner.start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__kivotasksStopSlaJob === wrappedStop) {
      processGlobal.__kivotasksStopSlaJob = null;
    }
  };
  processGlobal.__kivotasksStopSlaJob = wrappedStop;
  return wrappedStop;
}
