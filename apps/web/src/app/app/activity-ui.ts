import type { CommentReactionEmoji, InboxItemKind, IssueActivityItem, IssueEvent } from "@kivotasks/client";
import { ISSUE_RELATION_LABELS, formatDueDate, formatPriorityLabel } from "./issue-ui";

export const COMMENT_DELETED_LABEL = "Komentarz usunięty";
export const UNKNOWN_PERSON_LABEL = "Nieznana osoba";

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

export const REACTION_EMOJI_LABELS: Record<CommentReactionEmoji, string> = {
  "👍": "Kciuk w górę",
  "❤️": "Serce",
  "🎉": "Świętowanie",
  "😄": "Uśmiech",
  "👀": "Oczy",
  "🚀": "Rakieta",
};

function readString(obj: Record<string, unknown> | null | undefined, key: string): string | null {
  const value = obj?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readNumber(obj: Record<string, unknown> | null | undefined, key: string): number | null {
  const value = obj?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readBoolean(obj: Record<string, unknown> | null | undefined, key: string): boolean | null {
  const value = obj?.[key];
  return typeof value === "boolean" ? value : null;
}

function formatPersonListCreatedText(after: Record<string, unknown> | null | undefined): string | null {
  const raw = after?.personList;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const kind = readString(record, "kind");
  const source = readString(record, "source");
  if (kind === "COMPANY_JOIN" && source === "HIRAHR") {
    return "Utworzone automatycznie: przyjęcie w HiraHR";
  }
  if (kind === "COMPANY_JOIN" && source === "CORE") {
    return "Utworzone automatycznie: nowa osoba w firmie";
  }
  if (kind === "TEAM_JOIN") {
    return "Utworzone automatycznie: nowa osoba w dziale";
  }
  if (kind === "COMPANY_LEAVE" && source === "HIRAHR") {
    return "Utworzone automatycznie: odejście w HiraHR";
  }
  if (kind === "COMPANY_LEAVE" && source === "CORE") {
    return "Utworzone automatycznie: odejście z firmy";
  }
  return null;
}

function readPullRequestRef(obj: Record<string, unknown> | null | undefined): string | null {
  const raw = obj?.pullRequest;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const repository = readString(record, "repository");
  const number = readNumber(record, "number");
  return repository && number !== null ? `${repository}#${number}` : null;
}

function readLabels(obj: Record<string, unknown> | null | undefined): { id: string; name: string }[] {
  const raw = obj?.labels;
  if (!Array.isArray(raw)) return [];
  const result: { id: string; name: string }[] = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { id?: unknown }).id === "string" &&
      typeof (item as { name?: unknown }).name === "string"
    ) {
      result.push({ id: (item as { id: string }).id, name: (item as { name: string }).name });
    }
  }
  return result;
}

function resolvePersonName(
  accountId: string | null,
  explicitName: string | null | undefined,
  memberNames: ReadonlyMap<string, string>,
): string {
  if (explicitName && explicitName.trim()) return explicitName.trim();
  if (accountId) {
    const found = memberNames.get(accountId) ?? memberNames.get(accountId.toLowerCase());
    if (found) return found;
  }
  return UNKNOWN_PERSON_LABEL;
}

/**
 * Formatuje wpis historii zadania w krótkiej, neutralnej płciowo polszczyźnie w czasie teraźniejszym
 * (np. „Anna Nowak zmienia status na W toku”).
 */
export function formatIssueEventText(event: IssueEvent, memberNames: ReadonlyMap<string, string>): string {
  const isGithubSystemEvent =
    readString(event.after, "source") === "GITHUB" ||
    event.type === "PULL_REQUEST_LINKED" ||
    event.type === "PULL_REQUEST_UNLINKED";
  const systemActor = isGithubSystemEvent ? "GitHub" : "KivoTasks";
  const actor =
    event.actorAccountId === null ? systemActor : resolvePersonName(event.actorAccountId, event.actorName, memberNames);
  const before = event.before;
  const after = event.after;

  switch (event.type) {
    case "CREATED":
      return formatPersonListCreatedText(after) ?? `${actor} tworzy zadanie`;
    case "TITLE_CHANGED": {
      const nextTitle = readString(after, "title");
      const base = nextTitle ? `${actor} zmienia tytuł na „${nextTitle}”` : `${actor} zmienia tytuł zadania`;
      return readString(after, "reason") === "PERSON_LIST_DATE" ? `${base}, bo zmieniła się data w HiraHR` : base;
    }
    case "DESCRIPTION_CHANGED": {
      const had = readBoolean(before, "hasDescription");
      const has = readBoolean(after, "hasDescription");
      if (had === false && has === true) return `${actor} dodaje opis`;
      if (had === true && has === false) return `${actor} usuwa opis`;
      return `${actor} zmienia opis`;
    }
    case "STATE_CHANGED": {
      if (readString(after, "reason") === "PERSON_LIST_CANCELLED") {
        return "KivoTasks anuluje zadanie, bo przyjęcie albo odejście zostało wycofane w HiraHR";
      }
      const stateName = readString(after, "stateName");
      if (readString(after, "reason") === "AUTO_CLOSE") {
        return stateName
          ? `${actor} zmienia status na ${stateName}, bo zadanie długo czekało w backlogu bez zmian`
          : `${actor} anuluje zadanie, bo długo czekało w backlogu bez zmian`;
      }
      const base = stateName ? `${actor} zmienia status na ${stateName}` : `${actor} zmienia status zadania`;
      if (readString(after, "source") === "GITHUB") {
        const prRef = readPullRequestRef(after);
        return prRef ? `${base} (${prRef})` : base;
      }
      return base;
    }
    case "PRIORITY_CHANGED": {
      const priority = readNumber(after, "priority");
      return priority !== null
        ? `${actor} zmienia priorytet na ${formatPriorityLabel(priority)}`
        : `${actor} zmienia priorytet zadania`;
    }
    case "ASSIGNEE_CHANGED": {
      const nextAssignee = readString(after, "assigneeAccountId");
      if (!nextAssignee) {
        return `${actor} usuwa przypisanie zadania`;
      }
      const assigneeName = resolvePersonName(nextAssignee, null, memberNames);
      return `${actor} przypisuje zadanie do ${assigneeName}`;
    }
    case "LABELS_CHANGED": {
      const prevLabels = readLabels(before);
      const nextLabels = readLabels(after);
      const prevIds = new Set(prevLabels.map((l) => l.id));
      const nextIds = new Set(nextLabels.map((l) => l.id));
      const added = nextLabels.filter((l) => !prevIds.has(l.id));
      const removed = prevLabels.filter((l) => !nextIds.has(l.id));
      if (added.length > 0 && removed.length === 0) {
        const names = added.map((l) => l.name).join(", ");
        return `${actor} dodaje ${added.length === 1 ? "etykietę" : "etykiety"}: ${names}`;
      }
      if (removed.length > 0 && added.length === 0) {
        const names = removed.map((l) => l.name).join(", ");
        return `${actor} usuwa ${removed.length === 1 ? "etykietę" : "etykiety"}: ${names}`;
      }
      return `${actor} zmienia etykiety zadania`;
    }
    case "DUE_DATE_CHANGED": {
      const nextDue = readString(after, "dueDate");
      const base = nextDue ? `${actor} ustawia termin na ${formatDueDate(nextDue)}` : `${actor} usuwa termin`;
      return readString(after, "reason") === "PERSON_LIST_DATE" ? `${base}, bo zmieniła się data w HiraHR` : base;
    }
    case "ESTIMATE_CHANGED": {
      const nextEstimate = readNumber(after, "estimate");
      return nextEstimate !== null ? `${actor} ustawia szacunek na ${nextEstimate}` : `${actor} usuwa szacunek`;
    }
    case "PARENT_CHANGED": {
      if (readBoolean(after, "redacted") === true) {
        return `${actor} ustawia zadanie nadrzędne (zadanie niedostępne)`;
      }
      const nextParent = readString(after, "parentIdentifier");
      return nextParent ? `${actor} ustawia zadanie nadrzędne ${nextParent}` : `${actor} odpina zadanie nadrzędne`;
    }
    case "RELATION_ADDED": {
      const relType = readString(after, "type") as keyof typeof ISSUE_RELATION_LABELS | null;
      const relatedId = readString(after, "relatedIssueIdentifier");
      const label = relType && ISSUE_RELATION_LABELS[relType] ? ISSUE_RELATION_LABELS[relType].toLowerCase() : null;
      if (label && relatedId) {
        return `${actor} dodaje powiązanie ${label} ${relatedId}`;
      }
      if (relatedId) {
        return `${actor} dodaje powiązanie z ${relatedId}`;
      }
      return label
        ? `${actor} dodaje powiązanie ${label} (zadanie niedostępne)`
        : `${actor} dodaje powiązanie (zadanie niedostępne)`;
    }
    case "RELATION_REMOVED": {
      const relatedId = readString(before, "relatedIssueIdentifier");
      return relatedId ? `${actor} usuwa powiązanie z ${relatedId}` : `${actor} usuwa powiązanie (zadanie niedostępne)`;
    }
    case "DELETED":
      return `${actor} usuwa zadanie`;
    case "ATTACHMENT_ADDED": {
      const fileName = readString(after, "fileName");
      return fileName ? `${actor} dodaje załącznik ${fileName}` : `${actor} dodaje załącznik`;
    }
    case "ATTACHMENT_REMOVED": {
      const fileName = readString(before, "fileName");
      return fileName ? `${actor} usuwa załącznik ${fileName}` : `${actor} usuwa załącznik`;
    }
    case "PROJECT_CHANGED": {
      if (readBoolean(after, "redacted") === true) {
        return `${actor} przypisuje projekt (projekt niedostępny)`;
      }
      const nextName = readString(after, "name");
      return nextName ? `${actor} przypisuje projekt ${nextName}` : `${actor} odpina projekt`;
    }
    case "MILESTONE_CHANGED": {
      if (readBoolean(after, "redacted") === true) {
        return `${actor} ustawia kamień milowy (kamień milowy niedostępny)`;
      }
      const nextName = readString(after, "name");
      return nextName ? `${actor} ustawia kamień milowy ${nextName}` : `${actor} odpina kamień milowy`;
    }
    case "CYCLE_CHANGED": {
      // „do cyklu 3” albo „do cyklu „Sprint wiosenny””; zdarzenia bez osoby to automat cykli
      const cycleRef = (value: Record<string, unknown> | null | undefined): string | null => {
        const name = readString(value, "name")?.trim();
        if (name) return `„${name}”`;
        const number = readNumber(value, "number");
        return number !== null ? String(number) : null;
      };
      const isSystem = event.actorAccountId === null;
      const next = cycleRef(after);
      if (next) {
        return isSystem ? `${actor} przenosi zadanie do cyklu ${next}` : `${actor} dodaje do cyklu ${next}`;
      }
      const previous = cycleRef(before);
      if (previous) {
        return isSystem ? `${actor} wyjmuje zadanie z cyklu ${previous}` : `${actor} usuwa z cyklu ${previous}`;
      }
      return `${actor} usuwa z cyklu`;
    }
    case "TRIAGE_ACCEPTED": {
      const stateName = readString(after, "stateName");
      return stateName ? `${actor} przyjmuje zgłoszenie do statusu ${stateName}` : `${actor} przyjmuje zgłoszenie`;
    }
    case "TRIAGE_DECLINED": {
      if (readString(after, "reason") === "DUPLICATE") {
        const duplicateOf = readString(after, "duplicateOfIdentifier");
        return duplicateOf
          ? `${actor} oznacza zgłoszenie jako duplikat ${duplicateOf}`
          : `${actor} oznacza zgłoszenie jako duplikat`;
      }
      return `${actor} odrzuca zgłoszenie`;
    }
    case "ARCHIVED":
      return readString(after, "reason") === "AUTO"
        ? `${actor} przenosi zadanie do archiwum po czasie z ustawień zespołu`
        : `${actor} przenosi zadanie do archiwum`;
    case "UNARCHIVED":
      return `${actor} przywraca zadanie z archiwum`;
    case "PULL_REQUEST_LINKED": {
      const repository = readString(after, "repository");
      const number = readNumber(after, "number");
      return repository && number !== null
        ? `${actor} łączy pull request ${repository}#${number}`
        : `${actor} łączy pull request`;
    }
    case "PULL_REQUEST_UNLINKED": {
      const repository = readString(before, "repository");
      const number = readNumber(before, "number");
      return repository && number !== null
        ? `${actor} odłącza pull request ${repository}#${number}`
        : `${actor} odłącza pull request`;
    }
  }
}

/**
 * Scala wpisy aktywności (zdarzenia i komentarze) bez duplikatów według stabilnego klucza `kind:id`
 * w porządku chronologicznym zgodnym z serwerem (`createdAt ASC`, zdarzenia przed komentarzami, `id ASC`).
 */
export function mergeActivityItems(
  existing: readonly IssueActivityItem[],
  incoming: readonly IssueActivityItem[],
): IssueActivityItem[] {
  const byKey = new Map<string, IssueActivityItem>();
  for (const item of existing) {
    byKey.set(`${item.kind}:${item.id}`, item);
  }
  for (const item of incoming) {
    byKey.set(`${item.kind}:${item.id}`, item);
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt < b.createdAt ? -1 : 1;
    }
    const rankA = a.kind === "event" ? 0 : 1;
    const rankB = b.kind === "event" ? 0 : 1;
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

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

/**
 * Zwraca ikonę i klasę koloru dla wyróżnionych wpisów systemowych w skrzynce (`SLA_*`, `DUE_SOON`, `OVERDUE`,
 * `TIMER_AUTO_STOPPED`).
 */
export function getInboxKindPresentation(kind: InboxItemKind): {
  readonly icon: InboxKindIcon | null;
  readonly toneClass: string;
} {
  switch (kind) {
    case "SLA_WARNING":
      return { icon: "timer", toneClass: "text-warning" };
    case "SLA_BREACHED":
      return { icon: "timer-off", toneClass: "text-danger" };
    case "DUE_SOON":
      return { icon: "calendar-clock", toneClass: "text-warning" };
    case "OVERDUE":
      return { icon: "calendar-x", toneClass: "text-danger" };
    case "TIMER_AUTO_STOPPED":
      return { icon: "timer-off", toneClass: "text-text-secondary" };
    default:
      return { icon: null, toneClass: "text-text-secondary" };
  }
}
