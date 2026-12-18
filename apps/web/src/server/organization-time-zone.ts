import "server-only";
import type { CoreClient } from "@monorise-team/sdk";
import { KIVOTASKS_PERMISSIONS } from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import { getMachineCoreClient } from "./core";

/** Domyślna strefa czasowa firmy przy niepoprawnej strefie z Core albo awarii w trybie łagodnym. */
export const DEFAULT_ORGANIZATION_TIME_ZONE = "Europe/Warsaw";

/** Czas ważności pamięci podręcznej strefy czasowej firmy (1 godzina). */
export const DEFAULT_ORGANIZATION_TIME_ZONE_CACHE_TTL_MS = 60 * 60_000;

/** Limit czasu pobrania danych firmy z Core, żeby zawieszony Core nie blokował tras ani zadań w tle (SLA, terminy). */
export const ORGANIZATION_TIME_ZONE_REQUEST_TIMEOUT_MS = 10_000;

export type OrganizationTimeZoneCoreClient = Pick<CoreClient, "getProductDirectoryOrganization">;

export type OrganizationTimeZoneMode = "strict" | "lenient";

export interface GetOrganizationTimeZoneParams {
  readonly organizationId: string;
  readonly mode: OrganizationTimeZoneMode;
  readonly core?: OrganizationTimeZoneCoreClient;
  readonly nowMs?: number;
}

export interface OrganizationTimeZoneCache {
  getTimeZone(params: GetOrganizationTimeZoneParams): Promise<string>;
  invalidate(organizationId?: string): void;
}

export interface CreateOrganizationTimeZoneCacheOptions {
  readonly ttlMs?: number;
  readonly core?: OrganizationTimeZoneCoreClient;
  readonly nowMs?: () => number;
}

interface CachedTimeZoneEntry {
  readonly fetchedAtMs: number;
  readonly timeZone: string;
}

/** Sprawdza, czy podana nazwa to poprawna strefa czasowa IANA obsługiwana przez `Intl.DateTimeFormat`. */
export function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (trimmed.length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/** Zwraca oczyszczoną strefę IANA albo domyślną `Europe/Warsaw`, gdy wartość jest pusta lub błędna. */
export function normalizeIanaTimeZone(raw: string | null | undefined): string {
  if (typeof raw !== "string") return DEFAULT_ORGANIZATION_TIME_ZONE;
  const trimmed = raw.trim();
  return isValidIanaTimeZone(trimmed) ? trimmed : DEFAULT_ORGANIZATION_TIME_ZONE;
}

/**
 * Zwraca datę kalendarzową `YYYY-MM-DD` dla podanej chwili w strefie czasowej IANA.
 * Niepoprawna strefa spada bezpiecznie na `Europe/Warsaw`.
 */
export function todayInTimeZone(now: Date, timeZone: string): string {
  const safeZone = normalizeIanaTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return `${year.padStart(4, "0")}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/**
 * Tworzy pamięć podręczną strefy czasowej firmy z MonoriseCore
 * (`GET /core/v1/products/kivotasks/directory/organization`, zakres `core:directory.read`).
 *
 * Błędy odczytu z Core nie są buforowane. W trybie `strict` błąd Core kończy się `ApiFailure(503)`,
 * a w trybie `lenient` zwraca wcześniej zapamiętaną strefę firmy albo `Europe/Warsaw`.
 */
export function createOrganizationTimeZoneCache(
  options: CreateOrganizationTimeZoneCacheOptions = {},
): OrganizationTimeZoneCache {
  const ttlMs = options.ttlMs ?? DEFAULT_ORGANIZATION_TIME_ZONE_CACHE_TTL_MS;
  const getNowMs = options.nowMs ?? (() => Date.now());
  const entries = new Map<string, CachedTimeZoneEntry>();
  let generation = 0;

  async function getTimeZone(params: GetOrganizationTimeZoneParams): Promise<string> {
    const nowMs = params.nowMs ?? getNowMs();
    const cached = entries.get(params.organizationId);
    if (cached && nowMs >= cached.fetchedAtMs && nowMs - cached.fetchedAtMs < ttlMs) {
      return cached.timeZone;
    }

    const requestGeneration = generation;
    const core = params.core ?? options.core ?? getMachineCoreClient();
    try {
      const organization = await core.getProductDirectoryOrganization({
        path: { productKey: KIVOTASKS_PERMISSIONS.product },
        query: { organizationId: params.organizationId },
        signal: AbortSignal.timeout(ORGANIZATION_TIME_ZONE_REQUEST_TIMEOUT_MS),
      });
      const resolved = normalizeIanaTimeZone(organization.timeZone);
      // Jeśli w trakcie żądania przyszło unieważnienie, nie zapisujemy potencjalnie nieaktualnej odpowiedzi.
      if (generation === requestGeneration) {
        entries.set(params.organizationId, { fetchedAtMs: nowMs, timeZone: resolved });
      }
      return resolved;
    } catch {
      if (params.mode === "lenient") {
        return cached?.timeZone ?? DEFAULT_ORGANIZATION_TIME_ZONE;
      }
      throw new ApiFailure(
        503,
        "INTERNAL_ERROR",
        "Nie udało się pobrać strefy czasowej firmy z MonoriseCore. Spróbuj ponownie za chwilę.",
      );
    }
  }

  function invalidate(organizationId?: string): void {
    generation += 1;
    if (organizationId === undefined) {
      entries.clear();
      return;
    }
    entries.delete(organizationId);
  }

  return { getTimeZone, invalidate };
}

/**
 * Wspólna instancja w procesie (Next.js ładuje `instrumentation.ts` i trasy API jako osobne kopie modułów).
 */
const processGlobal = globalThis as typeof globalThis & {
  __kivotasksOrganizationTimeZoneCache?: OrganizationTimeZoneCache;
  __kivotasksOrganizationTimeZoneTestCore?: OrganizationTimeZoneCoreClient | null;
  __kivotasksCyclesNowForTests?: (() => Date) | null;
};

const organizationTimeZoneCache = (processGlobal.__kivotasksOrganizationTimeZoneCache ??=
  createOrganizationTimeZoneCache());

/** Zwraca bieżącą chwilę zegara cykli (w testach sterowalną przez `setCyclesNowForTests`). */
export function getCyclesNow(): Date {
  return processGlobal.__kivotasksCyclesNowForTests ? processGlobal.__kivotasksCyclesNowForTests() : new Date();
}

/** Nadpisuje zegar używany przez serwis i trasy cykli (wyłącznie do testów). */
export function setCyclesNowForTests(nowFn: (() => Date) | null): void {
  processGlobal.__kivotasksCyclesNowForTests = nowFn;
}

/** Nadpisuje klienta Core dla odczytu strefy czasowej firmy (wyłącznie do testów). */
export function setOrganizationTimeZoneCoreForTests(core: OrganizationTimeZoneCoreClient | null): void {
  processGlobal.__kivotasksOrganizationTimeZoneTestCore = core;
}

/** Czyści pamięć podręczną strefy czasowej firmy (dla jednej firmy albo dla wszystkich). */
export function invalidateOrganizationTimeZoneCache(organizationId?: string): void {
  organizationTimeZoneCache.invalidate(organizationId);
}

/** Pobiera strefę czasową firmy z pamięci podręcznej albo z Core w wybranym trybie (`strict` / `lenient`). */
export function getOrganizationTimeZone(params: GetOrganizationTimeZoneParams): Promise<string> {
  const core = params.core ?? processGlobal.__kivotasksOrganizationTimeZoneTestCore ?? undefined;
  return organizationTimeZoneCache.getTimeZone({ ...params, core });
}

/** Wyznacza „dziś” (`YYYY-MM-DD`) w strefie czasowej firmy. */
export async function resolveOrganizationToday(
  organizationId: string,
  options: {
    readonly mode: OrganizationTimeZoneMode;
    readonly now?: Date;
    readonly core?: OrganizationTimeZoneCoreClient;
  },
): Promise<{ readonly today: string; readonly timeZone: string; readonly now: Date }> {
  const now = options.now ?? getCyclesNow();
  const timeZone = await getOrganizationTimeZone({
    organizationId,
    mode: options.mode,
    core: options.core,
    nowMs: now.getTime(),
  });
  return {
    today: todayInTimeZone(now, timeZone),
    timeZone,
    now,
  };
}
