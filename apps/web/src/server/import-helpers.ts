import {
  IMPORT_MAX_NEW_LABELS,
  IMPORT_MAX_PROBLEMS,
  IMPORT_PREVIEW_ROWS,
  type ImportAssigneeMatch,
  type ImportColumn,
  type ImportColumnMapping,
  type ImportLabelMatch,
  type ImportMatchKind,
  type ImportPreview,
  type ImportPreviewRow,
  type ImportProblem,
  type ImportSource,
  type ImportStatusMatch,
  type IssuePriorityValue,
  type WorkflowStateCategory,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { ParsedImportCsv } from "./import-csv";
import { fromWallClock } from "./sla-helpers";

export interface ImportTeamState {
  readonly id: string;
  readonly name: string;
  readonly category: WorkflowStateCategory;
  readonly position: number;
}

export interface ImportTeamLabel {
  readonly id: string;
  readonly name: string;
}

export interface ImportTeamMember {
  readonly accountId: string;
  readonly firstName: string;
  readonly lastName: string;
}

export interface PreparedImportIssue {
  readonly line: number;
  readonly title: string;
  readonly description: string | null;
  readonly stateId: string;
  readonly stateName: string;
  readonly stateCategory: WorkflowStateCategory;
  readonly priority: IssuePriorityValue;
  readonly assigneeAccountId: string | null;
  /** Znormalizowane (małymi literami) nazwy etykiet przypisanych do tego zadania. */
  readonly labelLowerNames: readonly string[];
  readonly dueDate: string | null;
  readonly estimate: number | null;
  readonly createdAt: Date;
  /** Czas zamknięcia albo anulowania dla statusów COMPLETED/CANCELED (już ograniczony do `>= createdAt`). */
  readonly closedAt: Date | null;
  readonly externalKey: string | null;
}

export interface ImportNewLabelSpec {
  readonly lowerName: string;
  readonly name: string;
}

export interface ImportPlan {
  readonly preview: ImportPreview;
  readonly importableIssues: readonly PreparedImportIssue[];
  /** Nowe etykiety wykryte w pliku (w kolejności pierwszego wystąpienia), do weryfikacji limitu i utworzenia. */
  readonly newLabels: readonly ImportNewLabelSpec[];
  /** Wszystkie unikalne etykiety (małe litery -> nazwa kanoniczna) użyte w importowalnych wierszach. */
  readonly usedLabelNamesByLower: ReadonlyMap<string, string>;
}

export interface BuildImportPlanInput {
  readonly fileName: string;
  readonly csv: ParsedImportCsv;
  readonly states: readonly ImportTeamState[];
  readonly labels: readonly ImportTeamLabel[];
  readonly members: readonly ImportTeamMember[];
  readonly timeZone: string;
  readonly now: Date;
  readonly mapping?: ImportColumnMapping;
  readonly statusMap?: Readonly<Record<string, string | null>>;
  readonly assigneeMap?: Readonly<Record<string, string | null>>;
}

const MAX_TITLE_LENGTH = 255;
const MAX_DESCRIPTION_LENGTH = 50_000;
const MAX_EXTERNAL_KEY_LENGTH = 100;
const MAX_LABEL_NAME_LENGTH = 40;
const MAX_LABELS_PER_ISSUE = 50;
const MAX_LABEL_COLUMNS = 20;
const MAX_COLUMN_SAMPLE_LENGTH = 100;
const MAX_COLUMN_SAMPLES = 3;

const TITLE_HEADERS = new Set(["summary", "title", "tytul", "nazwa", "name", "temat", "zadanie"]);
const DESCRIPTION_HEADERS = new Set(["description", "opis"]);
const STATUS_HEADERS = new Set(["status", "stan"]);
const PRIORITY_HEADERS = new Set(["priority", "priorytet"]);
const ASSIGNEE_HEADERS = new Set(["assignee", "osoba", "przypisana osoba", "przypisane do", "wykonawca", "owner"]);
const LABEL_HEADERS = new Set(["labels", "label", "etykiety", "etykieta", "tags", "tagi"]);
const DUE_DATE_HEADERS = new Set(["due date", "due", "termin", "deadline", "data wykonania"]);
const ESTIMATE_HEADERS = new Set(["story points", "story point estimate", "estimate", "szacunek", "punkty"]);
const CREATED_AT_HEADERS = new Set(["created", "created at", "utworzono", "data utworzenia"]);
const COMPLETED_AT_HEADERS = new Set([
  "resolved",
  "resolution date",
  "completed",
  "completed at",
  "zamknieto",
  "data zamkniecia",
]);
const CSV_EXTERNAL_KEY_HEADERS = new Set(["key", "klucz", "id"]);

const STATUS_CATEGORY_BY_NAME: ReadonlyMap<string, WorkflowStateCategory> = new Map([
  // BACKLOG
  ["backlog", "BACKLOG"],
  // UNSTARTED
  ["to do", "UNSTARTED"],
  ["todo", "UNSTARTED"],
  ["open", "UNSTARTED"],
  ["new", "UNSTARTED"],
  ["selected for development", "UNSTARTED"],
  ["do zrobienia", "UNSTARTED"],
  ["nowe", "UNSTARTED"],
  ["otwarte", "UNSTARTED"],
  // STARTED
  ["in progress", "STARTED"],
  ["in review", "STARTED"],
  ["code review", "STARTED"],
  ["review", "STARTED"],
  ["testing", "STARTED"],
  ["w toku", "STARTED"],
  ["w trakcie", "STARTED"],
  ["do sprawdzenia", "STARTED"],
  // COMPLETED
  ["done", "COMPLETED"],
  ["closed", "COMPLETED"],
  ["resolved", "COMPLETED"],
  ["complete", "COMPLETED"],
  ["completed", "COMPLETED"],
  ["zrobione", "COMPLETED"],
  ["gotowe", "COMPLETED"],
  ["zamkniete", "COMPLETED"],
  ["zakonczone", "COMPLETED"],
  // CANCELED
  ["canceled", "CANCELED"],
  ["cancelled", "CANCELED"],
  ["won't do", "CANCELED"],
  ["wont do", "CANCELED"],
  ["rejected", "CANCELED"],
  ["duplicate", "CANCELED"],
  ["anulowane", "CANCELED"],
  ["odrzucone", "CANCELED"],
]);

const PRIORITY_BY_NAME: ReadonlyMap<string, IssuePriorityValue> = new Map([
  ["highest", 1],
  ["blocker", 1],
  ["critical", 1],
  ["urgent", 1],
  ["pilny", 1],
  ["najwyzszy", 1],
  ["1", 1],
  ["high", 2],
  ["wysoki", 2],
  ["2", 2],
  ["medium", 3],
  ["normal", 3],
  ["sredni", 3],
  ["normalny", 3],
  ["3", 3],
  ["low", 4],
  ["lowest", 4],
  ["minor", 4],
  ["trivial", 4],
  ["niski", 4],
  ["najnizszy", 4],
  ["4", 4],
  ["none", 0],
  ["no priority", 0],
  ["brak", 0],
  ["0", 0],
]);

const ENGLISH_MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** Normalizuje napis do porównań: trim, małe litery, bez znaków diakrytycznych (w tym `ł` -> `l`), pojedyncze spacje. */
export function normalizeImportText(value: string): string {
  return value
    .replace(/[łŁ]/g, "l")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

/** Normalizuje nazwę nagłówka kolumny, dodatkowo rozwijając `Custom field (X)` -> `X`. */
export function normalizeImportHeader(header: string): string {
  const normalized = normalizeImportText(header);
  const customMatch = /^custom field \((.+)\)$/.exec(normalized);
  if (customMatch) {
    return customMatch[1]!.trim();
  }
  return normalized;
}

/** Rozpoznaje źródło importu: `JIRA`, gdy nagłówki zawierają jednocześnie `summary` i `issue key`, inaczej `CSV`. */
export function detectImportSource(rawHeaders: readonly string[]): ImportSource {
  const normalized = new Set(rawHeaders.map(normalizeImportHeader));
  return normalized.has("summary") && normalized.has("issue key") ? "JIRA" : "CSV";
}

function findFirstMatchingColumn(normalizedHeaders: readonly string[], candidates: ReadonlySet<string>): number | null {
  for (let i = 0; i < normalizedHeaders.length; i += 1) {
    if (candidates.has(normalizedHeaders[i]!)) {
      return i;
    }
  }
  return null;
}

/** Automatyczne dopasowanie kolumn po nagłówkach (pierwsza pasująca wygrywa; etykiety biorą wszystkie pasujące). */
export function autoMapImportColumns(rawHeaders: readonly string[], source: ImportSource): ImportColumnMapping {
  const normalizedHeaders = rawHeaders.map(normalizeImportHeader);

  const labels: number[] = [];
  for (let i = 0; i < normalizedHeaders.length; i += 1) {
    if (LABEL_HEADERS.has(normalizedHeaders[i]!) && labels.length < MAX_LABEL_COLUMNS) {
      labels.push(i);
    }
  }

  let externalKey = normalizedHeaders.indexOf("issue key");
  if (externalKey === -1) {
    externalKey = source === "CSV" ? (findFirstMatchingColumn(normalizedHeaders, CSV_EXTERNAL_KEY_HEADERS) ?? -1) : -1;
  }

  return {
    title: findFirstMatchingColumn(normalizedHeaders, TITLE_HEADERS),
    description: findFirstMatchingColumn(normalizedHeaders, DESCRIPTION_HEADERS),
    status: findFirstMatchingColumn(normalizedHeaders, STATUS_HEADERS),
    priority: findFirstMatchingColumn(normalizedHeaders, PRIORITY_HEADERS),
    assignee: findFirstMatchingColumn(normalizedHeaders, ASSIGNEE_HEADERS),
    labels,
    dueDate: findFirstMatchingColumn(normalizedHeaders, DUE_DATE_HEADERS),
    estimate: findFirstMatchingColumn(normalizedHeaders, ESTIMATE_HEADERS),
    createdAt: findFirstMatchingColumn(normalizedHeaders, CREATED_AT_HEADERS),
    completedAt: findFirstMatchingColumn(normalizedHeaders, COMPLETED_AT_HEADERS),
    externalKey: externalKey === -1 ? null : externalKey,
  };
}

function validateColumnMapping(mapping: ImportColumnMapping, columnCount: number): void {
  const singleIndexes = [
    mapping.title,
    mapping.description,
    mapping.status,
    mapping.priority,
    mapping.assignee,
    mapping.dueDate,
    mapping.estimate,
    mapping.createdAt,
    mapping.completedAt,
    mapping.externalKey,
  ];
  for (const idx of singleIndexes) {
    if (idx !== null && (idx < 0 || idx >= columnCount)) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "mapping", message: "Wybrana kolumna nie istnieje w pliku" },
      ]);
    }
  }
  for (const idx of mapping.labels) {
    if (idx < 0 || idx >= columnCount) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "mapping", message: "Wybrana kolumna etykiet nie istnieje w pliku" },
      ]);
    }
  }
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

interface ParsedTimePart {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
  /** Przesunięcie UTC w minutach (`+120` dla `+02:00`, `0` dla `Z`); `null` oznacza czas lokalny firmy. */
  readonly offsetMinutes: number | null;
}

function parseTimePart(raw: string): ParsedTimePart | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  // Format 12-godzinny z AM/PM (np. "2:30 PM", "12:05:10 AM")
  const amPmMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i.exec(trimmed);
  if (amPmMatch) {
    const rawHour = Number(amPmMatch[1]);
    const minute = Number(amPmMatch[2]);
    const second = amPmMatch[3] ? Number(amPmMatch[3]) : 0;
    const meridiem = amPmMatch[4]!.toUpperCase();
    if (rawHour < 1 || rawHour > 12 || minute > 59 || second > 59) return null;
    const hour = meridiem === "AM" ? (rawHour === 12 ? 0 : rawHour) : rawHour === 12 ? 12 : rawHour + 12;
    return { hour, minute, second, millisecond: 0, offsetMinutes: null };
  }

  // Format 24-godzinny z opcjonalnymi milisekundami i strefą (Z albo ±HH:MM / ±HHMM)
  const isoMatch = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(trimmed);
  if (!isoMatch) return null;

  const hour = Number(isoMatch[1]);
  const minute = Number(isoMatch[2]);
  const second = isoMatch[3] ? Number(isoMatch[3]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const frac = isoMatch[4] ? isoMatch[4].slice(0, 3).padEnd(3, "0") : "0";
  const millisecond = Number(frac);

  const tzPart = isoMatch[5];
  let offsetMinutes: number | null = null;
  if (tzPart) {
    if (tzPart.toUpperCase() === "Z") {
      offsetMinutes = 0;
    } else {
      const sign = tzPart[0] === "-" ? -1 : 1;
      const digits = tzPart.slice(1).replace(":", "");
      const tzHour = Number(digits.slice(0, 2));
      const tzMinute = Number(digits.slice(2, 4));
      if (tzHour > 23 || tzMinute > 59) return null;
      offsetMinutes = sign * (tzHour * 60 + tzMinute);
    }
  }

  return { hour, minute, second, millisecond, offsetMinutes };
}

interface ParsedDateComponents {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly ymd: string;
  readonly time: ParsedTimePart | null;
}

function parseDateComponents(raw: string): ParsedDateComponents | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  let year: number;
  let month: number;
  let day: number;
  let timeRaw: string | undefined;

  // 1. YYYY-MM-DD z opcjonalną godziną po spacji albo `T`
  const isoDate = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(.+))?$/.exec(trimmed);
  if (isoDate) {
    year = Number(isoDate[1]);
    month = Number(isoDate[2]);
    day = Number(isoDate[3]);
    timeRaw = isoDate[4];
  } else {
    // 2. DD.MM.YYYY z opcjonalną godziną
    const dotDate = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(.+))?$/.exec(trimmed);
    if (dotDate) {
      day = Number(dotDate[1]);
      month = Number(dotDate[2]);
      year = Number(dotDate[3]);
      timeRaw = dotDate[4];
    } else {
      // 3. DD/MM/YYYY z opcjonalną godziną
      const slashDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(.+))?$/.exec(trimmed);
      if (slashDate) {
        day = Number(slashDate[1]);
        month = Number(slashDate[2]);
        year = Number(slashDate[3]);
        timeRaw = slashDate[4];
      } else {
        // 4. Domyślny format Jiry: DD/Mon/YY [h:mm AM/PM] albo DD/Mon/YYYY
        const jiraDate = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{2}|\d{4})(?:\s+(.+))?$/.exec(trimmed);
        if (!jiraDate) return null;
        const monthNum = ENGLISH_MONTHS[jiraDate[2]!.toLowerCase()];
        if (!monthNum) return null;
        day = Number(jiraDate[1]);
        month = monthNum;
        const rawYear = jiraDate[3]!;
        year = rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
        timeRaw = jiraDate[4];
      }
    }
  }

  if (!isRealCalendarDate(year, month, day)) {
    return null;
  }

  let time: ParsedTimePart | null = null;
  if (timeRaw !== undefined) {
    time = parseTimePart(timeRaw);
    if (!time) return null;
  }

  return { year, month, day, ymd: formatYmd(year, month, day), time };
}

/** Parsuje termin zadania (`YYYY-MM-DD`, rok 1970-2100); niepoprawna wartość daje `null`. */
export function parseImportDueDate(raw: string): string | null {
  const parsed = parseDateComponents(raw);
  if (!parsed) return null;
  if (parsed.year < 1970 || parsed.year > 2100) return null;
  return parsed.ymd;
}

const MIN_TIMESTAMP_UTC_MS = Date.UTC(2000, 0, 1, 0, 0, 0, 0);

/**
 * Parsuje datę i godzinę (`createdAt`, `completedAt`) w strefie czasowej firmy (albo dokładny czas ISO z `Z`/offsetem).
 * Zwraca `null`, gdy format jest niepoprawny albo data jest sprzed 2000-01-01; przyszłe daty przycina do `now`.
 */
export function parseImportTimestamp(raw: string, timeZone: string, now: Date): Date | null {
  const parsed = parseDateComponents(raw);
  if (!parsed) return null;

  let instant: Date;
  if (parsed.time && parsed.time.offsetMinutes !== null) {
    const utcMs =
      Date.UTC(
        parsed.year,
        parsed.month - 1,
        parsed.day,
        parsed.time.hour,
        parsed.time.minute,
        parsed.time.second,
        parsed.time.millisecond,
      ) -
      parsed.time.offsetMinutes * 60_000;
    instant = new Date(utcMs);
    if (instant.getTime() < MIN_TIMESTAMP_UTC_MS) {
      return null;
    }
  } else {
    if (parsed.year < 2000) {
      return null;
    }
    const clock = {
      date: parsed.ymd,
      hour: parsed.time?.hour ?? 0,
      minute: parsed.time?.minute ?? 0,
      second: parsed.time?.second ?? 0,
      millisecond: parsed.time?.millisecond ?? 0,
    };
    instant = fromWallClock(clock, timeZone);
  }

  if (Number.isNaN(instant.getTime())) return null;
  return instant.getTime() > now.getTime() ? now : instant;
}

/** Parsuje szacunek (liczba z `.` albo `,`, zaokrąglona do całkowitej w zakresie 0-100). */
export function parseImportEstimate(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed.replace(",", "."));
  if (!Number.isFinite(num) || num < 0) return null;
  const rounded = Math.round(num);
  if (rounded < 0 || rounded > 100) return null;
  return rounded === 0 ? 0 : rounded;
}

/** Parsuje priorytet zadania (nazwy polskie, angielskie, z Jiry albo cyfry 0-4). */
export function parseImportPriority(raw: string): { readonly value: IssuePriorityValue; readonly valid: boolean } {
  const normalized = normalizeImportText(raw);
  if (normalized.length === 0) {
    return { value: 0, valid: true };
  }
  const matched = PRIORITY_BY_NAME.get(normalized);
  if (matched !== undefined) {
    return { value: matched, valid: true };
  }
  return { value: 0, valid: false };
}

function findDefaultTeamState(states: readonly ImportTeamState[]): ImportTeamState {
  const backlog = states.find((state) => state.category === "BACKLOG");
  if (backlog) return backlog;
  const unstarted = states.find((state) => state.category === "UNSTARTED");
  if (unstarted) return unstarted;
  throw new ApiFailure(409, "CONFLICT", "Zespół nie ma domyślnego statusu zadania");
}

function buildColumnsSummary(csv: ParsedImportCsv): ImportColumn[] {
  return csv.headers.map((rawHeader, index) => {
    const trimmedHeader = rawHeader.trim();
    const header = trimmedHeader.length > 0 ? trimmedHeader : `Kolumna ${index + 1}`;
    const samples: string[] = [];
    for (const row of csv.rows) {
      const cell = (row[index] ?? "").trim();
      if (cell.length === 0) continue;
      samples.push(cell.length > MAX_COLUMN_SAMPLE_LENGTH ? cell.slice(0, MAX_COLUMN_SAMPLE_LENGTH) : cell);
      if (samples.length >= MAX_COLUMN_SAMPLES) break;
    }
    return { index, header, samples };
  });
}

/**
 * Buduje kompletny plan i podgląd importu dla danego pliku, ustawień mapowania i danych zespołu.
 * Używane identycznie przez `POST /imports/preview` oraz `POST /imports`.
 */
export function buildImportPlan(input: BuildImportPlanInput): ImportPlan {
  const { fileName, csv, timeZone, now } = input;
  const activeStates = input.states
    .filter((state) => state.category !== "TRIAGE")
    .sort((a, b) => a.position - b.position);

  const defaultState = findDefaultTeamState(activeStates);
  const stateById = new Map<string, ImportTeamState>();
  const stateByNormalizedName = new Map<string, ImportTeamState>();
  const firstStateByCategory = new Map<WorkflowStateCategory, ImportTeamState>();

  for (const state of activeStates) {
    stateById.set(state.id.toLowerCase(), state);
    const norm = normalizeImportText(state.name);
    if (!stateByNormalizedName.has(norm)) {
      stateByNormalizedName.set(norm, state);
    }
    if (!firstStateByCategory.has(state.category)) {
      firstStateByCategory.set(state.category, state);
    }
  }

  // Walidacja statusMap (każdy wskazany stateId musi należeć do aktywnych statusów spoza TRIAGE)
  const statusMap = input.statusMap ?? {};
  for (const stateId of Object.values(statusMap)) {
    if (stateId !== null && !stateById.has(stateId.toLowerCase())) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "statusMap", message: "Wybrany status nie należy do aktywnych statusów zespołu" },
      ]);
    }
  }

  // Indeks członków zespołu do dopasowania po imieniu i nazwisku (wyłącznie jednoznaczne dopasowanie)
  const memberAccountIds = new Set<string>();
  const membersByNormalizedName = new Map<string, Set<string>>();
  for (const member of input.members) {
    const accountId = member.accountId.toLowerCase();
    memberAccountIds.add(accountId);
    const firstLast = normalizeImportText(`${member.firstName} ${member.lastName}`);
    const lastFirst = normalizeImportText(`${member.lastName} ${member.firstName}`);
    for (const key of [firstLast, lastFirst]) {
      if (key.length === 0) continue;
      let ids = membersByNormalizedName.get(key);
      if (!ids) {
        ids = new Set();
        membersByNormalizedName.set(key, ids);
      }
      ids.add(accountId);
    }
  }

  // Walidacja assigneeMap (każde wskazane konto musi być na liście członków zespołu)
  const assigneeMap = input.assigneeMap ?? {};
  for (const accountId of Object.values(assigneeMap)) {
    if (accountId !== null && !memberAccountIds.has(accountId.toLowerCase())) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "assigneeMap", message: "Wybrana osoba nie należy do tego zespołu" },
      ]);
    }
  }

  // Indeks istniejących etykiet zespołu po nazwie małymi literami
  const existingLabelByLower = new Map<string, ImportTeamLabel>();
  for (const label of input.labels) {
    existingLabelByLower.set(label.name.toLowerCase(), label);
  }

  const source = detectImportSource(csv.headers);
  const mapping = input.mapping ?? autoMapImportColumns(csv.headers, source);
  validateColumnMapping(mapping, csv.headers.length);

  const columns = buildColumnsSummary(csv);
  const problems: ImportProblem[] = [];

  const titleMissingColumn = mapping.title === null;
  if (titleMissingColumn) {
    problems.push({
      line: 1,
      field: "title",
      severity: "ERROR",
      message: "Wybierz kolumnę z tytułem zadania",
    });
  }

  const statusMatches = new Map<string, { state: ImportTeamState; match: ImportMatchKind; count: number }>();
  const assigneeMatches = new Map<string, { accountId: string | null; match: ImportMatchKind; count: number }>();
  const labelAgg = new Map<string, { name: string; labelId: string | null; count: number }>();

  const resolveStatus = (rawValue: string): ImportTeamState => {
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) return defaultState;

    const cached = statusMatches.get(trimmed);
    if (cached) {
      cached.count += 1;
      return cached.state;
    }

    let state: ImportTeamState = defaultState;
    let match: ImportMatchKind = "NONE";

    if (Object.prototype.hasOwnProperty.call(statusMap, trimmed)) {
      const mappedId = statusMap[trimmed] ?? null;
      state = mappedId !== null ? stateById.get(mappedId.toLowerCase())! : defaultState;
      match = "MANUAL";
    } else {
      const norm = normalizeImportText(trimmed);
      const byName = stateByNormalizedName.get(norm);
      if (byName) {
        state = byName;
        match = "NAME";
      } else {
        const category = STATUS_CATEGORY_BY_NAME.get(norm);
        const byCategory = category ? firstStateByCategory.get(category) : undefined;
        if (byCategory) {
          state = byCategory;
          match = "CATEGORY";
        }
      }
    }

    statusMatches.set(trimmed, { state, match, count: 1 });
    return state;
  };

  const resolveAssignee = (rawValue: string): string | null => {
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) return null;

    const cached = assigneeMatches.get(trimmed);
    if (cached) {
      cached.count += 1;
      return cached.accountId;
    }

    let accountId: string | null = null;
    let match: ImportMatchKind = "NONE";

    if (Object.prototype.hasOwnProperty.call(assigneeMap, trimmed)) {
      const mapped = assigneeMap[trimmed] ?? null;
      accountId = mapped !== null ? mapped.toLowerCase() : null;
      match = "MANUAL";
    } else {
      const norm = normalizeImportText(trimmed);
      const candidates = membersByNormalizedName.get(norm);
      if (candidates && candidates.size === 1) {
        accountId = [...candidates][0]!;
        match = "NAME";
      }
    }

    assigneeMatches.set(trimmed, { accountId, match, count: 1 });
    return accountId;
  };

  const previewRows: ImportPreviewRow[] = [];
  const importableIssues: PreparedImportIssue[] = [];
  const usedLabelNamesByLower = new Map<string, string>();
  let skippedCount = 0;

  for (let rowIdx = 0; rowIdx < csv.rows.length; rowIdx += 1) {
    const row = csv.rows[rowIdx]!;
    const line = rowIdx + 2;
    let skipped = titleMissingColumn;

    // 1. Tytuł
    let title = "";
    if (!titleMissingColumn) {
      const rawTitle = row[mapping.title!] ?? "";
      const cleanedTitle = rawTitle.replace(/\r\n|\r|\n/g, " ").trim();
      if (cleanedTitle.length === 0) {
        skipped = true;
        problems.push({
          line,
          field: "title",
          severity: "ERROR",
          message: "Brak tytułu",
        });
      } else if (cleanedTitle.length > MAX_TITLE_LENGTH) {
        title = cleanedTitle.slice(0, MAX_TITLE_LENGTH);
        problems.push({
          line,
          field: "title",
          severity: "WARNING",
          message: `Tytuł został skrócony do ${MAX_TITLE_LENGTH} znaków`,
        });
      } else {
        title = cleanedTitle;
      }
    }

    // 2. Opis
    let description: string | null = null;
    if (mapping.description !== null) {
      const trimmedDesc = (row[mapping.description] ?? "").trim();
      if (trimmedDesc.length > MAX_DESCRIPTION_LENGTH) {
        description = trimmedDesc.slice(0, MAX_DESCRIPTION_LENGTH);
        problems.push({
          line,
          field: "description",
          severity: "WARNING",
          message: "Opis został skrócony do 50 000 znaków",
        });
      } else if (trimmedDesc.length > 0) {
        description = trimmedDesc;
      }
    }

    // 3. Status
    const state = mapping.status !== null ? resolveStatus(row[mapping.status] ?? "") : defaultState;

    // 4. Priorytet
    let priority: IssuePriorityValue = 0;
    if (mapping.priority !== null) {
      const parsedPriority = parseImportPriority(row[mapping.priority] ?? "");
      priority = parsedPriority.value;
      if (!parsedPriority.valid) {
        problems.push({
          line,
          field: "priority",
          severity: "WARNING",
          message: "Nieznany priorytet, ustawiono brak",
        });
      }
    }

    // 5. Osoba przypisana
    const assigneeAccountId = mapping.assignee !== null ? resolveAssignee(row[mapping.assignee] ?? "") : null;

    // 6. Etykiety (wiele kolumn, podział po `,` i `;`, bez powtórzeń bez względu na wielkość liter)
    const rowLabelNames: string[] = [];
    const rowLabelLowerNames: string[] = [];
    if (mapping.labels.length > 0) {
      const seenLower = new Set<string>();
      let overflowWarned = false;
      for (const colIdx of mapping.labels) {
        const cell = row[colIdx] ?? "";
        if (cell.trim().length === 0) continue;
        for (const part of cell.split(/[,;]/)) {
          const name = part.trim();
          if (name.length === 0) continue;
          if (name.length > MAX_LABEL_NAME_LENGTH) {
            problems.push({
              line,
              field: "labels",
              severity: "WARNING",
              message: `Etykieta przekracza ${MAX_LABEL_NAME_LENGTH} znaków i została pominięta`,
            });
            continue;
          }
          const lower = name.toLowerCase();
          if (seenLower.has(lower)) continue;
          if (rowLabelNames.length >= MAX_LABELS_PER_ISSUE) {
            if (!overflowWarned) {
              overflowWarned = true;
              problems.push({
                line,
                field: "labels",
                severity: "WARNING",
                message: `Zadanie może mieć najwyżej ${MAX_LABELS_PER_ISSUE} etykiet, nadmiarowe zostały pominięte`,
              });
            }
            continue;
          }
          seenLower.add(lower);

          let agg = labelAgg.get(lower);
          if (!agg) {
            const existing = existingLabelByLower.get(lower);
            agg = {
              name: existing ? existing.name : name,
              labelId: existing ? existing.id : null,
              count: 0,
            };
            labelAgg.set(lower, agg);
          }
          agg.count += 1;
          rowLabelNames.push(agg.name);
          rowLabelLowerNames.push(lower);
        }
      }
    }

    // 7. Termin wykonania
    let dueDate: string | null = null;
    if (mapping.dueDate !== null) {
      const rawDue = (row[mapping.dueDate] ?? "").trim();
      if (rawDue.length > 0) {
        const parsedDue = parseImportDueDate(rawDue);
        if (parsedDue === null) {
          problems.push({
            line,
            field: "dueDate",
            severity: "WARNING",
            message: "Niepoprawna data terminu, pominięto",
          });
        } else {
          dueDate = parsedDue;
        }
      }
    }

    // 8. Szacunek
    let estimate: number | null = null;
    if (mapping.estimate !== null) {
      const rawEstimate = (row[mapping.estimate] ?? "").trim();
      if (rawEstimate.length > 0) {
        const parsedEstimate = parseImportEstimate(rawEstimate);
        if (parsedEstimate === null) {
          problems.push({
            line,
            field: "estimate",
            severity: "WARNING",
            message: "Niepoprawny szacunek, pominięto",
          });
        } else {
          estimate = parsedEstimate;
        }
      }
    }

    // 9. Data utworzenia
    let createdAt = now;
    if (mapping.createdAt !== null) {
      const rawCreated = (row[mapping.createdAt] ?? "").trim();
      if (rawCreated.length > 0) {
        const parsedCreated = parseImportTimestamp(rawCreated, timeZone, now);
        if (parsedCreated === null) {
          problems.push({
            line,
            field: "createdAt",
            severity: "WARNING",
            message: "Niepoprawna data utworzenia, użyto bieżącego czasu",
          });
        } else {
          createdAt = parsedCreated;
        }
      }
    }

    // 10. Data zamknięcia / anulowania (używana wyłącznie dla statusów COMPLETED i CANCELED)
    let closedAt: Date | null = null;
    if (state.category === "COMPLETED" || state.category === "CANCELED") {
      let resolvedClosed = now;
      if (mapping.completedAt !== null) {
        const rawCompleted = (row[mapping.completedAt] ?? "").trim();
        if (rawCompleted.length > 0) {
          const parsedCompleted = parseImportTimestamp(rawCompleted, timeZone, now);
          if (parsedCompleted === null) {
            problems.push({
              line,
              field: "completedAt",
              severity: "WARNING",
              message: "Niepoprawna data zamknięcia, użyto bieżącego czasu",
            });
          } else {
            resolvedClosed = parsedCompleted;
          }
        }
      }
      closedAt = resolvedClosed.getTime() < createdAt.getTime() ? createdAt : resolvedClosed;
    }

    // 11. Klucz zewnętrzny
    let externalKey: string | null = null;
    if (mapping.externalKey !== null) {
      const trimmedKey = (row[mapping.externalKey] ?? "").trim();
      if (trimmedKey.length > MAX_EXTERNAL_KEY_LENGTH) {
        externalKey = trimmedKey.slice(0, MAX_EXTERNAL_KEY_LENGTH);
        problems.push({
          line,
          field: "externalKey",
          severity: "WARNING",
          message: `Klucz zewnętrzny został skrócony do ${MAX_EXTERNAL_KEY_LENGTH} znaków`,
        });
      } else if (trimmedKey.length > 0) {
        externalKey = trimmedKey;
      }
    }

    if (previewRows.length < IMPORT_PREVIEW_ROWS) {
      previewRows.push({
        line,
        title,
        stateId: state.id,
        priority,
        assigneeAccountId,
        labels: rowLabelNames,
        dueDate,
        estimate,
        externalKey,
        skipped,
      });
    }

    if (skipped) {
      skippedCount += 1;
    } else {
      for (let i = 0; i < rowLabelLowerNames.length; i += 1) {
        const lower = rowLabelLowerNames[i]!;
        if (!usedLabelNamesByLower.has(lower)) {
          usedLabelNamesByLower.set(lower, rowLabelNames[i]!);
        }
      }
      importableIssues.push({
        line,
        title,
        description,
        stateId: state.id,
        stateName: state.name,
        stateCategory: state.category,
        priority,
        assigneeAccountId,
        labelLowerNames: rowLabelLowerNames,
        dueDate,
        estimate,
        createdAt,
        closedAt,
        externalKey,
      });
    }
  }

  const statuses: ImportStatusMatch[] = [...statusMatches.entries()]
    .map(([value, entry]) => ({
      value,
      count: entry.count,
      stateId: entry.state.id,
      match: entry.match,
    }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "pl"));

  const assignees: ImportAssigneeMatch[] = [...assigneeMatches.entries()]
    .map(([value, entry]) => ({
      value,
      count: entry.count,
      accountId: entry.accountId,
      match: entry.match,
    }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "pl"));

  const labels: ImportLabelMatch[] = [...labelAgg.values()]
    .map((entry) => ({
      name: entry.name,
      count: entry.count,
      labelId: entry.labelId,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "pl"));

  const newLabels: ImportNewLabelSpec[] = [];
  for (const [lowerName, entry] of labelAgg.entries()) {
    if (entry.labelId === null) {
      newLabels.push({ lowerName, name: entry.name });
    }
  }

  if (newLabels.length > IMPORT_MAX_NEW_LABELS) {
    problems.push({
      line: 1,
      field: "labels",
      severity: "ERROR",
      message: `Import utworzyłby ponad ${IMPORT_MAX_NEW_LABELS} nowych etykiet`,
    });
  }

  problems.sort((a, b) => {
    if (a.line !== b.line) return a.line - b.line;
    if (a.severity !== b.severity) return a.severity === "ERROR" ? -1 : 1;
    return 0;
  });

  const preview: ImportPreview = {
    source,
    fileName,
    fileSize: csv.fileSize,
    delimiter: csv.delimiter,
    rowCount: csv.rows.length,
    columns,
    mapping,
    statuses,
    assignees,
    labels,
    rows: previewRows,
    importableCount: importableIssues.length,
    skippedCount,
    problems: problems.slice(0, IMPORT_MAX_PROBLEMS),
    problemCount: problems.length,
  };

  return {
    preview,
    importableIssues,
    newLabels,
    usedLabelNamesByLower,
  };
}
