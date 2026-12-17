import { addCalendarDays } from "./cycle-helpers";
import { isBusinessDay, toWallClock, type SlaClock } from "./sla-helpers";

/** Godzina przypomnień o terminach w strefie czasowej firmy (K-14). */
export const DUE_REMINDER_HOUR = 9;
/** Przypomnienie o minionym terminie najpóźniej w tym dniu roboczym po pierwszym dniu roboczym po terminie. */
export const OVERDUE_MAX_LATE_BUSINESS_DAYS = 3;

export type DueReminderKind = "DUE_SOON" | "OVERDUE";

export interface DueReminderCandidate {
  readonly issueId: string;
  readonly assigneeAccountId: string;
  /** Termin zadania `RRRR-MM-DD`. */
  readonly dueDate: string;
}

export interface DueReminder {
  readonly issueId: string;
  readonly recipientAccountId: string;
  readonly kind: DueReminderKind;
  readonly dueDate: string;
}

function stepBusinessDay(dateYmd: string, direction: 1 | -1, clock: SlaClock): string {
  let date = addCalendarDays(dateYmd, direction);
  // Limit chroni tylko przed błędnym kalendarzem
  for (let guard = 0; guard < 366 && !isBusinessDay(date, clock); guard += 1) {
    date = addCalendarDays(date, direction);
  }
  return date;
}

/** Ostatni dzień roboczy firmy przed `dateYmd` (np. piątek przed poniedziałkiem, czwartek przed Wigilią w piątek). */
export function previousBusinessDay(dateYmd: string, clock: SlaClock): string {
  return stepBusinessDay(dateYmd, -1, clock);
}

/** Pierwszy dzień roboczy firmy po `dateYmd`. */
export function nextBusinessDay(dateYmd: string, clock: SlaClock): string {
  return stepBusinessDay(dateYmd, 1, clock);
}

/** `n`-ty dzień roboczy po `dateYmd`. */
export function addBusinessDays(dateYmd: string, n: number, clock: SlaClock): string {
  let date = dateYmd;
  for (let i = 0; i < n; i += 1) date = nextBusinessDay(date, clock);
  return date;
}

/**
 * Wylicza należne przypomnienia o terminach dla osób przypisanych (K-14), w strefie i kalendarzu firmy:
 * - `DUE_SOON` od godziny 9:00 w ostatni dzień roboczy przed terminem, do końca dnia przed terminem;
 * - `OVERDUE` od 9:00 w pierwszy dzień roboczy po terminie, najpóźniej 3 dni robocze później (po wdrożeniu nie przyjdzie
 *   lawina dawnych zaległości).
 * Przykład: termin w poniedziałek 21.12 → `DUE_SOON` w piątek 18.12 od 9:00, `OVERDUE` we wtorek 22.12 od 9:00.
 * Duplikaty odrzuca baza (jedno przypomnienie na zadanie, osobę, rodzaj i termin), więc funkcja może zwracać
 * przypomnienia już zapisane.
 */
export function computeDueReminders(
  candidates: readonly DueReminderCandidate[],
  params: { readonly now: Date; readonly clock: SlaClock },
): DueReminder[] {
  const wall = toWallClock(params.now, params.clock.timeZone);
  const today = wall.date;
  const reached = (day: string) => today > day || (today === day && wall.hour >= DUE_REMINDER_HOUR);

  const reminders: DueReminder[] = [];
  for (const candidate of candidates) {
    const { dueDate } = candidate;
    if (today < dueDate && reached(previousBusinessDay(dueDate, params.clock))) {
      reminders.push({
        issueId: candidate.issueId,
        recipientAccountId: candidate.assigneeAccountId,
        kind: "DUE_SOON",
        dueDate,
      });
      continue;
    }
    if (today > dueDate) {
      const overdueDay = nextBusinessDay(dueDate, params.clock);
      if (reached(overdueDay) && today <= addBusinessDays(overdueDay, OVERDUE_MAX_LATE_BUSINESS_DAYS, params.clock)) {
        reminders.push({
          issueId: candidate.issueId,
          recipientAccountId: candidate.assigneeAccountId,
          kind: "OVERDUE",
          dueDate,
        });
      }
    }
  }
  return reminders;
}
