import "server-only";
import type { CoreClient } from "@monorise-team/sdk";
import { KIVOTASKS_PERMISSIONS, type CompanyDayOff } from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import { getMachineCoreClient } from "./core";

/**
 * Domyślny czas ważności pamięci podręcznej kalendarza dni wolnych firmy (1 godzina).
 * Zmiana kalendarza w Core emituje zdarzenie `organization.calendar.updated`, które
 * unieważnia wpis od razu przed upływem TTL (ADR-0107).
 */
export const DEFAULT_COMPANY_CALENDAR_CACHE_TTL_MS = 60 * 60_000;

/** Limit czasu pobrania kalendarza z Core, żeby zawieszony Core nie blokował tras ani zadań w tle (SLA, terminy). */
export const COMPANY_CALENDAR_REQUEST_TIMEOUT_MS = 10_000;

export type CompanyCalendarCoreClient = Pick<CoreClient, "getProductDirectoryCalendar">;

export interface CompanyCalendarCacheFilter {
  readonly organizationId?: string;
  readonly year?: number;
}

export interface GetCompanyCalendarDaysParams {
  readonly organizationId: string;
  readonly year: number;
  readonly core?: CompanyCalendarCoreClient;
  readonly nowMs?: number;
}

export interface CompanyCalendarCache {
  getCalendarDays(params: GetCompanyCalendarDaysParams): Promise<readonly CompanyDayOff[]>;
  invalidate(filter?: CompanyCalendarCacheFilter): void;
}

export interface CreateCompanyCalendarCacheOptions {
  readonly ttlMs?: number;
  readonly core?: CompanyCalendarCoreClient;
  readonly nowMs?: () => number;
}

interface CachedCalendarEntry {
  readonly fetchedAtMs: number;
  readonly days: readonly CompanyDayOff[];
}

function cacheKey(organizationId: string, year: number): string {
  return `${organizationId}:${year}`;
}

/**
 * Tworzy pamięć podręczną kalendarza dni wolnych firmy z MonoriseCore
 * (`GET /core/v1/products/kivotasks/directory/calendar`, zakres `core:directory.read`, ADR-0107).
 *
 * Przechowuje posortowaną listę dni (`date`, `kind`, `name`) dla `STATUTORY` i `COMPANY_DAY_OFF`
 * per `(organizationId, year)` przez `ttlMs` oraz umożliwia natychmiastowe unieważnienie po zdarzeniu
 * `organization.calendar.updated`. Błędy odczytu z Core nie są buforowane.
 */
export function createCompanyCalendarCache(options: CreateCompanyCalendarCacheOptions = {}): CompanyCalendarCache {
  const ttlMs = options.ttlMs ?? DEFAULT_COMPANY_CALENDAR_CACHE_TTL_MS;
  const getNowMs = options.nowMs ?? (() => Date.now());
  const entries = new Map<string, CachedCalendarEntry>();
  let generation = 0;

  async function getCalendarDays(params: GetCompanyCalendarDaysParams): Promise<readonly CompanyDayOff[]> {
    const key = cacheKey(params.organizationId, params.year);
    const nowMs = params.nowMs ?? getNowMs();
    const cached = entries.get(key);
    if (cached && nowMs >= cached.fetchedAtMs && nowMs - cached.fetchedAtMs < ttlMs) {
      return cached.days;
    }

    const requestGeneration = generation;
    const core = params.core ?? options.core ?? getMachineCoreClient();
    const calendar = await core.getProductDirectoryCalendar({
      path: { productKey: KIVOTASKS_PERMISSIONS.product },
      query: { organizationId: params.organizationId, year: params.year },
      signal: AbortSignal.timeout(COMPANY_CALENDAR_REQUEST_TIMEOUT_MS),
    });

    const days: CompanyDayOff[] = [];
    for (const day of calendar.days) {
      if (day.kind === "STATUTORY" || day.kind === "COMPANY_DAY_OFF") {
        days.push({ date: day.date, kind: day.kind, name: day.name });
      }
    }
    days.sort((a, b) => a.date.localeCompare(b.date));

    // Jeśli w trakcie żądania przyszło unieważnienie, nie zapisujemy potencjalnie nieaktualnej odpowiedzi.
    if (generation === requestGeneration) {
      entries.set(key, { fetchedAtMs: nowMs, days });
    }
    return days;
  }

  function invalidate(filter?: CompanyCalendarCacheFilter): void {
    generation += 1;
    if (!filter || (filter.organizationId === undefined && filter.year === undefined)) {
      entries.clear();
      return;
    }
    if (filter.organizationId !== undefined && filter.year !== undefined) {
      entries.delete(cacheKey(filter.organizationId, filter.year));
      return;
    }
    if (filter.organizationId !== undefined) {
      const prefix = `${filter.organizationId}:`;
      for (const key of entries.keys()) {
        if (key.startsWith(prefix)) {
          entries.delete(key);
        }
      }
      return;
    }
    const suffix = `:${filter.year}`;
    for (const key of entries.keys()) {
      if (key.endsWith(suffix)) {
        entries.delete(key);
      }
    }
  }

  return { getCalendarDays, invalidate };
}

/**
 * Jedna pamięć na proces. Next.js wczytuje `instrumentation.ts` (kanał zdarzeń) oraz trasy API
 * jako osobne kopie modułów, więc współdzielona instancja w `globalThis` gwarantuje, że
 * `organization.calendar.updated` unieważnia tę samą pamięć, z której korzystają trasy API.
 */
const processGlobal = globalThis as typeof globalThis & { __kivotasksCompanyCalendarCache?: CompanyCalendarCache };
const companyCalendarCache = (processGlobal.__kivotasksCompanyCalendarCache ??= createCompanyCalendarCache());

/** Zwraca współdzieloną w procesie pamięć podręczną kalendarza dni wolnych firmy. */
export function getCompanyCalendarCache(): CompanyCalendarCache {
  return companyCalendarCache;
}

/** Pobiera posortowaną listę dni wolnych firmy (`STATUTORY` i `COMPANY_DAY_OFF`) dla firmy i roku. */
export function getCompanyCalendarDays(params: GetCompanyCalendarDaysParams): Promise<readonly CompanyDayOff[]> {
  return companyCalendarCache.getCalendarDays(params);
}

/**
 * Dni wolne firmy w roku z nazwami (ADR-0107). Gdy kalendarza nie da się pobrać z Core,
 * odpowiada `503 INTERNAL_ERROR`.
 */
export async function requireCompanyCalendarDays(
  organizationId: string,
  year: number,
): Promise<readonly CompanyDayOff[]> {
  try {
    return await companyCalendarCache.getCalendarDays({ organizationId, year });
  } catch {
    throw new ApiFailure(
      503,
      "INTERNAL_ERROR",
      "Nie udało się pobrać kalendarza dni wolnych firmy. Spróbuj ponownie za chwilę.",
    );
  }
}

/** Czyści pamięć podręczną kalendarza dni wolnych (całą, dla firmy albo dla pary firma+rok). */
export function invalidateCompanyCalendarCache(filter?: CompanyCalendarCacheFilter): void {
  companyCalendarCache.invalidate(filter);
}
