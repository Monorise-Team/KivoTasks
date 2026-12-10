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
  try {
    const [current, next] = await Promise.all([
      getCompanyCalendarDays({ organizationId, year }),
      getCompanyCalendarDays({ organizationId, year: year + 1 }),
    ]);
    const daysOff = new Set([...current, ...next].map((day) => day.date));
    return { timeZone, isDayOff: (dateYmd) => daysOff.has(dateYmd) };
  } catch (error) {
    console.warn(
      `[kivotasks.sla] Brak kalendarza dni wolnych firmy ${organizationId}; termin SLA liczony bez świąt:`,
      error,
    );
    return weekendOnlySlaClock(timeZone);
  }
}
