import type { InboxItemKind } from "@kivotasks/contracts";
import { UNKNOWN_PERSON_LABEL } from "./issues.js";

export const COMMENT_DELETED_LABEL = "Komentarz usunięty";

/** Nadawca wpisów systemowych w skrzynce (SLA, przypomnienia o terminach, licznik czasu). */
export const SYSTEM_ACTOR_LABEL = "KivoTasks";

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const inboxDueDateFormatter = new Intl.DateTimeFormat("pl-PL", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * Formatuje opis zdarzenia w skrzynce powiadomień (neutralnie płciowo po polsku).
 */
export function formatInboxKindText(kind: InboxItemKind, actorName: string | null): string {
  const actor = actorName && actorName.trim() ? actorName.trim() : UNKNOWN_PERSON_LABEL;
  switch (kind) {
    case "ASSIGNED":
      return `${actor} przypisuje Ci zadanie`;
    case "MENTIONED":
      return `${actor} wspomina o Tobie w komentarzu`;
    case "COMMENTED":
      return `${actor} dodaje komentarz w obserwowanym zadaniu`;
    case "TRIAGE_ACCEPTED":
      return `${actor} przyjmuje Twoje zgłoszenie`;
    case "TRIAGE_DECLINED":
      return `${actor} odrzuca Twoje zgłoszenie`;
    case "SLA_WARNING":
      return "SLA: kończy się czas na zamknięcie zadania";
    case "SLA_BREACHED":
      return "SLA przekroczone: minął termin zamknięcia zadania";
    case "TIMER_AUTO_STOPPED":
      return "Licznik czasu zatrzymany po 12 godzinach. Sprawdź zapisany czas";
    case "DUE_SOON":
      return "Zbliża się termin zadania";
    case "OVERDUE":
      return "Minął termin zadania, a zadanie jest otwarte";
  }
}

/**
 * Formatuje datę terminu zadania (`RRRR-MM-DD`) w skrzynce powiadomień po polsku (np. „pon., 21 gru 2026”).
 */
export function formatInboxDueDate(dueDate: string): string {
  if (!DATE_ONLY_PATTERN.test(dueDate)) return dueDate;
  const parsed = new Date(`${dueDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || !parsed.toISOString().startsWith(dueDate)) {
    return dueDate;
  }
  return inboxDueDateFormatter.format(parsed);
}

/**
 * Formatuje pełny wiersz opisu wpisu w skrzynce, dopisując sformatowany termin dla `DUE_SOON` i `OVERDUE`.
 */
export function formatInboxItemSummary(item: {
  readonly kind: InboxItemKind;
  readonly actorName: string | null;
  readonly dueDate?: string | null;
}): string {
  const base = formatInboxKindText(item.kind, item.actorName);
  if ((item.kind === "DUE_SOON" || item.kind === "OVERDUE") && item.dueDate) {
    return `${base} · termin: ${formatInboxDueDate(item.dueDate)}`;
  }
  return base;
}

export type InboxKindIcon = "timer" | "timer-off" | "calendar-clock" | "calendar-x";

/** Ikona i znaczenie koloru wyróżnionych wpisów systemowych; zwykły wpis nie ma ikony. */
export function describeInboxKind(kind: InboxItemKind): {
  readonly icon: InboxKindIcon | null;
  readonly tone: "neutral" | "warning" | "danger";
} {
  switch (kind) {
    case "SLA_WARNING":
      return { icon: "timer", tone: "warning" };
    case "SLA_BREACHED":
      return { icon: "timer-off", tone: "danger" };
    case "DUE_SOON":
      return { icon: "calendar-clock", tone: "warning" };
    case "OVERDUE":
      return { icon: "calendar-x", tone: "danger" };
    case "TIMER_AUTO_STOPPED":
      return { icon: "timer-off", tone: "neutral" };
    default:
      return { icon: null, tone: "neutral" };
  }
}
