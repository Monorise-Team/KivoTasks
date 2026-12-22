import "server-only";
import { getCompanyCalendarDays } from "./company-calendar";
import { DEFAULT_ORGANIZATION_TIME_ZONE, getOrganizationTimeZone } from "./organization-time-zone";
import type { SlaClock } from "./sla-helpers";

/** Zegar bez świąt: same weekendy (gdy Core nie odda kalendarza firmy). */
export function weekendOnlySlaClock(timeZone: string = DEFAULT_ORGANIZATION_TIME_ZONE): SlaClock {
  return { timeZone, isDayOff: () => false };
}

type SlaClockProvider = (organizationId: string, startedAt: Date) => Promise<SlaClock>;

const processGlobal = globalThis as typeof globalThis & { __kivotasksSlaClockTestProvider?: SlaClockProvider | null };

/** Testy: własny zegar SLA zamiast strefy i kalendarza z Core (`null` przywraca Core). */
export function setSlaClockProviderForTests(provider: SlaClockProvider | null): void {
  processGlobal.__kivotasksSlaClockTestProvider = provider;
}

export interface ResolveCompanyClockOptions {
  /** Chwila przekazywana do haka testowego `setSlaClockProviderForTests`. */
  readonly referenceInstant?: Date;
  /** Prefiks logu przy awarii kalendarza Core. */
  readonly logPrefix?: string;
  /** Opis obliczenia w komunikacie ostrzeżenia przy awarii kalendarza Core. */
  readonly warningContext?: string;
  /** Wstępnie pobrana strefa czasowa firmy (pozwala uniknąć ponownego zapytania). */
  readonly timeZone?: string;
}

/**
 * Zegar firmy dla wskazanych lat kalendarzowych (ADR-0107): strefa czasowa firmy i dni wolne z Core (pamięć
 * podręczna na godzinę). Lata spoza zakresu 2000..2100 oraz duplikaty są pomijane. Gdy Core nie odpowiada,
 * liczymy same weekendy i zapisujemy ostrzeżenie, aby zapis zadania nie zawiódł z powodu kalendarza.
 */
export async function resolveCompanyClock(
  organizationId: string,
  years: readonly number[],
  options: ResolveCompanyClockOptions = {},
): Promise<SlaClock> {
  const testProvider = processGlobal.__kivotasksSlaClockTestProvider;
  if (testProvider) {
    const fallbackYear = years[0] ?? new Date().getUTCFullYear();
    return testProvider(organizationId, options.referenceInstant ?? new Date(Date.UTC(fallbackYear, 0, 1)));
  }

  const timeZone = options.timeZone ?? (await getOrganizationTimeZone({ organizationId, mode: "lenient" }));
  const uniqueYears = [...new Set(years.filter((year) => Number.isInteger(year) && year >= 2000 && year <= 2100))];
  if (uniqueYears.length === 0) {
    return weekendOnlySlaClock(timeZone);
  }
  try {
    const lists = await Promise.all(uniqueYears.map((year) => getCompanyCalendarDays({ organizationId, year })));
    const daysOff = new Set(lists.flatMap((days) => days.map((day) => day.date)));
    return { timeZone, isDayOff: (dateYmd) => daysOff.has(dateYmd) };
  } catch (error) {
    const prefix = options.logPrefix ?? "[kivotasks.sla]";
    const context = options.warningContext ?? "termin SLA liczony bez świąt";
    console.warn(`${prefix} Brak kalendarza dni wolnych firmy ${organizationId}; ${context}:`, error);
    return weekendOnlySlaClock(timeZone);
  }
}

/**
 * Zegar SLA firmy dla terminu liczonego od `startedAt`: strefa czasowa firmy i dni wolne z Core (ADR-0107) za rok
 * startu i następny (60 dni roboczych mieści się w dwóch latach). Obie wartości są w pamięci podręcznej na godzinę.
 * Gdy Core nie odpowiada, liczymy same weekendy i zapisujemy ostrzeżenie: zapis zadania nie może się nie udać
 * z powodu kalendarza.
 */
export async function resolveSlaClock(organizationId: string, startedAt: Date): Promise<SlaClock> {
  const testProvider = processGlobal.__kivotasksSlaClockTestProvider;
  if (testProvider) return testProvider(organizationId, startedAt);

  const timeZone = await getOrganizationTimeZone({ organizationId, mode: "lenient" });
  const year = Number(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric" }).format(startedAt));
  return resolveCompanyClock(organizationId, [year, year + 1], {
    referenceInstant: startedAt,
    timeZone,
    logPrefix: "[kivotasks.sla]",
    warningContext: "termin SLA liczony bez świąt",
  });
}

/**
 * Zegar firmy do przeliczania terminów podzadań szablonu względem `referenceDate` (`YYYY-MM-DD`).
 * Obejmuje rok poprzedni, bieżący i następny, bo przesunięcie `-60` dni roboczych od stycznia wypada w grudniu
 * poprzedniego roku, a `+60` dni roboczych od grudnia wypada w roku następnym.
 */
export async function resolveTemplateClock(organizationId: string, referenceDate: string): Promise<SlaClock> {
  const year = Number(referenceDate.slice(0, 4));
  const referenceInstant = new Date(`${referenceDate}T00:00:00.000Z`);
  return resolveCompanyClock(organizationId, [year - 1, year, year + 1], {
    referenceInstant,
    logPrefix: "[kivotasks.templates]",
    warningContext: "terminy podzadań liczone bez świąt",
  });
}
