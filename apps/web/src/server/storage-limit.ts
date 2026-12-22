import "server-only";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { setTransactionOrganization } from "@kivotasks/db";
import { createStorageLimit, type StorageAllowance, type StorageLimit } from "@monorise-team/sdk";
import { getUsageCoreClient } from "./core";
import { getDb } from "./db";

/**
 * Wspólny limit miejsca na pliki firmy (K-22, ADR-0121). Core zna limit firmy i sumę plików ze wszystkich aplikacji,
 * a KivoTasks zgłasza mu swoją sumę i w odpowiedzi dostaje, ile może zająć. Pamięć na minutę, odstępy między raportami
 * i zachowanie przy awarii Core (plik jest przyjmowany) są w `createStorageLimit` z `@monorise-team/sdk`.
 */

/** Suma aktywnych załączników firmy, liczona pod jej RLS (także poza żądaniem użytkownika, np. raz na dobę). */
async function measureAttachments(organizationId: string): Promise<number> {
  return getDb().$transaction(async (tx) => {
    await setTransactionOrganization(tx, organizationId);
    const rows = await tx.$queryRaw<{ usedBytes: bigint }[]>`
      SELECT COALESCE(SUM("size_bytes"), 0)::bigint AS "usedBytes"
      FROM "public"."issue_attachments"
      WHERE "organization_id" = ${organizationId}::uuid
        AND "deleted_at" IS NULL
    `;
    return Number(rows[0]?.usedBytes ?? 0n);
  });
}

// Jeden pomocnik na proces: osobne kopie modułów (trasy, instrumentacja, HMR) mają widzieć te same raporty i odstępy
const processGlobal = globalThis as typeof globalThis & { __kivotasksStorageLimit?: StorageLimit };

function getStorageLimit(): StorageLimit {
  processGlobal.__kivotasksStorageLimit ??= createStorageLimit({
    core: { reportProductUsage: (request) => getUsageCoreClient().reportProductUsage(request) },
    productKey: KIVOTASKS_PERMISSIONS.product,
    measure: measureAttachments,
    onError: (error, organizationId) => {
      console.warn(
        `[kivotasks.storage] Nie udało się zgłosić zużycia miejsca firmy ${organizationId} do MonoriseCore:`,
        error instanceof Error ? error.message : error,
      );
    },
  });
  return processGlobal.__kivotasksStorageLimit;
}

/** Ile miejsca mogą zająć załączniki firmy. `null`, gdy Core nie odpowiada: wtedy plik jest przyjmowany. */
export function getStorageAllowance(organizationId: string): Promise<StorageAllowance | null> {
  return getStorageLimit().allowance(organizationId);
}

/** Po dodaniu albo usunięciu załączników: zgłoszenie nowej sumy do Core w tle, najwyżej raz na minutę na firmę. */
export function reportStorageChange(organizationId: string): void {
  getStorageLimit().changed(organizationId);
}

/** Przelicza i zgłasza po kolei wskazane firmy (zadanie w tle raz na dobę). */
export function reportStorageUsage(organizationIds: Iterable<string>): Promise<void> {
  return getStorageLimit().reportAll(organizationIds);
}

/** Zapomina zapamiętany stan firm (testy). */
export function resetStorageLimitForTests(): void {
  processGlobal.__kivotasksStorageLimit = undefined;
}
