/**
 * Teksty i linki ekranu statystyk (etap 4d-2, KivoTasks#106): podpisy tygodni i dni na wykresach, czasy realizacji
 * po polsku i adresy listy zadań z filtrem po kliknięciu słupka.
 */
import { INSIGHTS_WEEK_OPTIONS, type InsightsDurationBucket, type ProgressPoint } from "@kivotasks/contracts";
import { APP_PATHS } from "./app-views";

export type InsightsWeeksOption = (typeof INSIGHTS_WEEK_OPTIONS)[number];

export const INSIGHTS_WEEKS_LABELS: Record<InsightsWeeksOption, string> = {
  4: "Ostatnie 4 tygodnie",
  12: "Ostatnie 12 tygodni",
  26: "Ostatnie 26 tygodni",
};

export const INSIGHTS_BUCKET_LABELS: Record<InsightsDurationBucket, string> = {
  under_1d: "Do 1 dnia",
  "1_3d": "1 do 3 dni",
  "3_7d": "3 do 7 dni",
  "1_2w": "1 do 2 tygodni",
  over_2w: "Ponad 2 tygodnie",
};

const shortDayFormatter = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "short", timeZone: "UTC" });
const longDayFormatter = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", timeZone: "UTC" });

function utcDate(dateYmd: string): Date {
  return new Date(`${dateYmd}T00:00:00Z`);
}

/** Krótki podpis osi, np. „2 gru”. */
export function formatChartDay(dateYmd: string): string {
  return shortDayFormatter.format(utcDate(dateYmd)).replace(".", "");
}

/** Pełny opis tygodnia w dymku i tabeli, np. „Tydzień od 2 grudnia”. */
export function formatWeekTitle(weekStart: string): string {
  return `Tydzień od ${longDayFormatter.format(utcDate(weekStart))}`;
}

/** Pełny opis dnia, np. „2 grudnia”. */
export function formatDayTitle(dateYmd: string): string {
  return longDayFormatter.format(utcDate(dateYmd));
}

const decimal = new Intl.NumberFormat("pl-PL", { maximumFractionDigits: 1 });

/**
 * Czas w godzinach po polsku: do doby w godzinach, dalej w dniach.
 *
 * @example formatDurationHours(5) → „5 h”; formatDurationHours(36) → „1,5 dnia”; formatDurationHours(72) → „3 dni”
 */
export function formatDurationHours(hours: number | null): string {
  if (hours === null) return "Brak danych";
  if (hours < 1) return "Poniżej 1 h";
  if (hours < 24) return `${decimal.format(Math.round(hours * 10) / 10)} h`;
  const days = Math.round((hours / 24) * 10) / 10;
  if (days === 1) return "1 dzień";
  return Number.isInteger(days) ? `${days} dni` : `${decimal.format(days)} dnia`;
}

/**
 * Opis mediany i 75. percentyla pod kafelkiem.
 *
 * @example formatDurationSummary(5, 2, 30) → „Mediana z 5 zadań, 75% do 1,3 dnia”
 */
export function formatDurationSummary(count: number, medianHours: number | null, p75Hours: number | null): string {
  const base = `Mediana z ${issuesGenitive(count)}`;
  if (p75Hours === null || medianHours === null) return base;
  return p75Hours < 1 ? `${base}, 75% poniżej 1 h` : `${base}, 75% do ${formatDurationHours(p75Hours)}`;
}

/** Filtry listy zadań zespołu po kliknięciu słupka statystyk (puste wartości pomijamy). */
export type InsightsListFilter = Partial<
  Record<"stateId" | "assignee" | "priority" | "labelId" | "projectId", string | number | undefined>
>;

/** Adres listy zadań zespołu z filtrami, np. `/teams/MAG?assignee=me&stateId=…`. */
export function insightsListHref(teamKey: string, filter: InsightsListFilter): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `${APP_PATHS.teamIssues(teamKey)}?${query}` : APP_PATHS.teamIssues(teamKey);
}

/** „z 1 zadania”, „z 5 zadań”. */
export function issuesGenitive(count: number): string {
  return `${count} ${count === 1 ? "zadania" : "zadań"}`;
}

export function parseInsightsWeeks(raw: string | null): InsightsWeeksOption {
  const value = Number(raw);
  return (INSIGHTS_WEEK_OPTIONS as readonly number[]).includes(value) ? (value as InsightsWeeksOption) : 12;
}

function addDays(dateYmd: string, days: number): string {
  const date = utcDate(dateYmd);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Punkt przebiegu albo pusty dzień po dzisiejszym (do końca cyklu), żeby oś obejmowała cały cykl. */
export interface ChartProgressPoint {
  readonly date: string;
  readonly scope: number | null;
  readonly completed: number | null;
}

/** Dopisuje puste dni od ostatniego punktu do `until` włącznie (np. do końca cyklu). */
export function padProgressDays(points: readonly ProgressPoint[], until: string): ChartProgressPoint[] {
  const padded: ChartProgressPoint[] = [...points];
  const last = points.at(-1)?.date;
  if (!last) return padded;
  for (let day = addDays(last, 1); day <= until; day = addDays(day, 1)) {
    padded.push({ date: day, scope: null, completed: null });
  }
  return padded;
}

/** Najwięcej tygodniowych punktów przebiegu projektu razem z pustymi (jak w API: rok). */
const MAX_WEEKLY_POINTS = 52;

/**
 * Dopisuje puste punkty na koniec kolejnych tygodni (niedziele) do `until`, a ostatni na sam dzień `until`
 * (np. data docelowa projektu w środę).
 */
export function padProgressWeeks(points: readonly ProgressPoint[], until: string): ChartProgressPoint[] {
  const padded: ChartProgressPoint[] = [...points];
  const last = points.at(-1)?.date;
  if (!last) return padded;
  const weekday = utcDate(last).getUTCDay();
  let day = addDays(last, weekday === 0 ? 7 : 7 - weekday);
  for (; day < until && padded.length < MAX_WEEKLY_POINTS; day = addDays(day, 7)) {
    padded.push({ date: day, scope: null, completed: null });
  }
  if (until > last && padded.length < MAX_WEEKLY_POINTS) padded.push({ date: until, scope: null, completed: null });
  return padded;
}
