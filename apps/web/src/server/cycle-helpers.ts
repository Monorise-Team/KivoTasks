import type { CycleStatus, ProjectProgress } from "@kivotasks/contracts";
import { z } from "zod";
import { ApiFailure } from "./api";
import { computeProjectProgress, type ProjectIssueCounts } from "./project-helpers";

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;
const IsoDateTimeSchema = z.iso.datetime();

function parseUtcYmdParts(dateYmd: string): [number, number, number] {
  const match = DATE_ONLY_REGEX.exec(dateYmd);
  if (!match) {
    throw new Error(`Niepoprawna data kalendarzowa: ${dateYmd}`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function formatUtcYmd(ms: number): string {
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Dodaje liczbę dni kalendarzowych (dodatnią lub ujemną) do daty `YYYY-MM-DD`. */
export function addCalendarDays(dateYmd: string, days: number): string {
  const [year, month, day] = parseUtcYmdParts(dateYmd);
  return formatUtcYmd(Date.UTC(year, month - 1, day + days));
}

/** Zwraca dzień tygodnia ISO (1 = poniedziałek ... 7 = niedziela) dla daty `YYYY-MM-DD`. */
export function isoWeekdayOf(dateYmd: string): number {
  const [year, month, day] = parseUtcYmdParts(dateYmd);
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

/** Zwraca ostatni dzień o wskazanym dniu tygodnia ISO (1–7) nie późniejszy niż `dateYmd`. */
export function latestStartOnOrBefore(dateYmd: string, startWeekday: number): string {
  const currentWeekday = isoWeekdayOf(dateYmd);
  const delta = (currentWeekday - startWeekday + 7) % 7;
  return addCalendarDays(dateYmd, -delta);
}

/** Zwraca pierwszy dzień o wskazanym dniu tygodnia ISO (1–7) nie wcześniejszy niż `dateYmd`. */
export function firstStartOnOrAfter(dateYmd: string, startWeekday: number): string {
  const currentWeekday = isoWeekdayOf(dateYmd);
  const delta = (startWeekday - currentWeekday + 7) % 7;
  return addCalendarDays(dateYmd, delta);
}

/** Liczba dni w cyklu (`7 × durationWeeks`). */
export function cycleLengthDays(durationWeeks: number): number {
  return durationWeeks * 7;
}

/** Ostatni dzień cyklu włącznie (`startsOn + 7 × durationWeeks - 1`). */
export function computeCycleEndsOn(startsOn: string, durationWeeks: number): string {
  return addCalendarDays(startsOn, cycleLengthDays(durationWeeks) - 1);
}

export interface NextCycleRangeInput {
  /** Data końca ostatniego otwartego cyklu (`YYYY-MM-DD`), albo `null` gdy brak otwartych cykli. */
  readonly lastEndsOn: string | null;
  readonly today: string;
  readonly durationWeeks: number;
  readonly startWeekday: number;
}

export interface CycleDateRange {
  readonly startsOn: string;
  readonly endsOn: string;
}

/**
 * Wyznacza zakres dat kolejnego cyklu zespołu:
 * - bez otwartych cykli: zaczyna się w `latestStartOnOrBefore(today, startWeekday)` (od razu bieżący cykl),
 * - z istniejącym ostatnim cyklem: zaczyna się w `firstStartOnOrAfter(lastEndsOn + 1, startWeekday)`,
 * - jeśli taki kandydat zakończyłby się już przed `today` (pominięte okresy, gdy zadanie w tle nie działało),
 *   przeskakuje na `latestStartOnOrBefore(today, startWeekday)`, aby nie tworzyć pustych cykli w przeszłości.
 */
export function computeNextCycleRange(input: NextCycleRangeInput): CycleDateRange {
  if (input.lastEndsOn === null) {
    const startsOn = latestStartOnOrBefore(input.today, input.startWeekday);
    return { startsOn, endsOn: computeCycleEndsOn(startsOn, input.durationWeeks) };
  }

  const candidateStart = firstStartOnOrAfter(addCalendarDays(input.lastEndsOn, 1), input.startWeekday);
  const candidateEnd = computeCycleEndsOn(candidateStart, input.durationWeeks);
  if (candidateEnd < input.today) {
    const startsOn = latestStartOnOrBefore(input.today, input.startWeekday);
    return { startsOn, endsOn: computeCycleEndsOn(startsOn, input.durationWeeks) };
  }

  return { startsOn: candidateStart, endsOn: candidateEnd };
}

/**
 * Wylicza status cyklu:
 * - `COMPLETED`, gdy cykl ma `completedAt`,
 * - `UPCOMING`, gdy `startsOn > today`,
 * - `CURRENT` w pozostałych przypadkach (w tym otwarty cykl po terminie czekający na zamknięcie w tle).
 */
export function computeCycleStatus(
  cycle: { readonly completedAt: Date | string | null; readonly startsOn: string },
  today: string,
): CycleStatus {
  if (cycle.completedAt !== null) return "COMPLETED";
  if (cycle.startsOn > today) return "UPCOMING";
  return "CURRENT";
}

/** Wylicza postęp cyklu tak samo jak w projektach: `ukończone / (wszystkie − anulowane)`. */
export function computeCycleProgress(counts: ProjectIssueCounts): ProjectProgress {
  return computeProjectProgress(counts);
}

/**
 * Rozstrzyga postęp cyklu: dla zamkniętego cyklu z zapisanych kolumn migawki,
 * a dla otwartego z bieżących liczników nieusuniętych zadań.
 */
export function resolveCycleProgress(
  cycle: {
    readonly completedAt: Date | string | null;
    readonly issueCountAtClose: number | null;
    readonly completedCountAtClose: number | null;
    readonly canceledCountAtClose: number | null;
  },
  liveCounts?: ProjectIssueCounts,
): ProjectProgress {
  if (cycle.completedAt !== null) {
    return computeCycleProgress({
      total: cycle.issueCountAtClose ?? 0,
      completed: cycle.completedCountAtClose ?? 0,
      canceled: cycle.canceledCountAtClose ?? 0,
    });
  }
  return computeCycleProgress(liveCounts ?? { total: 0, completed: 0, canceled: 0 });
}

// ── Stronicowanie kursorowe zamkniętych cykli (`completedAt DESC, number DESC, id DESC`) ──

const CompletedCycleCursorSchema = z.object({
  c: IsoDateTimeSchema,
  n: z.number().int().min(1),
  id: z.uuid(),
});
export type CompletedCycleCursorPayload = z.infer<typeof CompletedCycleCursorSchema>;

function invalidCursorError(): ApiFailure {
  return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
    { field: "cursor", message: "Nieprawidłowy kursor stronicowania" },
  ]);
}

export function encodeCompletedCycleCursor(payload: CompletedCycleCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCompletedCycleCursor(cursor: string): CompletedCycleCursorPayload {
  if (!BASE64URL_REGEX.test(cursor)) {
    throw invalidCursorError();
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalidCursorError();
  }
  const parsed = CompletedCycleCursorSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw invalidCursorError();
  }
  if (encodeCompletedCycleCursor(parsed.data) !== cursor) {
    throw invalidCursorError();
  }
  return parsed.data;
}
