import type { PersonListKind, TemplateSubtaskAssigneeKind } from "@kivotasks/contracts";
import type { SlaClock } from "./sla-helpers";
import { shiftBusinessDays } from "./template-subtasks-helpers";

/** Rodzaje list związane z dołączeniem osoby (cała firma albo dział). */
export const PERSON_LIST_JOIN_KINDS = ["COMPANY_JOIN", "TEAM_JOIN"] as const satisfies readonly PersonListKind[];

/** Maksymalna długość tytułu zadania w bazie danych. */
export const PERSON_LIST_TITLE_MAX_LENGTH = 255;

/** Zastępczy napis zamiast imienia i nazwiska po anonimizacji osoby (ADR-0123). */
export const PERSON_LIST_ANONYMIZED_NAME = "osoba zanonimizowana";

/** Zdarzenia Core starsze niż 30 dni nie zakładają nowych list (np. po odtworzeniu kanału). */
export const CORE_EVENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Okres karencji dla zdarzeń Core (15 min): HiraHR zwykle zapisuje umowę chwilę po osobie. */
export const CORE_GRACE_PERIOD_MS = 15 * 60 * 1000;

/** Okno (dni) łączenia list Core z zatrudnieniem HiraHR i unikania duplikatów przy przyjęciu/odejściu. */
export const PERSON_LIST_LINK_WINDOW_DAYS = 60;

/** Okno (dni) późnego przypisywania zadań `PERSON` i `PERSON_MANAGER` po dodaniu konta lub zespołu. */
export const PERSON_LIST_LATE_ASSIGN_WINDOW_DAYS = 90;

/** Najwyżej tyle list jednej firmy przetwarzamy w jednym przebiegu zadania w tle. */
export const PERSON_LISTS_BATCH_LIMIT = 50;

/** Maksymalna liczba prób zadania w tle przed oznaczeniem listy jako `FAILED`. */
export const PERSON_LISTS_MAX_ATTEMPTS = 12;

/** Bazowe opóźnienie ponowienia (30 s) i maksymalne opóźnienie (1 h). */
export const PERSON_LISTS_BASE_BACKOFF_MS = 30_000;
export const PERSON_LISTS_MAX_BACKOFF_MS = 60 * 60_000;

const STRUCTURED_LIST_TITLE_REGEX = /^(.*:\s*)(.+?)(\s+\((?:start|ostatni dzień)\s+\d{1,2}\.\d{2}\.\d{4}\))$/;
const LIST_TITLE_DATE_SUFFIX_REGEX = /^(.*\((?:start|ostatni dzień)\s+)(\d{1,2}\.\d{2}\.\d{4})(\))$/;
const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Czy rodzaj listy dotyczy przyjęcia osoby (`COMPANY_JOIN` albo `TEAM_JOIN`). */
export function isPersonListJoinKind(kind: PersonListKind): boolean {
  return kind === "COMPANY_JOIN" || kind === "TEAM_JOIN";
}

/**
 * Zamienia datę `YYYY-MM-DD` na krótki polski zapis bez zera przed dniem (np. `"2027-01-05"` → `"5.01.2027"`,
 * `"2027-03-31"` → `"31.03.2027"`). Niepoprawną wartość zwraca bez zmian.
 */
export function formatPolishListDate(dateYmd: string): string {
  const match = DATE_ONLY_REGEX.exec(dateYmd);
  if (!match) return dateYmd;
  const [, year, month, day] = match;
  return `${Number(day)}.${month}.${year}`;
}

function truncateTitle(value: string): string {
  return value.length <= PERSON_LIST_TITLE_MAX_LENGTH ? value : value.slice(0, PERSON_LIST_TITLE_MAX_LENGTH).trimEnd();
}

/**
 * Składa tytuł zadania nadrzędnego listy przyjęć albo odejść:
 * `<baseTitle>: <firstName> <lastName> (start 5.01.2027)` albo `(ostatni dzień 31.03.2027)`,
 * przycięty do 255 znaków.
 */
export function buildPersonListTitle(params: {
  readonly baseTitle: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly kind: PersonListKind;
  readonly referenceDate: string;
}): string {
  const base = params.baseTitle.trim();
  const fullName = `${params.firstName} ${params.lastName}`.trim() || "osoba";
  const dateLabel = formatPolishListDate(params.referenceDate);
  const suffix = isPersonListJoinKind(params.kind) ? `(start ${dateLabel})` : `(ostatni dzień ${dateLabel})`;
  return truncateTitle(`${base}: ${fullName} ${suffix}`);
}

/** Podmienia datę w zaplanowanym tytule listy (np. po przesunięciu startu albo ostatniego dnia). */
export function movePersonListTitleDate(plannedTitle: string, nextReferenceDate: string): string {
  const match = LIST_TITLE_DATE_SUFFIX_REGEX.exec(plannedTitle);
  if (!match) return plannedTitle;
  return truncateTitle(`${match[1]}${formatPolishListDate(nextReferenceDate)}${match[3]}`);
}

/** Wyciąga imię i nazwisko z zaplanowanego tytułu listy (`null`, gdy już zanonimizowane albo inny format). */
export function extractPersonNameFromListTitle(plannedTitle: string): string | null {
  const match = STRUCTURED_LIST_TITLE_REGEX.exec(plannedTitle);
  if (!match) return null;
  const name = match[2]!.trim();
  if (!name || name === PERSON_LIST_ANONYMIZED_NAME) return null;
  return name;
}

function truncateAnonymizedStructuredTitle(prefix: string, suffix: string): string {
  const full = `${prefix}${PERSON_LIST_ANONYMIZED_NAME}${suffix}`;
  if (full.length <= PERSON_LIST_TITLE_MAX_LENGTH) return full;
  const availableForPrefix = PERSON_LIST_TITLE_MAX_LENGTH - PERSON_LIST_ANONYMIZED_NAME.length - suffix.length;
  if (availableForPrefix >= 2) {
    const colonPart = ": ";
    const trimmedBase = prefix
      .replace(/:\s*$/, "")
      .slice(0, Math.max(0, availableForPrefix - colonPart.length))
      .trimEnd();
    return `${trimmedBase}${colonPart}${PERSON_LIST_ANONYMIZED_NAME}${suffix}`;
  }
  return truncateTitle(`${PERSON_LIST_ANONYMIZED_NAME}${suffix}`);
}

/**
 * Zamienia imię i nazwisko w `planned_title` na `"osoba zanonimizowana"`.
 * Obsługuje zarówno pełny format z datą (zachowując sufiks daty przy przycięciu), jak i tytuł przycięty do 255 znaków
 * (po ostatnim `": "`).
 */
export function anonymizePlannedTitle(plannedTitle: string): string {
  const match = STRUCTURED_LIST_TITLE_REGEX.exec(plannedTitle);
  if (match) {
    return truncateAnonymizedStructuredTitle(match[1]!, match[3]!);
  }
  const sepIndex = plannedTitle.lastIndexOf(": ");
  if (sepIndex !== -1) {
    return truncateTitle(`${plannedTitle.slice(0, sepIndex + 2)}${PERSON_LIST_ANONYMIZED_NAME}`);
  }
  return plannedTitle;
}

/**
 * Zamienia imię i nazwisko w tytule zapisanym w historii zmian (`before.title` / `after.title`).
 * Najpierw rozpoznaje pełny format listy (działa także dla starszych dat), a w razie potrzeby
 * zastępuje znane imię i nazwisko.
 */
export function anonymizeHistoryTitle(title: string, knownPersonName: string | null): string {
  const match = STRUCTURED_LIST_TITLE_REGEX.exec(title);
  if (match) {
    return truncateAnonymizedStructuredTitle(match[1]!, match[3]!);
  }
  if (knownPersonName && title.includes(knownPersonName)) {
    return truncateTitle(title.split(knownPersonName).join(PERSON_LIST_ANONYMIZED_NAME));
  }
  return title;
}

/**
 * Termin zadania nadrzędnego: najpóźniejszy termin podzadania albo data odniesienia, gdy żadne
 * podzadanie nie ma terminu.
 */
export function computeParentDueDate(subtaskDueDates: readonly (string | null)[], referenceDate: string): string {
  let latest: string | null = null;
  for (const dueDate of subtaskDueDates) {
    if (dueDate !== null && (latest === null || dueDate > latest)) {
      latest = dueDate;
    }
  }
  return latest ?? referenceDate;
}

export interface DirectoryUnitMembershipLike {
  readonly unitId: string;
  readonly employeeId: string;
  readonly accountId: string | null;
  readonly role: "MEMBER" | "LEADER";
}

/**
 * Wybiera kierownika dla zadań `PERSON_MANAGER`:
 * - `TEAM_JOIN`: `LEADER` tej jednostki (`teamId`),
 * - `COMPANY_JOIN` / `COMPANY_LEAVE`: `LEADER` dowolnej jednostki, do której należy osoba.
 * Kandydat musi być członkiem tego zespołu KivoTasks (`assignableAccountIds`) i nigdy nie może być
 * samą osobą z listy. Spośród wielu kandydatów wybieramy najniższe `accountId`.
 */
export function selectPersonManagerAccountId(params: {
  readonly kind: PersonListKind;
  readonly teamId: string;
  readonly personEmployeeId: string;
  readonly personAccountId: string | null;
  readonly assignableAccountIds: ReadonlySet<string>;
  readonly unitMemberships: readonly DirectoryUnitMembershipLike[];
}): string | null {
  const employeeKey = params.personEmployeeId.toLowerCase();
  const personAccountKey = params.personAccountId?.toLowerCase() ?? null;
  const assignable = new Set<string>();
  for (const id of params.assignableAccountIds) {
    assignable.add(id.toLowerCase());
  }

  const targetUnits = new Set<string>();
  if (params.kind === "TEAM_JOIN") {
    targetUnits.add(params.teamId.toLowerCase());
  } else {
    for (const membership of params.unitMemberships) {
      if (membership.employeeId.toLowerCase() === employeeKey) {
        targetUnits.add(membership.unitId.toLowerCase());
      }
    }
  }
  if (targetUnits.size === 0) return null;

  const candidates: string[] = [];
  for (const membership of params.unitMemberships) {
    if (membership.role !== "LEADER") continue;
    if (membership.accountId === null) continue;
    if (!targetUnits.has(membership.unitId.toLowerCase())) continue;
    if (membership.employeeId.toLowerCase() === employeeKey) continue;
    const candidateKey = membership.accountId.toLowerCase();
    if (personAccountKey !== null && candidateKey === personAccountKey) continue;
    if (!assignable.has(candidateKey)) continue;
    candidates.push(membership.accountId);
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const la = a.toLowerCase();
    const lb = b.toLowerCase();
    return la < lb ? -1 : la > lb ? 1 : 0;
  });
  return candidates[0]!;
}

/** Wykładnicze opóźnienie ponowienia zadania w tle: `30 s × 2^previousAttempts`, najwyżej 1 godzina. */
export function computePersonListBackoffMs(previousAttempts: number): number {
  const exponent = Math.max(0, Math.min(20, Math.trunc(previousAttempts)));
  return Math.min(PERSON_LISTS_MAX_BACKOFF_MS, PERSON_LISTS_BASE_BACKOFF_MS * 2 ** exponent);
}

export interface PersonListDateMoveItem {
  readonly issueId: string;
  readonly isParent: boolean;
  readonly isOpen: boolean;
  readonly isDeleted: boolean;
  readonly assigneeKind: TemplateSubtaskAssigneeKind;
  readonly dueOffsetDays: number | null;
  readonly plannedDueDate: string | null;
  readonly currentDueDate: string | null;
}

export interface PersonListTitleUpdate {
  readonly previousTitle: string;
  readonly nextTitle: string;
}

export interface PersonListDueDateUpdate {
  readonly issueId: string;
  readonly previousDueDate: string | null;
  readonly nextDueDate: string | null;
}

export interface PersonListDateMovePlan {
  /** Nowy `planned_title` (bez zmiany, gdy ktoś zmienił tytuł ręcznie). */
  readonly nextPlannedTitle: string | null;
  /** Zmiana tytułu zadania nadrzędnego (`null`, gdy bez zmian albo zmienione ręcznie). */
  readonly titleUpdate: PersonListTitleUpdate | null;
  /** Zmiany terminów otwartych zadań, których nikt nie zmienił ręcznie. */
  readonly dueDateUpdates: readonly PersonListDueDateUpdate[];
}

/**
 * Wylicza zmiany tytułu i terminów po przesunięciu daty odniesienia listy (czysta funkcja bez I/O).
 * Każde pole zmienione ręcznie przez człowieka (różne od `planned_title` albo `planned_due_date`)
 * zostaje nietknięte, łącznie ze swoją wartością `planned_*`.
 */
export function planPersonListDateMove(params: {
  readonly nextReferenceDate: string;
  readonly clock: SlaClock | null;
  readonly plannedTitle: string | null;
  readonly parentTitle: string | null;
  readonly parentOpen: boolean;
  readonly items: readonly PersonListDateMoveItem[];
}): PersonListDateMovePlan {
  let nextPlannedTitle = params.plannedTitle;
  let titleUpdate: PersonListTitleUpdate | null = null;

  if (
    params.parentOpen &&
    params.plannedTitle !== null &&
    params.parentTitle !== null &&
    params.parentTitle === params.plannedTitle
  ) {
    const movedTitle = movePersonListTitleDate(params.plannedTitle, params.nextReferenceDate);
    nextPlannedTitle = movedTitle;
    if (movedTitle !== params.parentTitle) {
      titleUpdate = { previousTitle: params.parentTitle, nextTitle: movedTitle };
    }
  }

  const subtaskNewDueDates: (string | null)[] = [];
  const computedByIssueId = new Map<string, string | null>();

  for (const item of params.items) {
    if (item.isParent || item.isDeleted) continue;
    let nextDueDate: string | null = null;
    if (item.dueOffsetDays !== null) {
      if (item.dueOffsetDays === 0) {
        nextDueDate = params.nextReferenceDate;
      } else {
        if (!params.clock) {
          throw new Error("Brak zegara firmy do wyliczenia przesunięcia terminu podzadania");
        }
        nextDueDate = shiftBusinessDays(params.nextReferenceDate, item.dueOffsetDays, params.clock);
      }
    }
    computedByIssueId.set(item.issueId, nextDueDate);
    subtaskNewDueDates.push(nextDueDate);
  }

  const parentNewDueDate = computeParentDueDate(subtaskNewDueDates, params.nextReferenceDate);
  const dueDateUpdates: PersonListDueDateUpdate[] = [];

  for (const item of params.items) {
    if (!item.isOpen || item.isDeleted) continue;
    const nextDueDate = item.isParent ? parentNewDueDate : (computedByIssueId.get(item.issueId) ?? null);
    if (item.currentDueDate !== item.plannedDueDate) continue;
    if (nextDueDate !== item.currentDueDate) {
      dueDateUpdates.push({
        issueId: item.issueId,
        previousDueDate: item.currentDueDate,
        nextDueDate,
      });
    }
  }

  return { nextPlannedTitle, titleUpdate, dueDateUpdates };
}
