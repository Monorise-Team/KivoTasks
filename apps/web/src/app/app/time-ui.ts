/**
 * Czas pracy na zadaniach w interfejsie (K-09, ADR-0115): wpisywanie czasu („1:30”, „1h 30m”, „90”), zapis minut
 * po polsku i licznik w formacie zegara. Czyste funkcje bez Reacta, testowane w `test/time-ui.test.ts`.
 */
import { TIME_ENTRY_MAX_MINUTES } from "@kivotasks/contracts";

export type DurationParseResult =
  { readonly ok: true; readonly minutes: number } | { readonly ok: false; readonly error: string };

const EMPTY_DURATION_ERROR = "Podaj czas, np. 1:30, 1h 30m albo 90";
const INVALID_DURATION_ERROR = "Nie rozpoznano czasu. Wpisz np. 1:30, 1h 30m albo 90";
const MIN_DURATION_ERROR = "Podaj co najmniej 1 minutę";
const MAX_DURATION_ERROR = "Jeden wpis może mieć najwyżej 24 godziny";

const CLOCK_PATTERN = /^(\d{1,2}):([0-5]\d)$/;
const MINUTES_ONLY_PATTERN = /^\d{1,4}$/;
const DECIMAL_HOURS_PATTERN = /^(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:h|godz\.?|godzin[ya]?|godzina)$/;
const PARTS_PATTERN = /^(?:(\d{1,2})\s*(?:h|godz\.?|godzin[ya]?|godzina))?\s*(?:(\d{1,4})\s*(?:m|min\.?|minut[ya]?))?$/;

/**
 * Zamienia wpisany czas na minuty. Przyjmuje „1:30”, „1h 30m”, „1 h 30 min”, „1,5 h”, „2h”, „45 min” i same minuty
 * („90”). Wynik od 1 minuty do 24 godzin, jak w API.
 */
export function parseDurationInput(raw: string): DurationParseResult {
  const value = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!value) return { ok: false, error: EMPTY_DURATION_ERROR };

  let minutes: number | null = null;
  const clock = CLOCK_PATTERN.exec(value);
  if (clock) {
    minutes = Number(clock[1]) * 60 + Number(clock[2]);
  } else if (MINUTES_ONLY_PATTERN.test(value)) {
    minutes = Number(value);
  } else {
    const decimal = DECIMAL_HOURS_PATTERN.exec(value);
    if (decimal) {
      minutes = Math.round(Number(decimal[1]!.replace(",", ".")) * 60);
    } else {
      const parts = PARTS_PATTERN.exec(value);
      if (parts && (parts[1] !== undefined || parts[2] !== undefined)) {
        minutes = Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0);
      }
    }
  }

  if (minutes === null || !Number.isFinite(minutes)) return { ok: false, error: INVALID_DURATION_ERROR };
  if (minutes < 1) return { ok: false, error: MIN_DURATION_ERROR };
  if (minutes > TIME_ENTRY_MAX_MINUTES) return { ok: false, error: MAX_DURATION_ERROR };
  return { ok: true, minutes };
}

/** Minuty po polsku: „0 min”, „45 min”, „2 h”, „1 h 30 min”. */
export function formatMinutes(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;
  if (hours === 0) return `${minutes} min`;
  if (minutes === 0) return `${hours} h`;
  return `${hours} h ${minutes} min`;
}

/** Minuty jako tekst do pola formularza przy edycji wpisu („1:30”). */
export function minutesToInput(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

/** Czas licznika od startu: „0:05:09”, „1:02:03”. Ujemny czas (przesunięty zegar) liczy się jako zero. */
export function formatElapsed(startedAtIso: string, nowMs: number): string {
  const started = Date.parse(startedAtIso);
  const elapsedSeconds = Number.isNaN(started) ? 0 : Math.max(0, Math.floor((nowMs - started) / 1000));
  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

const workDateFormatter = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", timeZone: "UTC" });
const workDateWithYearFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** Dzień wpisu: „dzisiaj”, „wczoraj”, „14 grudnia”, a z innego roku „14 grudnia 2025”. */
export function formatWorkDate(workDate: string, todayYmd: string): string {
  const parsed = new Date(`${workDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return workDate;
  if (todayYmd && workDate === todayYmd) return "dzisiaj";
  const today = todayYmd ? new Date(`${todayYmd}T00:00:00.000Z`) : null;
  if (today && !Number.isNaN(today.getTime())) {
    if (today.getTime() - parsed.getTime() === 86_400_000) return "wczoraj";
    if (today.getUTCFullYear() === parsed.getUTCFullYear()) return workDateFormatter.format(parsed);
  }
  return workDateWithYearFormatter.format(parsed);
}
