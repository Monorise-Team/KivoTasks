import type { MemberAbsence } from "@kivotasks/contracts";

/** Liczba dni w przód od dziś, w ramach których pokazujemy nadchodzącą nieobecność pracownika. */
export const ABSENCE_UPCOMING_WINDOW_DAYS = 14;

/** Zwraca bieżącą datę kalendarzową w formacie `YYYY-MM-DD` (UTC). */
export function todayUtcDateOnly(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Dodaje wskazaną liczbę dni kalendarzowych (może być ujemna) do daty `YYYY-MM-DD`. */
export function addCalendarDays(dateYmd: string, days: number): string {
  const parsed = new Date(`${dateYmd}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new RangeError(`Niepoprawna data kalendarzowa: ${dateYmd}`);
  }
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/**
 * Sprawdza, czy nieobecność (zakres dat włącznie `YYYY-MM-DD`) obowiązuje dziś
 * albo zaczyna się w ciągu najbliższych `windowDays` dni (domyślnie 14).
 */
export function isAbsenceRelevant(
  absence: MemberAbsence,
  todayYmd: string,
  windowDays = ABSENCE_UPCOMING_WINDOW_DAYS,
): boolean {
  if (absence.endDate < absence.startDate) return false;
  if (absence.endDate < todayYmd) return false;
  const windowEndYmd = addCalendarDays(todayYmd, windowDays);
  return absence.startDate <= windowEndYmd;
}

/**
 * Wybiera jedną nieobecność do wyświetlenia przy osobie:
 * 1. bieżąca (`startDate <= today <= endDate`) ma pierwszeństwo przed nadchodzącą;
 *    przy kilku bieżących wygrywa ta o najpóźniejszej dacie końca (`endDate`),
 * 2. w przeciwnym razie najbliższa nadchodząca (najwcześniejsze `startDate`, przy remisie najpóźniejsze `endDate`),
 * 3. przeszłe oraz rozpoczynające się później niż za `windowDays` dni są pomijane (`null`).
 */
export function selectDisplayAbsence(
  absences: readonly MemberAbsence[],
  todayYmd: string,
  windowDays = ABSENCE_UPCOMING_WINDOW_DAYS,
): MemberAbsence | null {
  const relevant = absences.filter((item) => isAbsenceRelevant(item, todayYmd, windowDays));
  if (relevant.length === 0) return null;

  const current = relevant.filter((item) => item.startDate <= todayYmd && item.endDate >= todayYmd);
  if (current.length > 0) {
    current.sort((a, b) => {
      if (a.endDate !== b.endDate) return a.endDate > b.endDate ? -1 : 1;
      return a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0;
    });
    const best = current[0]!;
    return { startDate: best.startDate, endDate: best.endDate };
  }

  relevant.sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
    return a.endDate > b.endDate ? -1 : a.endDate < b.endDate ? 1 : 0;
  });
  const soonest = relevant[0]!;
  return { startDate: soonest.startDate, endDate: soonest.endDate };
}
