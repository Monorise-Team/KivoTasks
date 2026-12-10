/**
 * Statystyki etapu 4d (plan `Plans/kivotasks-stage-4/plan.md`, sekcja „4d: ustalenia”): okresy w tygodniach od
 * poniedziałku w strefie czasowej firmy oraz przebieg cyklu i projektu odtwarzany z historii zadań
 * (`CYCLE_CHANGED`, `PROJECT_CHANGED`), bez migawek w bazie.
 */
import type { ProgressPoint } from "@kivotasks/contracts";
import { addCalendarDays, isoWeekdayOf } from "./cycle-helpers";
import { fromWallClock } from "./sla-helpers";

/** Najwięcej punktów przebiegu projektu (rok tygodni); starsze tygodnie odcinamy. */
export const MAX_PROGRESS_WEEKS = 52;

/** Poniedziałek tygodnia daty `YYYY-MM-DD`. */
export function mondayOf(dateYmd: string): string {
  return addCalendarDays(dateYmd, 1 - isoWeekdayOf(dateYmd));
}

/** Kolejne poniedziałki okresu `weeks` tygodni kończącego się tygodniem z datą `today` (najstarszy pierwszy). */
export function insightsWeekStarts(today: string, weeks: number): string[] {
  const current = mondayOf(today);
  return Array.from({ length: weeks }, (_, index) => addCalendarDays(current, (index - weeks + 1) * 7));
}

/** Chwila północy daty `YYYY-MM-DD` w strefie `timeZone`. */
export function startOfDay(dateYmd: string, timeZone: string): Date {
  return fromWallClock({ date: dateYmd, hour: 0, minute: 0, second: 0, millisecond: 0 }, timeZone);
}

/** Dni od `from` do `to` włącznie (puste, gdy `to` jest przed `from`). */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addCalendarDays(day, 1)) days.push(day);
  return days;
}

/**
 * Punkty przebiegu projektu: ostatni dzień każdego tygodnia od tygodnia `from` do tygodnia `to`, a ostatni punkt
 * to sam dzień `to` (np. dziś w środku tygodnia). Najwyżej {@link MAX_PROGRESS_WEEKS} punktów.
 */
export function weeklyProgressDates(from: string, to: string): string[] {
  if (to < from) return [];
  const dates: string[] = [];
  for (let sunday = addCalendarDays(mondayOf(from), 6); sunday < to; sunday = addCalendarDays(sunday, 7)) {
    dates.push(sunday);
  }
  dates.push(to);
  return dates.slice(-MAX_PROGRESS_WEEKS);
}

export interface MembershipIssue {
  readonly id: string;
  readonly createdAt: Date;
  readonly completedAt: Date | null;
  readonly canceledAt: Date | null;
  /** Bieżący cykl albo projekt zadania. */
  readonly currentTargetId: string | null;
}

export interface MembershipEvent {
  readonly issueId: string;
  readonly createdAt: Date;
  readonly beforeId: string | null;
  readonly afterId: string | null;
}

/**
 * Przebieg cyklu albo projektu `targetId`: dla każdej daty liczy zadania należące do niego na koniec dnia (zakres,
 * bez anulowanych do tego czasu) i spośród nich zamknięte jako zrobione.
 *
 * Przynależność w czasie wynika ze zmian (`before`/`after`) w historii zadania. Zadanie bez takich zmian należy do
 * swojego bieżącego cyklu albo projektu od utworzenia. Zamknięcie i anulowanie bierzemy z dzisiejszych dat zadania,
 * więc zadanie otwarte ponownie liczy się jako otwarte także wstecz (przybliżenie bez migawek).
 *
 * @example cykl 12 od poniedziałku: 20 zadań w zakresie, a do środy 3 ukończone → `{ date: "2026-12-02", scope: 20, completed: 3 }`
 */
export function buildMembershipProgress(input: {
  readonly targetId: string;
  readonly issues: readonly MembershipIssue[];
  readonly events: readonly MembershipEvent[];
  readonly dates: readonly string[];
  readonly timeZone: string;
}): ProgressPoint[] {
  const eventsByIssue = new Map<string, MembershipEvent[]>();
  for (const event of input.events) {
    const list = eventsByIssue.get(event.issueId) ?? [];
    list.push(event);
    eventsByIssue.set(event.issueId, list);
  }

  // Okresy przynależności każdego zadania: [od, do) w milisekundach
  const intervals = input.issues.map((issue) => {
    const changes = [...(eventsByIssue.get(issue.id) ?? [])].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const spans: { start: number; end: number }[] = [];
    let member =
      changes.length > 0 ? changes[0]!.beforeId === input.targetId : issue.currentTargetId === input.targetId;
    let since = issue.createdAt.getTime();
    for (const change of changes) {
      const next = change.afterId === input.targetId;
      const at = change.createdAt.getTime();
      if (member && !next) spans.push({ start: since, end: at });
      if (!member && next) since = at;
      member = next;
    }
    if (member) spans.push({ start: since, end: Number.POSITIVE_INFINITY });
    return { issue, spans };
  });

  return input.dates.map((date) => {
    const cutoff = startOfDay(addCalendarDays(date, 1), input.timeZone).getTime();
    let scope = 0;
    let completed = 0;
    for (const { issue, spans } of intervals) {
      const inside = spans.some((span) => span.start < cutoff && span.end >= cutoff);
      if (!inside) continue;
      if (issue.canceledAt && issue.canceledAt.getTime() < cutoff) continue;
      scope += 1;
      if (issue.completedAt && issue.completedAt.getTime() < cutoff) completed += 1;
    }
    return { date, scope, completed };
  });
}
