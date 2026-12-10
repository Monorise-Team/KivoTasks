import {
  COLOR_TOKENS,
  ISSUE_GROUP_BY_OPTIONS,
  ISSUE_PRIORITIES,
  ISSUE_PRIORITY_LABELS,
  ISSUE_SLA_FILTERS,
  ISSUE_SORT_OPTIONS,
  WORKFLOW_STATE_CATEGORIES,
  type ColorToken,
  type CompanyDayOff,
  type CoreUnitType,
  type IssueCycleSummary,
  type IssueGroupBy,
  type IssueLabelSummary,
  type IssueListItem,
  type IssueListQuery,
  type IssuePriorityValue,
  type IssueProjectSummary,
  type IssueRelationViewType,
  type IssueSlaFilter,
  type IssueSort,
  type MemberAbsence,
  type TeamMember,
  type WorkflowState,
  type WorkflowStateCategory,
} from "@kivotasks/client";

export const WORKFLOW_CATEGORY_ORDER: Record<WorkflowStateCategory, number> = {
  TRIAGE: 0,
  BACKLOG: 1,
  UNSTARTED: 2,
  STARTED: 3,
  COMPLETED: 4,
  CANCELED: 5,
};

export const WORKFLOW_CATEGORY_LABELS: Record<WorkflowStateCategory, string> = {
  TRIAGE: "Triage",
  BACKLOG: "Backlog",
  UNSTARTED: "Do zrobienia",
  STARTED: "W toku",
  COMPLETED: "Zrobione",
  CANCELED: "Anulowane",
};

export const ISSUE_SORT_LABELS: Record<IssueSort, string> = {
  updated: "Ostatnio zmienione",
  created: "Najnowsze",
  priority: "Priorytet",
  dueDate: "Termin",
  manual: "Kolejność ręczna",
  sla: "Termin SLA",
};

export const ISSUE_GROUP_BY_LABELS: Record<IssueGroupBy, string> = {
  status: "Status",
  assignee: "Osoba",
  priority: "Priorytet",
  project: "Projekt",
  cycle: "Cykl",
  label: "Etykieta",
  none: "Bez grupowania",
};

export const ISSUE_RELATION_LABELS: Record<IssueRelationViewType, string> = {
  BLOCKS: "Blokuje",
  BLOCKED_BY: "Blokowane przez",
  RELATED: "Powiązane z",
  DUPLICATE: "Duplikat",
};

export const CORE_UNIT_TYPE_LABELS: Record<CoreUnitType, string> = {
  BRANCH: "Oddział",
  DEPARTMENT: "Dział",
  TEAM: "Zespół",
};

/** Kolejność priorytetów zgodna z Linear (0 brak, 1 pilny, 2 wysoki, 3 średni, 4 niski). */
export const LINEAR_PRIORITY_OPTIONS: readonly IssuePriorityValue[] = ISSUE_PRIORITIES;

export const PRIORITY_FILTER_OPTIONS: readonly IssuePriorityValue[] = [1, 2, 3, 4, 0];

export function formatPriorityLabel(priority: number): string {
  return ISSUE_PRIORITY_LABELS[priority as IssuePriorityValue] ?? ISSUE_PRIORITY_LABELS[0];
}

export const COLOR_TOKEN_LABELS: Record<ColorToken, string> = {
  gray: "Szary",
  blue: "Niebieski",
  cyan: "Błękitny",
  teal: "Morski",
  green: "Zielony",
  yellow: "Żółty",
  orange: "Pomarańczowy",
  red: "Czerwony",
  pink: "Różowy",
  purple: "Fioletowy",
};

export interface ColorTokenStyle {
  readonly dot: string;
  readonly text: string;
  readonly badge: string;
}

/**
 * Mapowanie nazwanych tokenów kolorów (`ColorToken`) na klasy Tailwind i zmienne motywu `@monorise-team/tokens`,
 * bez wpisywania kolorów szesnastkowych na sztywno.
 */
export const COLOR_TOKEN_STYLES: Record<ColorToken, ColorTokenStyle> = {
  gray: {
    dot: "bg-text-tertiary",
    text: "text-text-secondary",
    badge: "border-border-primary bg-bg-tertiary text-text-secondary",
  },
  blue: {
    dot: "bg-blue-600 dark:bg-blue-400",
    text: "text-blue-700 dark:text-blue-300",
    badge: "border-blue-500/30 bg-blue-500/15 text-blue-700 dark:text-blue-300",
  },
  cyan: {
    dot: "bg-cyan-600 dark:bg-cyan-400",
    text: "text-cyan-700 dark:text-cyan-300",
    badge: "border-cyan-500/30 bg-cyan-500/15 text-cyan-700 dark:text-cyan-300",
  },
  teal: {
    dot: "bg-teal-600 dark:bg-teal-400",
    text: "text-teal-700 dark:text-teal-300",
    badge: "border-teal-500/30 bg-teal-500/15 text-teal-700 dark:text-teal-300",
  },
  green: {
    dot: "bg-success",
    text: "text-success",
    badge: "border-success/30 bg-success/15 text-success",
  },
  yellow: {
    dot: "bg-warning",
    text: "text-warning",
    badge: "border-warning/30 bg-warning/15 text-warning",
  },
  orange: {
    dot: "bg-orange-600 dark:bg-orange-400",
    text: "text-orange-700 dark:text-orange-300",
    badge: "border-orange-500/30 bg-orange-500/15 text-orange-700 dark:text-orange-300",
  },
  red: {
    dot: "bg-danger",
    text: "text-danger",
    badge: "border-danger/30 bg-danger/15 text-danger",
  },
  pink: {
    dot: "bg-pink-600 dark:bg-pink-400",
    text: "text-pink-700 dark:text-pink-300",
    badge: "border-pink-500/30 bg-pink-500/15 text-pink-700 dark:text-pink-300",
  },
  purple: {
    dot: "bg-purple-600 dark:bg-purple-400",
    text: "text-purple-700 dark:text-purple-300",
    badge: "border-purple-500/30 bg-purple-500/15 text-purple-700 dark:text-purple-300",
  },
};

export function getColorTokenStyle(color: ColorToken): ColorTokenStyle {
  return COLOR_TOKEN_STYLES[color] ?? COLOR_TOKEN_STYLES.gray;
}

export function isColorToken(value: string): value is ColorToken {
  return (COLOR_TOKENS as readonly string[]).includes(value);
}

// ── Formatowanie dat i osób ──────────────────────────────────────────────────

export function formatMemberName(member: Pick<TeamMember, "firstName" | "lastName">): string {
  return `${member.firstName} ${member.lastName}`.trim();
}

export function formatAbsenceShortDate(dateYmd: string, todayYmd = todayDateOnlyString()): string {
  const parts = dateYmd.split("-");
  if (parts.length !== 3) return dateYmd;
  const [year, month, day] = parts;
  if (!year || !month || !day) return dateYmd;
  return year === todayYmd.slice(0, 4) ? `${day}.${month}` : `${day}.${month}.${year}`;
}

export function isMemberAbsenceCurrent(absence: MemberAbsence, todayYmd = todayDateOnlyString()): boolean {
  return absence.startDate <= todayYmd && absence.endDate >= todayYmd;
}

/**
 * Formatuje neutralny płciowo opis bieżącej lub nadchodzącej nieobecności osoby (bez rodzaju nieobecności),
 * np. „Nieobecność do 11.12” albo „Nieobecność od 07.12 do 11.12”.
 */
export function formatMemberAbsenceLabel(
  absence: MemberAbsence | null | undefined,
  todayYmd = todayDateOnlyString(),
): string | null {
  if (!absence) return null;
  if (absence.endDate < todayYmd) return null;
  if (isMemberAbsenceCurrent(absence, todayYmd)) {
    return `Nieobecność do ${formatAbsenceShortDate(absence.endDate, todayYmd)}`;
  }
  const startLabel = formatAbsenceShortDate(absence.startDate, todayYmd);
  if (absence.startDate === absence.endDate) {
    return `Nieobecność ${startLabel}`;
  }
  const endLabel = formatAbsenceShortDate(absence.endDate, todayYmd);
  return `Nieobecność od ${startLabel} do ${endLabel}`;
}

/** Etykieta członka zespołu w listach wyboru (np. „Anna Nowak (Nieobecność do 11.12)”). */
export function formatMemberOptionLabel(
  member: Pick<TeamMember, "firstName" | "lastName" | "absence">,
  todayYmd = todayDateOnlyString(),
): string {
  const name = formatMemberName(member);
  const absenceLabel = formatMemberAbsenceLabel(member.absence, todayYmd);
  return absenceLabel ? `${name} (${absenceLabel})` : name;
}

export function todayDateOnlyString(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isIssueOverdue(
  issue: Pick<IssueListItem, "dueDate" | "state">,
  todayYmd = todayDateOnlyString(),
): boolean {
  if (!issue.dueDate || !todayYmd) return false;
  if (issue.state.category === "COMPLETED" || issue.state.category === "CANCELED") return false;
  return issue.dueDate < todayYmd;
}

const shortDateFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const fullDateFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const longDayMonthFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

const dateTimeFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDueDate(dueDate: string, reference?: Date | string): string {
  const parsed = new Date(`${dueDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return dueDate;
  let referenceYear: number | null;
  if (typeof reference === "string") {
    referenceYear = reference.length >= 4 ? Number(reference.slice(0, 4)) : null;
  } else {
    referenceYear = (reference ?? new Date()).getUTCFullYear();
  }
  return referenceYear !== null && parsed.getUTCFullYear() === referenceYear
    ? shortDateFormatter.format(parsed)
    : fullDateFormatter.format(parsed);
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Wyciąga czterocyfrowy rok (2000-2100) z daty `YYYY-MM-DD`, albo zwraca `null`. */
export function extractDueDateYear(dueDate: string | null | undefined): number | null {
  if (!dueDate || !DATE_ONLY_PATTERN.test(dueDate)) return null;
  const year = Number(dueDate.slice(0, 4));
  return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null;
}

/** Zwraca posortowaną, bezduplikatową listę lat (2000-2100) występujących w podanych terminach. */
export function collectDueDateYears(dates: Iterable<string | null | undefined>): number[] {
  const years = new Set<number>();
  for (const date of dates) {
    const year = extractDueDateYear(date);
    if (year !== null) years.add(year);
  }
  return [...years].sort((a, b) => a - b);
}

export type CompanyDaysOffLookup = ReadonlyMap<string, CompanyDayOff> | readonly CompanyDayOff[];

/** Szuka dnia wolnego firmy dla daty `YYYY-MM-DD` w mapie albo liście dni wolnych z Core. */
export function findCompanyDayOff(
  dueDate: string | null | undefined,
  daysOff: CompanyDaysOffLookup,
): CompanyDayOff | null {
  if (!dueDate || !DATE_ONLY_PATTERN.test(dueDate)) return null;
  if (!Array.isArray(daysOff)) {
    return (daysOff as ReadonlyMap<string, CompanyDayOff>).get(dueDate) ?? null;
  }
  for (const day of daysOff) {
    if (day.date === dueDate) return day;
  }
  return null;
}

/** Formatuje zwięzłą etykietę dnia wolnego firmy, np. „Dzień wolny: Narodowe Święto Niepodległości”. */
export function formatCompanyDayOffLabel(dayOff: Pick<CompanyDayOff, "name">): string {
  return `Dzień wolny: ${dayOff.name}`;
}

/** Formatuje nieblokującą podpowiedź przy wyborze terminu, np. „11 listopada to dzień wolny w firmie: …”. */
export function formatCompanyDayOffHint(dayOff: Pick<CompanyDayOff, "date" | "name">): string {
  const parsed = new Date(`${dayOff.date}T00:00:00.000Z`);
  const formattedDate = Number.isNaN(parsed.getTime()) ? dayOff.date : longDayMonthFormatter.format(parsed);
  return `${formattedDate} to dzień wolny w firmie: ${dayOff.name}.`;
}

export function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return dateTimeFormatter.format(parsed);
}

// ── Filtry listy zadań w zapytaniu URL ───────────────────────────────────────

export interface IssueListFilters {
  readonly teamId: string;
  readonly stateId: string;
  readonly stateCategory: WorkflowStateCategory | "";
  readonly assignee: string;
  readonly labelId: string;
  readonly projectId: string;
  readonly cycleId: string;
  readonly priority: string;
  /** Filtr SLA (etap 4e); pusty = bez filtra. */
  readonly sla: IssueSlaFilter | "";
  readonly q: string;
  readonly includeCompleted: boolean;
  readonly includeArchived: boolean;
  readonly sort: IssueSort;
  readonly groupBy: IssueGroupBy;
}

export const DEFAULT_ISSUE_LIST_FILTERS: IssueListFilters = {
  teamId: "",
  stateId: "",
  stateCategory: "",
  assignee: "",
  labelId: "",
  projectId: "",
  cycleId: "",
  priority: "",
  sla: "",
  q: "",
  includeCompleted: false,
  includeArchived: false,
  sort: "updated",
  groupBy: "status",
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidParam(value: string | null): value is string {
  return Boolean(value && UUID_REGEX.test(value));
}

export function parseIssueListFilters(searchParams: URLSearchParams | Readonly<URLSearchParams>): IssueListFilters {
  const rawTeamId = searchParams.get("teamId");
  const rawStateId = searchParams.get("stateId");
  const rawCategory = searchParams.get("stateCategory");
  const rawAssignee = searchParams.get("assignee");
  const rawLabelId = searchParams.get("labelId");
  const rawProjectId = searchParams.get("projectId");
  const rawCycleId = searchParams.get("cycleId");
  const rawPriority = searchParams.get("priority");
  const rawSla = searchParams.get("sla");
  const rawQ = searchParams.get("q") ?? "";
  const rawIncludeCompleted = searchParams.get("includeCompleted");
  const rawArchived = searchParams.get("archived");
  const rawSort = searchParams.get("sort");
  const rawGroupBy = searchParams.get("group");

  const stateCategory =
    rawCategory && (WORKFLOW_STATE_CATEGORIES as readonly string[]).includes(rawCategory)
      ? (rawCategory as WorkflowStateCategory)
      : "";

  const assignee = rawAssignee === "me" || rawAssignee === "none" || isUuidParam(rawAssignee) ? rawAssignee : "";
  const projectId = rawProjectId === "none" || isUuidParam(rawProjectId) ? rawProjectId : "";
  const cycleId = rawCycleId === "none" || isUuidParam(rawCycleId) ? rawCycleId : "";

  const priorityNum = rawPriority !== null && rawPriority !== "" ? Number(rawPriority) : Number.NaN;
  const priority = Number.isInteger(priorityNum) && priorityNum >= 0 && priorityNum <= 4 ? String(priorityNum) : "";

  const sort =
    rawSort && (ISSUE_SORT_OPTIONS as readonly string[]).includes(rawSort) ? (rawSort as IssueSort) : "updated";
  const groupBy =
    rawGroupBy && (ISSUE_GROUP_BY_OPTIONS as readonly string[]).includes(rawGroupBy)
      ? (rawGroupBy as IssueGroupBy)
      : "status";

  return {
    teamId: isUuidParam(rawTeamId) ? rawTeamId : "",
    stateId: isUuidParam(rawStateId) ? rawStateId : "",
    stateCategory,
    assignee,
    labelId: isUuidParam(rawLabelId) ? rawLabelId : "",
    projectId,
    cycleId,
    priority,
    sla: ISSUE_SLA_FILTERS.find((value) => value === rawSla) ?? "",
    q: rawQ.slice(0, 200),
    includeCompleted: rawIncludeCompleted === "true" || rawIncludeCompleted === "1",
    includeArchived: rawArchived === "include",
    sort,
    groupBy,
  };
}

export function serializeIssueListFilters(filters: IssueListFilters): string {
  const params = new URLSearchParams();
  if (filters.teamId) params.set("teamId", filters.teamId);
  if (filters.stateId) params.set("stateId", filters.stateId);
  if (filters.stateCategory) params.set("stateCategory", filters.stateCategory);
  if (filters.assignee) params.set("assignee", filters.assignee);
  if (filters.labelId) params.set("labelId", filters.labelId);
  if (filters.projectId) params.set("projectId", filters.projectId);
  if (filters.cycleId) params.set("cycleId", filters.cycleId);
  if (filters.priority !== "") params.set("priority", filters.priority);
  if (filters.sla) params.set("sla", filters.sla);
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.includeCompleted) params.set("includeCompleted", "true");
  if (filters.includeArchived) params.set("archived", "include");
  if (filters.sort !== "updated") params.set("sort", filters.sort);
  if (filters.groupBy !== "status") params.set("group", filters.groupBy);
  return params.toString();
}

export function hasActiveIssueFilters(filters: IssueListFilters): boolean {
  return Boolean(
    filters.teamId ||
    filters.stateId ||
    filters.stateCategory ||
    filters.assignee ||
    filters.labelId ||
    filters.projectId ||
    filters.cycleId ||
    filters.priority !== "" ||
    filters.sla ||
    filters.q.trim() ||
    filters.includeCompleted ||
    filters.includeArchived,
  );
}

export function toApiIssueListQuery(
  filters: IssueListFilters,
  overrides: {
    readonly teamId?: string;
    readonly assignee?: IssueListQuery["assignee"];
    readonly projectId?: IssueListQuery["projectId"];
    readonly projectMilestoneId?: IssueListQuery["projectMilestoneId"];
    readonly cycleId?: IssueListQuery["cycleId"];
    readonly limit?: number;
    readonly cursor?: string;
  } = {},
): IssueListQuery {
  const query: IssueListQuery = {
    sort: filters.sort,
    limit: overrides.limit ?? 50,
  };

  const effectiveTeamId = overrides.teamId ?? (filters.teamId || undefined);
  if (effectiveTeamId) query.teamId = effectiveTeamId;
  if (filters.stateId) query.stateId = filters.stateId;
  if (filters.stateCategory) query.stateCategory = filters.stateCategory;

  const effectiveAssignee = overrides.assignee ?? (filters.assignee || undefined);
  if (effectiveAssignee) query.assignee = effectiveAssignee;

  if (filters.labelId) query.labelId = filters.labelId;

  const effectiveProjectId = overrides.projectId ?? (filters.projectId || undefined);
  if (effectiveProjectId) query.projectId = effectiveProjectId;

  if (overrides.projectMilestoneId) query.projectMilestoneId = overrides.projectMilestoneId;

  const effectiveCycleId = overrides.cycleId ?? (filters.cycleId || undefined);
  if (effectiveCycleId) query.cycleId = effectiveCycleId;

  if (filters.priority !== "") query.priority = Number(filters.priority);
  if (filters.sla) query.sla = filters.sla;
  if (filters.q.trim()) query.q = filters.q.trim();
  if (filters.includeCompleted) query.includeCompleted = true;
  if (filters.includeArchived) query.archived = "include";
  if (overrides.cursor) query.cursor = overrides.cursor;

  return query;
}

// ── Grupowanie listy zadań ───────────────────────────────────────────────────

export type IssueGroupKind = IssueGroupBy;

export interface IssueGroup {
  readonly key: string;
  readonly label: string;
  readonly kind?: IssueGroupKind;
  readonly category?: WorkflowStateCategory;
  readonly color?: ColorToken;
  readonly stateId?: string;
  readonly priority?: IssuePriorityValue;
  readonly assigneeAccountId?: string | null;
  readonly position: number;
  readonly issues: readonly IssueListItem[];
}

function appendToBucket<K>(buckets: Map<K, IssueListItem[]>, key: K, issue: IssueListItem): void {
  const existing = buckets.get(key);
  if (existing) {
    existing.push(issue);
  } else {
    buckets.set(key, [issue]);
  }
}

/**
 * Grupuje zadania według statusów obiegu posortowanych w kolejności kategorii
 * (`BACKLOG`, `UNSTARTED`, `STARTED`, `COMPLETED`, `CANCELED`), a następnie po `position` i nazwie.
 * Kolejność samych zadań wewnątrz grupy (z wybranego sortowania API) zostaje zachowana.
 */
export function groupIssuesByState(
  issues: readonly IssueListItem[],
  knownStates: readonly WorkflowState[] = [],
): IssueGroup[] {
  const stateMeta = new Map<
    string,
    { id: string; name: string; category: WorkflowStateCategory; color: ColorToken; position: number }
  >();
  for (const state of knownStates) {
    stateMeta.set(state.id, state);
  }

  const buckets = new Map<string, IssueListItem[]>();
  for (const issue of issues) {
    if (!stateMeta.has(issue.state.id)) {
      stateMeta.set(issue.state.id, issue.state);
    }
    appendToBucket(buckets, issue.state.id, issue);
  }

  const groups: IssueGroup[] = [];
  for (const [stateId, bucketIssues] of buckets.entries()) {
    const meta = stateMeta.get(stateId);
    if (!meta) continue;
    groups.push({
      key: stateId,
      kind: "status",
      stateId,
      label: meta.name,
      category: meta.category,
      color: meta.color,
      position: meta.position,
      issues: bucketIssues,
    });
  }

  groups.sort((a, b) => {
    const categoryDiff = WORKFLOW_CATEGORY_ORDER[a.category!] - WORKFLOW_CATEGORY_ORDER[b.category!];
    if (categoryDiff !== 0) return categoryDiff;
    if (a.position !== b.position) return a.position - b.position;
    return a.label.localeCompare(b.label, "pl");
  });

  return groups;
}

const CATEGORY_DEFAULT_COLORS: Record<WorkflowStateCategory, ColorToken> = {
  TRIAGE: "gray",
  BACKLOG: "gray",
  UNSTARTED: "blue",
  STARTED: "yellow",
  COMPLETED: "green",
  CANCELED: "red",
};

/**
 * Grupuje zadania przekrojowe (np. „Moje zadania” z wielu zespołów) według kategorii statusu obiegu
 * w ustalonej kolejności (`BACKLOG` -> `UNSTARTED` -> `STARTED` -> `COMPLETED` -> `CANCELED`).
 */
export function groupIssuesByCategory(issues: readonly IssueListItem[]): IssueGroup[] {
  const buckets = new Map<WorkflowStateCategory, IssueListItem[]>();
  for (const issue of issues) {
    appendToBucket(buckets, issue.state.category, issue);
  }

  const groups: IssueGroup[] = [];
  for (const category of WORKFLOW_STATE_CATEGORIES) {
    const bucketIssues = buckets.get(category);
    if (!bucketIssues || bucketIssues.length === 0) continue;
    groups.push({
      key: category,
      kind: "status",
      label: WORKFLOW_CATEGORY_LABELS[category],
      category,
      color: CATEGORY_DEFAULT_COLORS[category],
      position: WORKFLOW_CATEGORY_ORDER[category],
      issues: bucketIssues,
    });
  }

  return groups;
}

/**
 * Grupuje zadania według osoby przypisanej: bieżąca osoba pierwsza, pozostali alfabetycznie po polsku,
 * „Bez osoby” na końcu.
 */
export function groupIssuesByAssignee(
  issues: readonly IssueListItem[],
  memberNameByAccountId: ReadonlyMap<string, string>,
  currentAccountId?: string,
): IssueGroup[] {
  const buckets = new Map<string, IssueListItem[]>();
  const unassigned: IssueListItem[] = [];

  for (const issue of issues) {
    if (!issue.assigneeAccountId) {
      unassigned.push(issue);
    } else {
      appendToBucket(buckets, issue.assigneeAccountId, issue);
    }
  }

  const currentIdLower = currentAccountId?.toLowerCase();
  const assignedGroups: IssueGroup[] = [];
  for (const [accountId, bucketIssues] of buckets.entries()) {
    const label = memberNameByAccountId.get(accountId) ?? "Nieznana osoba";
    assignedGroups.push({
      key: `assignee:${accountId}`,
      kind: "assignee",
      label,
      assigneeAccountId: accountId,
      position: 0,
      issues: bucketIssues,
    });
  }

  assignedGroups.sort((a, b) => {
    const aIsCurrent = Boolean(currentIdLower && a.assigneeAccountId?.toLowerCase() === currentIdLower);
    const bIsCurrent = Boolean(currentIdLower && b.assigneeAccountId?.toLowerCase() === currentIdLower);
    if (aIsCurrent !== bIsCurrent) return aIsCurrent ? -1 : 1;
    const labelCmp = a.label.localeCompare(b.label, "pl");
    if (labelCmp !== 0) return labelCmp;
    return a.key.localeCompare(b.key);
  });

  const groups: IssueGroup[] = assignedGroups.map((group, index) => ({
    ...group,
    position: index,
  }));

  if (unassigned.length > 0) {
    groups.push({
      key: "assignee:none",
      kind: "assignee",
      label: "Bez osoby",
      assigneeAccountId: null,
      position: groups.length,
      issues: unassigned,
    });
  }

  return groups;
}

/** Grupuje zadania według priorytetu: Pilny, Wysoki, Średni, Niski, a „Bez priorytetu” na końcu. */
export function groupIssuesByPriority(issues: readonly IssueListItem[]): IssueGroup[] {
  const buckets = new Map<IssuePriorityValue, IssueListItem[]>();
  for (const issue of issues) {
    const priority = (
      (ISSUE_PRIORITIES as readonly number[]).includes(issue.priority) ? issue.priority : 0
    ) as IssuePriorityValue;
    appendToBucket(buckets, priority, issue);
  }

  const groups: IssueGroup[] = [];
  PRIORITY_FILTER_OPTIONS.forEach((priority, index) => {
    const bucketIssues = buckets.get(priority);
    if (!bucketIssues || bucketIssues.length === 0) return;
    groups.push({
      key: `priority:${priority}`,
      kind: "priority",
      label: priority === 0 ? "Bez priorytetu" : formatPriorityLabel(priority),
      priority,
      position: index,
      issues: bucketIssues,
    });
  });

  return groups;
}

/** Grupuje zadania według projektu alfabetycznie po nazwie, z „Bez projektu” na końcu. */
export function groupIssuesByProject(issues: readonly IssueListItem[]): IssueGroup[] {
  const metaById = new Map<string, IssueProjectSummary>();
  const buckets = new Map<string, IssueListItem[]>();
  const withoutProject: IssueListItem[] = [];

  for (const issue of issues) {
    if (!issue.project) {
      withoutProject.push(issue);
      continue;
    }
    if (!metaById.has(issue.project.id)) {
      metaById.set(issue.project.id, issue.project);
    }
    appendToBucket(buckets, issue.project.id, issue);
  }

  const projectGroups: IssueGroup[] = [];
  for (const [projectId, bucketIssues] of buckets.entries()) {
    const project = metaById.get(projectId);
    if (!project) continue;
    projectGroups.push({
      key: `project:${project.id}`,
      kind: "project",
      label: project.name,
      color: project.color,
      position: 0,
      issues: bucketIssues,
    });
  }

  projectGroups.sort((a, b) => a.label.localeCompare(b.label, "pl") || a.key.localeCompare(b.key));

  const groups: IssueGroup[] = projectGroups.map((group, index) => ({
    ...group,
    position: index,
  }));

  if (withoutProject.length > 0) {
    groups.push({
      key: "project:none",
      kind: "project",
      label: "Bez projektu",
      position: groups.length,
      issues: withoutProject,
    });
  }

  return groups;
}

/** Grupuje zadania według cyklu (po dacie rozpoczęcia, numerze i nazwie), z „Bez cyklu” na końcu. */
export function groupIssuesByCycle(issues: readonly IssueListItem[]): IssueGroup[] {
  const metaById = new Map<string, IssueCycleSummary>();
  const buckets = new Map<string, IssueListItem[]>();
  const withoutCycle: IssueListItem[] = [];

  for (const issue of issues) {
    if (!issue.cycle) {
      withoutCycle.push(issue);
      continue;
    }
    if (!metaById.has(issue.cycle.id)) {
      metaById.set(issue.cycle.id, issue.cycle);
    }
    appendToBucket(buckets, issue.cycle.id, issue);
  }

  const entries = [...buckets.entries()]
    .map(([cycleId, bucketIssues]) => ({ cycle: metaById.get(cycleId)!, issues: bucketIssues }))
    .filter((entry) => Boolean(entry.cycle));

  entries.sort((a, b) => {
    const startCmp = a.cycle.startsOn.localeCompare(b.cycle.startsOn);
    if (startCmp !== 0) return startCmp;
    if (a.cycle.number !== b.cycle.number) return a.cycle.number - b.cycle.number;
    const nameA = a.cycle.name?.trim() || `Cykl ${a.cycle.number}`;
    const nameB = b.cycle.name?.trim() || `Cykl ${b.cycle.number}`;
    return nameA.localeCompare(nameB, "pl") || a.cycle.id.localeCompare(b.cycle.id);
  });

  const groups: IssueGroup[] = entries.map(({ cycle, issues: bucketIssues }, index) => ({
    key: `cycle:${cycle.id}`,
    kind: "cycle",
    label: cycle.name?.trim() || `Cykl ${cycle.number}`,
    position: index,
    issues: bucketIssues,
  }));

  if (withoutCycle.length > 0) {
    groups.push({
      key: "cycle:none",
      kind: "cycle",
      label: "Bez cyklu",
      position: groups.length,
      issues: withoutCycle,
    });
  }

  return groups;
}

/**
 * Grupuje zadania według etykiet (zadanie z wieloma etykietami pojawia się w każdej z nich),
 * z „Bez etykiety” na końcu.
 */
export function groupIssuesByLabel(issues: readonly IssueListItem[]): IssueGroup[] {
  const metaById = new Map<string, IssueLabelSummary>();
  const buckets = new Map<string, IssueListItem[]>();
  const withoutLabel: IssueListItem[] = [];

  for (const issue of issues) {
    if (issue.labels.length === 0) {
      withoutLabel.push(issue);
      continue;
    }
    const seenLabelIds = new Set<string>();
    for (const label of issue.labels) {
      if (seenLabelIds.has(label.id)) continue;
      seenLabelIds.add(label.id);
      if (!metaById.has(label.id)) {
        metaById.set(label.id, label);
      }
      appendToBucket(buckets, label.id, issue);
    }
  }

  const labelGroups: IssueGroup[] = [];
  for (const [labelId, bucketIssues] of buckets.entries()) {
    const label = metaById.get(labelId);
    if (!label) continue;
    labelGroups.push({
      key: `label:${label.id}`,
      kind: "label",
      label: label.name,
      color: label.color,
      position: 0,
      issues: bucketIssues,
    });
  }

  labelGroups.sort((a, b) => a.label.localeCompare(b.label, "pl") || a.key.localeCompare(b.key));

  const groups: IssueGroup[] = labelGroups.map((group, index) => ({
    ...group,
    position: index,
  }));

  if (withoutLabel.length > 0) {
    groups.push({
      key: "label:none",
      kind: "label",
      label: "Bez etykiety",
      position: groups.length,
      issues: withoutLabel,
    });
  }

  return groups;
}

export function groupIssues(
  issues: readonly IssueListItem[],
  options: {
    readonly groupBy: IssueGroupBy;
    readonly isTeamGrouping: boolean;
    readonly knownStates?: readonly WorkflowState[];
    readonly memberNameByAccountId?: ReadonlyMap<string, string>;
    readonly currentAccountId?: string;
  },
): IssueGroup[] {
  switch (options.groupBy) {
    case "status":
      return options.isTeamGrouping ? groupIssuesByState(issues, options.knownStates) : groupIssuesByCategory(issues);
    case "assignee":
      return groupIssuesByAssignee(issues, options.memberNameByAccountId ?? new Map(), options.currentAccountId);
    case "priority":
      return groupIssuesByPriority(issues);
    case "project":
      return groupIssuesByProject(issues);
    case "cycle":
      return groupIssuesByCycle(issues);
    case "label":
      return groupIssuesByLabel(issues);
    case "none":
      return issues.length === 0 ? [] : [{ key: "all", kind: "none", label: "", position: 0, issues }];
  }
}

/** Zwraca płaską listę zadań w dokładnej kolejności wyświetlania grup (pod nawigację `j`/`k`/`Enter`). */
export function flattenGroupedIssues(groups: readonly IssueGroup[]): IssueListItem[] {
  const flat: IssueListItem[] = [];
  for (const group of groups) {
    for (const issue of group.issues) {
      flat.push(issue);
    }
  }
  return flat;
}

export interface FlattenedIssueEntry {
  readonly rowKey: string;
  readonly groupKey: string;
  readonly issue: IssueListItem;
}

/** Zwraca płaską listę wpisów wraz z kluczem grupy (obsługuje zadania widoczne w wielu grupach etykiet). */
export function flattenGroupedIssueEntries(groups: readonly IssueGroup[]): FlattenedIssueEntry[] {
  const flat: FlattenedIssueEntry[] = [];
  for (const group of groups) {
    for (const issue of group.issues) {
      flat.push({
        rowKey: `${group.key}:${issue.id}`,
        groupKey: group.key,
        issue,
      });
    }
  }
  return flat;
}

// ── Porządkowanie wyników palety poleceń ─────────────────────────────────────

/**
 * Porządkuje wyniki wyszukiwania zadań w palecie `⌘K`:
 * 1. dokładne dopasowanie identyfikatora (bez rozróżniania wielkości liter, np. `MAG-1`),
 * 2. dopasowanie prefiksu identyfikatora (np. `MAG-1` przed `MAG-10`),
 * 3. pozostałe trafienia pełnotekstowe w kolejności zwróconej przez API.
 * Usuwa ewentualne duplikaty po `id`.
 */
export function orderPaletteSearchResults(issues: readonly IssueListItem[], rawQuery: string): IssueListItem[] {
  const seen = new Set<string>();
  const unique: IssueListItem[] = [];
  for (const issue of issues) {
    if (seen.has(issue.id)) continue;
    seen.add(issue.id);
    unique.push(issue);
  }

  const normalized = rawQuery.trim().toUpperCase();
  if (!normalized) return unique;

  const exact: IssueListItem[] = [];
  const prefix: IssueListItem[] = [];
  const rest: IssueListItem[] = [];

  for (const issue of unique) {
    const idUpper = issue.identifier.toUpperCase();
    if (idUpper === normalized) {
      exact.push(issue);
    } else if (idUpper.startsWith(normalized)) {
      prefix.push(issue);
    } else {
      rest.push(issue);
    }
  }

  return [...exact, ...prefix, ...rest];
}

// ── Pomocnik zmiany kolejności statusów obiegu ───────────────────────────────

export interface WorkflowStatePositionUpdate {
  readonly stateId: string;
  readonly position: number;
}

/**
 * Wyznacza minimalną listę zmian `position` potrzebnych do przesunięcia statusu o jedną pozycję
 * w górę lub w dół. Gdy statusy mają zduplikowane pozycje, normalizuje kolejność do `0..N-1`.
 */
export function computeStateReorderUpdates(
  states: readonly WorkflowState[],
  stateId: string,
  direction: "up" | "down",
): WorkflowStatePositionUpdate[] {
  const ordered = [...states].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  const index = ordered.findIndex((state) => state.id === stateId);
  if (index === -1) return [];

  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= ordered.length) return [];

  const swapped = [...ordered];
  const current = swapped[index]!;
  const neighbor = swapped[targetIndex]!;
  swapped[index] = neighbor;
  swapped[targetIndex] = current;

  const updates: WorkflowStatePositionUpdate[] = [];
  for (let i = 0; i < swapped.length; i++) {
    const state = swapped[i]!;
    if (state.position !== i) {
      updates.push({ stateId: state.id, position: i });
    }
  }
  return updates;
}

/** Zwraca domyślny status dla nowego zadania (pierwszy BACKLOG, a bez niego pierwszy UNSTARTED). */
export function resolveDefaultWorkflowStateId(
  states: readonly Pick<WorkflowState, "id" | "category" | "position" | "createdAt">[],
): string | undefined {
  const ordered = [...states].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  const backlog = ordered.find((state) => state.category === "BACKLOG");
  if (backlog) return backlog.id;
  const unstarted = ordered.find((state) => state.category === "UNSTARTED");
  if (unstarted) return unstarted.id;
  return ordered[0]?.id;
}
