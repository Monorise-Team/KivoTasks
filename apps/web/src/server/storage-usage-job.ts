import "server-only";
import type { PrismaClient } from "@kivotasks/db";
import { config } from "./config";
import { getDb } from "./db";
import { reportStorageUsage } from "./storage-limit";

/** Pierwsze przeliczenie minutę po starcie procesu, żeby proces uruchamiany częściej niż raz na dobę też je zrobił. */
const FIRST_RUN_DELAY_MS = 60_000;

/**
 * Przeliczenie zużycia miejsca raz na dobę (K-22, ADR-0121): wyrównuje raporty, które nie dotarły do Core, np. gdy
 * proces zamknięto przed wysłaniem. Firmy z `team_organizations` (bez RLS), suma każdej z nich pod jej RLS.
 */
export async function runStorageUsageJobOnce(
  options: { readonly db?: PrismaClient; readonly organizationIds?: readonly string[] } = {},
): Promise<void> {
  const organizations = await (options.db ?? getDb()).teamOrganization.findMany({
    ...(options.organizationIds !== undefined
      ? { where: { organizationId: { in: [...options.organizationIds] } } }
      : {}),
    select: { organizationId: true },
    orderBy: { organizationId: "asc" },
  });
  await reportStorageUsage(organizations.map((row) => row.organizationId));
}

// Strażnik „jedno zadanie na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __kivotasksStopStorageUsageJob?: (() => void) | null };

/** Uruchamia przeliczanie zużycia miejsca raz na proces, gdy `config.storageUsageIntervalMs > 0`. */
export function startStorageUsageJob(): () => void {
  if (processGlobal.__kivotasksStopStorageUsageJob) return processGlobal.__kivotasksStopStorageUsageJob;
  const intervalMs = config.storageUsageIntervalMs;
  if (intervalMs <= 0) return () => {};

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void runStorageUsageJobOnce()
        .catch((error: unknown) => {
          console.error("[kivotasks.storage] Nieoczekiwany błąd przeliczania zużycia miejsca:", error);
        })
        .finally(() => schedule(intervalMs));
    }, delayMs);
    timer.unref?.();
  };
  schedule(Math.min(FIRST_RUN_DELAY_MS, intervalMs));

  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (processGlobal.__kivotasksStopStorageUsageJob === stop) processGlobal.__kivotasksStopStorageUsageJob = null;
  };
  processGlobal.__kivotasksStopStorageUsageJob = stop;
  return stop;
}
