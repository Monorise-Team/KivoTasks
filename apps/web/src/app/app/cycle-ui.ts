import type { Cycle, CycleStatus, IssueCycleSummary, TeamCycleSettings } from "@kivotasks/client";
import type { BadgeTone } from "@monorise-team/ui";
import { formatDueDate, todayDateOnlyString } from "./issue-ui";

// ── Etykiety cykli ────────────────────────────────────────────────────────────

export const CYCLE_STATUS_LABELS: Record<CycleStatus, string> = {
  CURRENT: "Bieżący",
  UPCOMING: "Przyszły",
  COMPLETED: "Zamknięty",
};

export const CYCLE_STATUS_TONES: Record<CycleStatus, BadgeTone> = {
  CURRENT: "accent",
  UPCOMING: "neutral",
  COMPLETED: "success",
};

/** Dni tygodnia ISO (1 = poniedziałek) do wyboru dnia startu cykli. */
export const CYCLE_WEEKDAY_LABELS: Record<number, string> = {
  1: "Poniedziałek",
  2: "Wtorek",
  3: "Środa",
  4: "Czwartek",
  5: "Piątek",
  6: "Sobota",
  7: "Niedziela",
};

export const CYCLE_DURATION_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export const CYCLE_UPCOMING_OPTIONS = [1, 2, 3, 4, 5, 6] as const;

export const DEFAULT_TEAM_CYCLE_SETTINGS: TeamCycleSettings = {
  enabled: false,
  durationWeeks: 2,
  startWeekday: 1,
  upcomingCount: 2,
};

type CycleNameSource = Pick<IssueCycleSummary, "number" | "name">;

/** Nazwa cyklu do wyświetlenia: własna nazwa albo „Cykl 3”. */
export function formatCycleName(cycle: CycleNameSource): string {
  const name = cycle.name?.trim();
  return name ? name : `Cykl ${cycle.number}`;
}

/** Zakres dat cyklu, np. „7 gru – 20 gru” (rok tylko dla dat spoza bieżącego roku). */
export function formatCycleDateRange(
  cycle: Pick<IssueCycleSummary, "startsOn" | "endsOn">,
  todayYmd = todayDateOnlyString(),
): string {
  return `${formatDueDate(cycle.startsOn, todayYmd)} – ${formatDueDate(cycle.endsOn, todayYmd)}`;
}

/** Etykieta opcji w polu „Cykl”, np. „Cykl 2 · 21 gru – 3 sty”. */
export function formatCycleOptionLabel(
  cycle: CycleNameSource & Pick<IssueCycleSummary, "startsOn" | "endsOn">,
  todayYmd = todayDateOnlyString(),
): string {
  return `${formatCycleName(cycle)} · ${formatCycleDateRange(cycle, todayYmd)}`;
}

function daysBetween(fromYmd: string, toYmd: string): number {
  const from = Date.parse(`${fromYmd}T00:00:00.000Z`);
  const to = Date.parse(`${toYmd}T00:00:00.000Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.round((to - from) / 86_400_000);
}

function pluralDays(count: number): string {
  if (count === 1) return "1 dzień";
  return `${count} dni`;
}

/** Krótka informacja o czasie: „Do końca: 3 dni”, „Ostatni dzień”, „Start za 5 dni”, „Czeka na zamknięcie”. */
export function formatCycleTimeHint(
  cycle: Pick<Cycle, "status" | "startsOn" | "endsOn">,
  todayYmd = todayDateOnlyString(),
): string | null {
  if (cycle.status === "COMPLETED") return null;
  if (cycle.status === "UPCOMING") {
    const days = daysBetween(todayYmd, cycle.startsOn);
    return days <= 1 ? "Start jutro" : `Start za ${pluralDays(days)}`;
  }
  const left = daysBetween(todayYmd, cycle.endsOn);
  if (left < 0) return "Czeka na zamknięcie";
  if (left === 0) return "Ostatni dzień";
  // Dziś też się liczy: cykl kończący się jutro ma jeszcze 2 dni
  return `Do końca: ${pluralDays(left + 1)}`;
}

/**
 * Wybiera bieżący cykl z listy aktywnych cykli zespołu: ten, który obejmuje dziś,
 * a gdy go nie ma, ostatni otwarty cykl ze statusem „Bieżący” (np. czekający na zamknięcie).
 */
export function pickCurrentCycle<T extends Pick<Cycle, "status" | "startsOn" | "endsOn">>(
  cycles: readonly T[],
  todayYmd = todayDateOnlyString(),
): T | null {
  const current = cycles.filter((cycle) => cycle.status === "CURRENT");
  return (
    current.find((cycle) => cycle.startsOn <= todayYmd && todayYmd <= cycle.endsOn) ??
    current[current.length - 1] ??
    null
  );
}

/** Liczba tygodni do wyboru długości cyklu: „1 tydzień”, „2 tygodnie”, „5 tygodni”. */
export function formatWeeksCount(weeks: number): string {
  if (weeks === 1) return "1 tydzień";
  return isPolishFew(weeks) ? `${weeks} tygodnie` : `${weeks} tygodni`;
}

/** Liczba cykli: „1 cykl”, „2 cykle”, „5 cykli”. */
export function formatCyclesCount(count: number): string {
  if (count === 1) return "1 cykl";
  return isPolishFew(count) ? `${count} cykle` : `${count} cykli`;
}

/** Polska forma „kilka” (2–4, 22–24…, ale nie 12–14). */
export function isPolishFew(count: number): boolean {
  const lastDigit = count % 10;
  const lastTwo = count % 100;
  return lastDigit >= 2 && lastDigit <= 4 && (lastTwo < 12 || lastTwo > 14);
}

/** Opis ustawień cykli zespołu, np. „Co 2 tygodnie od poniedziałku, 2 przyszłe cykle”. */
export function describeCycleSettings(settings: TeamCycleSettings): string {
  const weeks = settings.durationWeeks === 1 ? "Co tydzień" : `Co ${formatWeeksCount(settings.durationWeeks)}`;
  const weekday = (CYCLE_WEEKDAY_LABELS[settings.startWeekday] ?? "").toLowerCase();
  const upcoming =
    settings.upcomingCount === 1
      ? "1 przyszły cykl"
      : isPolishFew(settings.upcomingCount)
        ? `${settings.upcomingCount} przyszłe cykle`
        : `${settings.upcomingCount} przyszłych cykli`;
  return `${weeks} od ${weekdayGenitive(weekday)}, ${upcoming}`;
}

function weekdayGenitive(weekday: string): string {
  switch (weekday) {
    case "poniedziałek":
      return "poniedziałku";
    case "wtorek":
      return "wtorku";
    case "środa":
      return "środy";
    case "czwartek":
      return "czwartku";
    case "piątek":
      return "piątku";
    case "sobota":
      return "soboty";
    case "niedziela":
      return "niedzieli";
    default:
      return weekday;
  }
}
