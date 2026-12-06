import "server-only";
import { setTransactionOrganization, type PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { syncTeamCycles } from "./cycles-store-prisma";
import { getDb } from "./db";
import { getCyclesNow, resolveOrganizationToday, type OrganizationTimeZoneCoreClient } from "./organization-time-zone";

export interface RunCyclesJobOnceOptions {
  readonly db?: PrismaClient;
  readonly now?: Date;
  readonly core?: OrganizationTimeZoneCoreClient;
  /** Ogranicza przebieg do tych firm (testy, ręczne uruchomienie). */
  readonly organizationIds?: readonly string[];
}

export interface CyclesJobRunSummary {
  readonly organizationsProcessed: number;
  readonly organizationsSkipped: number;
  readonly teamsSynced: number;
  readonly teamsFailed: number;
}

export interface CyclesJobRunner {
  runOnce(options?: RunCyclesJobOnceOptions): Promise<CyclesJobRunSummary>;
  start(): () => void;
}

export interface CreateCyclesJobRunnerOptions {
  readonly db?: PrismaClient;
  readonly core?: OrganizationTimeZoneCoreClient;
  readonly intervalMs?: number;
  readonly now?: () => Date;
  readonly onError?: (error: unknown) => void;
}

/**
 * Wykonuje jeden przebieg zadania w tle cykli:
 * - odczytuje identyfikatory firm z `cycle_organizations` (bez RLS),
 * - dla każdej firmy wyznacza „dziś” w trybie ścisłym z Core (przy awarii loguje ostrzeżenie i pomija firmę),
 * - pod kontekstem RLS danej firmy pobiera jej aktywne zespoły z `cyclesEnabled = true`,
 * - dla każdego zespołu uruchamia `syncTeamCycles` w osobnej transakcji, aby błąd jednego zespołu nie blokował innych.
 */
export async function runCyclesJobOnce(options: RunCyclesJobOnceOptions = {}): Promise<CyclesJobRunSummary> {
  const db = options.db ?? getDb();
  const now = options.now ?? getCyclesNow();

  const organizations = await db.cycleOrganization.findMany({
    ...(options.organizationIds !== undefined
      ? { where: { organizationId: { in: [...options.organizationIds] } } }
      : {}),
    select: { organizationId: true },
    orderBy: { organizationId: "asc" },
  });

  let organizationsProcessed = 0;
  let organizationsSkipped = 0;
  let teamsSynced = 0;
  let teamsFailed = 0;

  for (const { organizationId } of organizations) {
    let today: string;
    try {
      const resolved = await resolveOrganizationToday(organizationId, {
        mode: "strict",
        now,
        core: options.core,
      });
      today = resolved.today;
    } catch (error) {
      console.warn(
        `[kivotasks.cycles] Pominięto firmę ${organizationId}: nie udało się pobrać strefy czasowej z MonoriseCore`,
        error instanceof Error ? error.message : error,
      );
      organizationsSkipped += 1;
      continue;
    }

    let teamIds: string[];
    try {
      teamIds = await db.$transaction(async (tx) => {
        await setTransactionOrganization(tx, organizationId);
        const rows = await tx.team.findMany({
          where: { cyclesEnabled: true, archivedAt: null },
          select: { id: true },
          orderBy: { id: "asc" },
        });
        return rows.map((row) => row.id);
      });
    } catch (error) {
      console.error(`[kivotasks.cycles] Nie udało się pobrać zespołów firmy ${organizationId}:`, error);
      organizationsSkipped += 1;
      continue;
    }

    for (const teamId of teamIds) {
      try {
        await db.$transaction(async (tx) => {
          await setTransactionOrganization(tx, organizationId);
          await syncTeamCycles(tx, { organizationId, teamId, today, now });
        });
        teamsSynced += 1;
      } catch (error) {
        console.error(
          `[kivotasks.cycles] Błąd synchronizacji cykli zespołu ${teamId} (firma ${organizationId}):`,
          error,
        );
        teamsFailed += 1;
      }
    }

    organizationsProcessed += 1;
  }

  return { organizationsProcessed, organizationsSkipped, teamsSynced, teamsFailed };
}

/**
 * Tworzy zarządcę cyklicznego zadania w tle dla cykli zespołów z ochroną przed nakładającymi się przebiegami
 * (in-flight guard) oraz pętlą `setTimeout` z `unref()`, aby nie blokować zamykania procesu Node.js.
 */
export function createCyclesJobRunner(options: CreateCyclesJobRunnerOptions = {}): CyclesJobRunner {
  const intervalMs = options.intervalMs ?? config.cyclesIntervalMs;
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.error("[kivotasks.cycles] Nieoczekiwany błąd zadania w tle cykli:", error);
    });

  let inFlight: Promise<CyclesJobRunSummary> | null = null;

  function runOnce(override?: RunCyclesJobOnceOptions): Promise<CyclesJobRunSummary> {
    if (inFlight) return inFlight;

    const now = override?.now ?? options.now?.() ?? getCyclesNow();
    const promise = runCyclesJobOnce({
      db: override?.db ?? options.db,
      core: override?.core ?? options.core,
      now,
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
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopCyclesJob?: (() => void) | null };

/**
 * Uruchamia zadanie w tle synchronizacji cykli raz na proces, gdy `config.cyclesIntervalMs > 0`.
 * Zwraca funkcję zatrzymującą zadanie.
 */
export function startCyclesJob(options: CreateCyclesJobRunnerOptions = {}): () => void {
  if (processGlobal.__kivotasksStopCyclesJob) {
    return processGlobal.__kivotasksStopCyclesJob;
  }

  const intervalMs = options.intervalMs ?? config.cyclesIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  const runner = createCyclesJobRunner({ ...options, intervalMs });
  const stop = runner.start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__kivotasksStopCyclesJob === wrappedStop) {
      processGlobal.__kivotasksStopCyclesJob = null;
    }
  };
  processGlobal.__kivotasksStopCyclesJob = wrappedStop;
  return wrappedStop;
}
