import "server-only";
import { setTransactionOrganization, type PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { getDb } from "./db";
import { runTeamArchiveMaintenance } from "./issue-archive-store-prisma";

export interface RunArchiveJobOnceOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  /** Ogranicza przebieg do tych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
}

export interface ArchiveJobRunSummary {
  readonly organizationsProcessed: number;
  readonly organizationsSkipped: number;
  readonly teamsProcessed: number;
  readonly teamsFailed: number;
  readonly issuesArchived: number;
  readonly issuesClosed: number;
}

export interface ArchiveJobRunner {
  runOnce(options?: RunArchiveJobOnceOptions): Promise<ArchiveJobRunSummary>;
  start(): () => void;
}

export interface CreateArchiveJobRunnerOptions {
  readonly db?: PrismaClient;
  readonly intervalMs?: number;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

interface TeamArchiveRow {
  readonly id: string;
  readonly autoArchiveMonths: number;
  readonly autoCloseMonths: number | null;
}

/**
 * Wykonuje jeden przebieg zadania w tle archiwum (etap 4b-1):
 * - odczytuje identyfikatory firm z `team_organizations` (bez RLS),
 * - pod RLS danej firmy pobiera jej aktywne zespoły z ustawieniami archiwum,
 * - dla każdego zespołu uruchamia `runTeamArchiveMaintenance` w osobnej krótkiej transakcji, aby błąd jednego
 *   zespołu nie blokował innych; najwyżej `ARCHIVE_JOB_BATCH_LIMIT` zadań zespołu na przebieg.
 */
export async function runArchiveJobOnce(options: RunArchiveJobOnceOptions = {}): Promise<ArchiveJobRunSummary> {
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
  let organizationsSkipped = 0;
  let teamsProcessed = 0;
  let teamsFailed = 0;
  let issuesArchived = 0;
  let issuesClosed = 0;

  for (const { organizationId } of organizations) {
    let teams: TeamArchiveRow[];
    try {
      teams = await db.$transaction(async (tx) => {
        await setTransactionOrganization(tx, organizationId);
        return tx.team.findMany({
          where: { archivedAt: null },
          select: { id: true, autoArchiveMonths: true, autoCloseMonths: true },
          orderBy: { id: "asc" },
        });
      });
    } catch (error) {
      console.error(`[kivotasks.archive] Nie udało się pobrać zespołów firmy ${organizationId}:`, error);
      organizationsSkipped += 1;
      continue;
    }

    for (const team of teams) {
      try {
        const result = await db.$transaction(async (tx) => {
          await setTransactionOrganization(tx, organizationId);
          return runTeamArchiveMaintenance(tx, {
            organizationId,
            teamId: team.id,
            autoArchiveMonths: team.autoArchiveMonths,
            autoCloseMonths: team.autoCloseMonths,
            now,
          });
        });
        if (result.closeSkipped) {
          console.warn(
            `[kivotasks.archive] Zespół ${team.id} (firma ${organizationId}) nie ma statusu anulowania; pominięto samoczynne anulowanie`,
          );
        }
        issuesArchived += result.archived;
        issuesClosed += result.closed;
        teamsProcessed += 1;
      } catch (error) {
        console.error(`[kivotasks.archive] Błąd archiwum zespołu ${team.id} (firma ${organizationId}):`, error);
        teamsFailed += 1;
      }
    }

    organizationsProcessed += 1;
  }

  return { organizationsProcessed, organizationsSkipped, teamsProcessed, teamsFailed, issuesArchived, issuesClosed };
}

/**
 * Tworzy zarządcę cyklicznego zadania w tle archiwum z ochroną przed nakładającymi się przebiegami
 * oraz pętlą `setTimeout` z `unref()`, aby nie blokować zamykania procesu Node.js (jak zadanie cykli).
 */
export function createArchiveJobRunner(options: CreateArchiveJobRunnerOptions = {}): ArchiveJobRunner {
  const intervalMs = options.intervalMs ?? config.archiveIntervalMs;
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.error("[kivotasks.archive] Nieoczekiwany błąd zadania w tle archiwum:", error);
    });

  let inFlight: Promise<ArchiveJobRunSummary> | null = null;

  function runOnce(override?: RunArchiveJobOnceOptions): Promise<ArchiveJobRunSummary> {
    if (inFlight) return inFlight;

    const promise = runArchiveJobOnce({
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
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopArchiveJob?: (() => void) | null };

/**
 * Uruchamia zadanie w tle archiwum raz na proces, gdy `config.archiveIntervalMs > 0`.
 * Zwraca funkcję zatrzymującą zadanie.
 */
export function startArchiveJob(options: CreateArchiveJobRunnerOptions = {}): () => void {
  if (processGlobal.__kivotasksStopArchiveJob) {
    return processGlobal.__kivotasksStopArchiveJob;
  }

  const intervalMs = options.intervalMs ?? config.archiveIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  const runner = createArchiveJobRunner({ ...options, intervalMs });
  const stop = runner.start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__kivotasksStopArchiveJob === wrappedStop) {
      processGlobal.__kivotasksStopArchiveJob = null;
    }
  };
  processGlobal.__kivotasksStopArchiveJob = wrappedStop;
  return wrappedStop;
}
