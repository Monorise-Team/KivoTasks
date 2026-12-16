import { TIME_ENTRY_MAX_MINUTES, TIMER_AUTO_STOP_HOURS } from "@kivotasks/contracts";
import { normalizeIanaTimeZone, todayInTimeZone } from "./organization-time-zone";

/** Czas, po którym licznik zatrzymuje się sam (12 h, ADR-0115). */
export const TIMER_AUTO_STOP_MS = TIMER_AUTO_STOP_HOURS * 60 * 60_000;

const MINUTE_MS = 60_000;

/** Odcinek licznika w jednym dniu firmy. */
export interface TimerSegment {
  readonly workDate: string;
  readonly startedAt: Date;
  readonly endedAt: Date;
  readonly minutes: number;
}

/** Przesunięcie strefy czasowej względem UTC w ms dla danej chwili (np. +3600000 dla Warszawy zimą). */
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const wallClockAsUtc = Date.UTC(
    value("year"),
    value("month") - 1,
    value("day"),
    value("hour"),
    value("minute"),
    value("second"),
  );
  return wallClockAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Dodaje dni do daty `RRRR-MM-DD`. */
export function addDaysToDate(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/** Chwila początku dnia `RRRR-MM-DD` (północ) w strefie czasowej firmy, z uwzględnieniem zmiany czasu. */
export function startOfLocalDay(date: string, timeZone: string): Date {
  const zone = normalizeIanaTimeZone(timeZone);
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const midnightAsUtc = Date.UTC(year, month - 1, day);
  let result = midnightAsUtc - zoneOffsetMs(new Date(midnightAsUtc), zone);
  result = midnightAsUtc - zoneOffsetMs(new Date(result), zone);
  return new Date(result);
}

/**
 * Dzieli czas licznika na odcinki w kolejnych dniach firmy (podział o północy w jej strefie czasowej). Minuty odcinka
 * są zaokrąglone do pełnej minuty; odcinki krótsze niż minuta są pomijane. Przykład: Anna uruchamia licznik
 * 16.12 o 23:20 i zatrzymuje 17.12 o 0:50, więc powstają odcinki 40 min (16.12) i 50 min (17.12).
 */
export function splitTimerSpan(startedAt: Date, endedAt: Date, timeZone: string): TimerSegment[] {
  const zone = normalizeIanaTimeZone(timeZone);
  const segments: TimerSegment[] = [];
  let cursor = startedAt;
  while (cursor.getTime() < endedAt.getTime()) {
    const workDate = todayInTimeZone(cursor, zone);
    const nextMidnight = startOfLocalDay(addDaysToDate(workDate, 1), zone);
    const segmentEnd = nextMidnight.getTime() < endedAt.getTime() ? nextMidnight : endedAt;
    if (segmentEnd.getTime() <= cursor.getTime()) break;
    const minutes = Math.min(TIME_ENTRY_MAX_MINUTES, Math.round((segmentEnd.getTime() - cursor.getTime()) / MINUTE_MS));
    // Odcinki krótsze niż minuta pomijamy (ADR-0115), dłuższe zaokrąglamy do pełnych minut
    if (segmentEnd.getTime() - cursor.getTime() >= MINUTE_MS && minutes >= 1) {
      segments.push({ workDate, startedAt: cursor, endedAt: segmentEnd, minutes });
    }
    cursor = segmentEnd;
  }
  return segments;
}

/** Koniec licznika: teraz, ale nie później niż 12 h od startu (ADR-0115). */
export function resolveTimerEnd(startedAt: Date, now: Date): Date {
  const limit = startedAt.getTime() + TIMER_AUTO_STOP_MS;
  return new Date(Math.min(now.getTime(), limit));
}

/** Zapis `workDate` z bazy (`@db.Date`, północ UTC) jako `RRRR-MM-DD`. */
export function formatWorkDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** `RRRR-MM-DD` jako wartość kolumny `@db.Date`. */
export function toWorkDateValue(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/** Czytelny czas do komunikatów, np. „7 h 30 min”. */
export function formatMinutesForMessage(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  if (rest === 0) return `${hours} h`;
  return `${hours} h ${rest} min`;
}
