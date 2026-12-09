import {
  PROJECT_HEALTHS,
  PROJECT_STATUSES,
  type Capabilities,
  type IssueDetail,
  type IssueListItem,
  type ProjectDetail,
  type ProjectHealth,
  type ProjectListQuery,
  type ProjectMilestone,
  type ProjectProgress,
  type ProjectStatus,
  type ProjectSummary,
  type TeamMember,
} from "@kivotasks/client";
import type { BadgeTone } from "@monorise-team/ui";
import { formatAbsenceShortDate, formatMemberName, todayDateOnlyString } from "./issue-ui";

// ── Etykiety statusów i kondycji projektów ───────────────────────────────────

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  BACKLOG: "Zaległe",
  PLANNED: "Zaplanowany",
  STARTED: "W toku",
  PAUSED: "Wstrzymany",
  COMPLETED: "Ukończony",
  CANCELED: "Anulowany",
};

export const PROJECT_STATUS_TONES: Record<ProjectStatus, BadgeTone> = {
  BACKLOG: "neutral",
  PLANNED: "accent",
  STARTED: "warning",
  PAUSED: "neutral",
  COMPLETED: "success",
  CANCELED: "danger",
};

export const PROJECT_HEALTH_LABELS: Record<ProjectHealth, string> = {
  ON_TRACK: "Zgodnie z planem",
  AT_RISK: "Zagrożony",
  OFF_TRACK: "Poza planem",
};

export const PROJECT_HEALTH_TONES: Record<ProjectHealth, BadgeTone> = {
  ON_TRACK: "success",
  AT_RISK: "warning",
  OFF_TRACK: "danger",
};

export function formatProjectStatusLabel(status: ProjectStatus): string {
  return PROJECT_STATUS_LABELS[status];
}

export function formatProjectHealthLabel(health: ProjectHealth): string {
  return PROJECT_HEALTH_LABELS[health];
}

export function isProjectStatus(value: string | null): value is ProjectStatus {
  return Boolean(value && (PROJECT_STATUSES as readonly string[]).includes(value));
}

export function isProjectHealth(value: string | null): value is ProjectHealth {
  return Boolean(value && (PROJECT_HEALTHS as readonly string[]).includes(value));
}

// ── Formatowanie postępu i dat projektów ─────────────────────────────────────

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function getActiveIssueCount(progress: ProjectProgress): number {
  return Math.max(0, progress.total - progress.canceled);
}

/** Zwraca procent postępu w formie etykiety, np. „40%”. */
export function formatProjectProgressPercent(progress: ProjectProgress): string {
  return `${clampPercent(progress.percent)}%`;
}

/** Zwraca zwięzły opis liczby ukończonych zadań, np. „4/10” albo „Brak zadań”. */
export function formatProjectProgressCount(progress: ProjectProgress): string {
  const active = getActiveIssueCount(progress);
  if (active === 0) return "Brak zadań";
  return `${progress.completed}/${active}`;
}

/** Zwraca pełną etykietę postępu dla czytników ekranu i podpowiedzi. */
export function formatProjectProgressLabel(progress: ProjectProgress): string {
  const percent = clampPercent(progress.percent);
  const active = getActiveIssueCount(progress);
  if (active === 0) {
    return "Postęp: 0%, brak aktywnych zadań";
  }
  return `Postęp: ${percent}%, ukończono ${progress.completed} z ${active} zadań`;
}

/** Formatuje datę projektu w krótkiej formie „DD.MM” (lub „DD.MM.RRRR” dla innego roku). */
export function formatProjectDate(dateYmd: string, todayYmd = todayDateOnlyString()): string {
  return formatAbsenceShortDate(dateYmd, todayYmd);
}

/**
 * Formatuje termin wygaśnięcia dostępu gościa projektu jako „do DD.MM.RRRR” albo „bez terminu”.
 * Używa daty kalendarzowej UTC, żeby wynik był spójny niezależnie od strefy czasowej przeglądarki.
 */
export function formatGuestValidUntil(validUntil: string | null): string {
  if (!validUntil) return "bez terminu";
  const parsed = new Date(validUntil);
  if (Number.isNaN(parsed.getTime())) return `do ${validUntil}`;
  const day = String(parsed.getUTCDate()).padStart(2, "0");
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  const year = parsed.getUTCFullYear();
  return `do ${day}.${month}.${year}`;
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Zamienia datę `RRRR-MM-DD` z pola „Dostęp do” na koniec tego dnia w formacie ISO 8601 (`…T23:59:59.000Z`). */
export function guestValidUntilDateToIso(dateYmd: string): string | null {
  const trimmed = dateYmd.trim();
  if (!trimmed || !DATE_ONLY_PATTERN.test(trimmed)) return null;
  const iso = `${trimmed}T23:59:59.000Z`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    return null;
  }
  return iso;
}

/** Waliduje zakres dat projektu (zgodnie z regułą API: data docelowa >= data rozpoczęcia). */
export function validateProjectDates(startDate: string, targetDate: string): string | null {
  if (startDate && targetDate && targetDate < startDate) {
    return "Data docelowa nie może być wcześniejsza niż data rozpoczęcia.";
  }
  return null;
}

export interface ProjectFormValidationErrors {
  readonly name?: string;
  readonly description?: string;
  readonly teamIds?: string;
  readonly targetDate?: string;
}

export function validateProjectForm(input: {
  readonly name: string;
  readonly description: string;
  readonly teamIds: readonly string[];
  readonly startDate: string;
  readonly targetDate: string;
}): ProjectFormValidationErrors {
  const errors: { name?: string; description?: string; teamIds?: string; targetDate?: string } = {};
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    errors.name = "Nazwa projektu jest wymagana.";
  } else if (trimmedName.length > 80) {
    errors.name = "Nazwa projektu może mieć najwyżej 80 znaków.";
  }
  if (input.description.length > 10_000) {
    errors.description = "Opis projektu może mieć najwyżej 10 000 znaków.";
  }
  if (input.teamIds.length === 0) {
    errors.teamIds = "Wybierz co najmniej jeden zespół.";
  }
  const dateError = validateProjectDates(input.startDate, input.targetDate);
  if (dateError) {
    errors.targetDate = dateError;
  }
  return errors;
}

export interface MilestoneFormValidationErrors {
  readonly name?: string;
  readonly description?: string;
}

export function validateMilestoneForm(input: {
  readonly name: string;
  readonly description: string;
}): MilestoneFormValidationErrors {
  const errors: { name?: string; description?: string } = {};
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    errors.name = "Nazwa kamienia milowego jest wymagana.";
  } else if (trimmedName.length > 80) {
    errors.name = "Nazwa kamienia milowego może mieć najwyżej 80 znaków.";
  }
  if (input.description.length > 2_000) {
    errors.description = "Opis kamienia milowego może mieć najwyżej 2 000 znaków.";
  }
  return errors;
}

// ── Filtry listy projektów w URL ─────────────────────────────────────────────

export interface ProjectListFilters {
  readonly status: ProjectStatus | "";
  readonly teamId: string;
  readonly includeArchived: boolean;
  readonly sharedWithMe: boolean;
}

export const DEFAULT_PROJECT_LIST_FILTERS: ProjectListFilters = {
  status: "",
  teamId: "",
  includeArchived: false,
  sharedWithMe: false,
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string | null): value is string {
  return Boolean(value && UUID_REGEX.test(value));
}

export function parseProjectListFilters(searchParams: URLSearchParams | Readonly<URLSearchParams>): ProjectListFilters {
  const rawStatus = searchParams.get("status");
  const rawTeamId = searchParams.get("teamId");
  const rawIncludeArchived = searchParams.get("includeArchived");
  const rawShared = searchParams.get("shared");

  return {
    status: isProjectStatus(rawStatus) ? rawStatus : "",
    teamId: isUuid(rawTeamId) ? rawTeamId : "",
    includeArchived: rawIncludeArchived === "true" || rawIncludeArchived === "1",
    sharedWithMe: rawShared === "me",
  };
}

export function serializeProjectListFilters(filters: ProjectListFilters): string {
  const params = new URLSearchParams();
  if (filters.sharedWithMe) params.set("shared", "me");
  if (filters.status) params.set("status", filters.status);
  if (filters.teamId) params.set("teamId", filters.teamId);
  if (filters.includeArchived) params.set("includeArchived", "true");
  return params.toString();
}

export function hasActiveProjectFilters(filters: ProjectListFilters): boolean {
  return Boolean(filters.status || filters.teamId || filters.includeArchived);
}

export function toApiProjectListQuery(filters: ProjectListFilters): ProjectListQuery {
  const query: ProjectListQuery = {};
  if (filters.status) query.status = filters.status;
  if (filters.teamId) query.teamId = filters.teamId;
  if (filters.includeArchived) query.includeArchived = true;
  if (filters.sharedWithMe) query.sharedWithMe = true;
  return query;
}

// ── Grupowanie zadań projektu według kamieni milowych ────────────────────────

export const NO_MILESTONE_GROUP_KEY = "__no_milestone__";
export const NO_MILESTONE_GROUP_LABEL = "Bez kamienia";

export interface ProjectMilestoneIssueGroup {
  readonly key: string;
  readonly milestoneId: string | null;
  readonly label: string;
  readonly milestone: ProjectMilestone | null;
  readonly issues: readonly IssueListItem[];
}

export function sortProjectMilestones(milestones: readonly ProjectMilestone[]): ProjectMilestone[] {
  return [...milestones].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const nameDiff = a.name.localeCompare(b.name, "pl");
    if (nameDiff !== 0) return nameDiff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Grupuje zadania projektu według kamieni milowych w kolejności `sortOrder ASC`,
 * a zadania bez kamienia umieszcza na końcu w grupie „Bez kamienia”.
 * Zachowuje kolejność zadań w obrębie każdej grupy.
 */
export function groupIssuesByMilestone(
  issues: readonly IssueListItem[],
  milestones: readonly ProjectMilestone[],
  options: { readonly includeEmptyMilestones?: boolean } = {},
): ProjectMilestoneIssueGroup[] {
  const orderedMilestones = sortProjectMilestones(milestones);
  const knownById = new Map<string, ProjectMilestone>();
  const buckets = new Map<string, IssueListItem[]>();
  const unknownMilestones = new Map<string, { id: string; name: string }>();
  const noMilestoneIssues: IssueListItem[] = [];

  for (const milestone of orderedMilestones) {
    knownById.set(milestone.id, milestone);
    buckets.set(milestone.id, []);
  }

  for (const issue of issues) {
    if (!issue.milestone) {
      noMilestoneIssues.push(issue);
      continue;
    }
    const existing = buckets.get(issue.milestone.id);
    if (existing) {
      existing.push(issue);
    } else {
      unknownMilestones.set(issue.milestone.id, issue.milestone);
      buckets.set(issue.milestone.id, [issue]);
    }
  }

  const groups: ProjectMilestoneIssueGroup[] = [];

  for (const milestone of orderedMilestones) {
    const bucket = buckets.get(milestone.id) ?? [];
    if (bucket.length === 0 && !options.includeEmptyMilestones) continue;
    groups.push({
      key: milestone.id,
      milestoneId: milestone.id,
      label: milestone.name,
      milestone,
      issues: bucket,
    });
  }

  const sortedUnknown = [...unknownMilestones.values()].sort(
    (a, b) => a.name.localeCompare(b.name, "pl") || a.id.localeCompare(b.id),
  );
  for (const unknown of sortedUnknown) {
    const bucket = buckets.get(unknown.id) ?? [];
    if (bucket.length === 0) continue;
    groups.push({
      key: unknown.id,
      milestoneId: unknown.id,
      label: unknown.name,
      milestone: knownById.get(unknown.id) ?? null,
      issues: bucket,
    });
  }

  if (noMilestoneIssues.length > 0 || (options.includeEmptyMilestones && groups.length > 0)) {
    groups.push({
      key: NO_MILESTONE_GROUP_KEY,
      milestoneId: null,
      label: NO_MILESTONE_GROUP_LABEL,
      milestone: null,
      issues: noMilestoneIssues,
    });
  }

  return groups;
}

/** Zwraca płaską listę zadań w kolejności grup kamieni milowych (pod skróty `j`/`k`/`Enter`). */
export function flattenMilestoneIssueGroups(groups: readonly ProjectMilestoneIssueGroup[]): IssueListItem[] {
  const flat: IssueListItem[] = [];
  for (const group of groups) {
    for (const issue of group.issues) {
      flat.push(issue);
    }
  }
  return flat;
}

// ── Wybór projektu i kamienia milowego na zadaniu ────────────────────────────

/**
 * Filtruje projekty dostępne do przypisania dla zadania danego zespołu:
 * wyłącznie niezarchiwizowane projekty obejmujące wskazany zespół.
 */
export function filterAssignableProjectsForTeam(projects: readonly ProjectSummary[], teamId: string): ProjectSummary[] {
  const targetTeamId = teamId.trim().toLowerCase();
  if (!targetTeamId) return [];

  return projects
    .filter(
      (project) => project.archivedAt === null && project.teams.some((team) => team.id.toLowerCase() === targetTeamId),
    )
    .sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.name.localeCompare(b.name, "pl") || a.id.localeCompare(b.id);
    });
}

export interface ProjectSelectionChangeResult {
  readonly projectId: string | null;
  readonly projectMilestoneId: string | null;
  readonly changed: boolean;
}

/**
 * Wyznacza nowy stan pól `projectId` oraz `projectMilestoneId` po zmianie projektu na zadaniu.
 * Każda zmiana projektu (w tym odpięcie do `null`) czyści kamień milowy.
 */
export function resolveProjectSelectionChange(
  currentProjectId: string | null,
  nextProjectId: string | null,
  currentMilestoneId: string | null,
): ProjectSelectionChangeResult {
  const normalizedCurrent = currentProjectId || null;
  const normalizedNext = nextProjectId || null;
  if (normalizedCurrent === normalizedNext) {
    return {
      projectId: normalizedCurrent,
      projectMilestoneId: currentMilestoneId || null,
      changed: false,
    };
  }
  return {
    projectId: normalizedNext,
    projectMilestoneId: null,
    changed: true,
  };
}

// ── Uprawnienia projektu w interfejsie (odzwierciedlenie reguł API) ──────────

/** Czy osoba ogląda projekt wyłącznie jako gość (`viewerAccess === "GUEST"`, ADR-0109). */
export function isProjectGuest(project: Pick<ProjectSummary, "viewerAccess">): boolean {
  return project.viewerAccess === "GUEST";
}

/** Czy osoba ogląda zadanie wyłącznie jako gość udostępnionego projektu (ADR-0109). */
export function isGuestIssueView(issue: Pick<IssueDetail, "viewerAccess">): boolean {
  return issue.viewerAccess === "GUEST";
}

export function isAccountProjectLead(project: Pick<ProjectSummary, "lead">, accountId: string): boolean {
  if (!project.lead || !accountId) return false;
  return project.lead.accountId.toLowerCase() === accountId.toLowerCase();
}

export function isAccountProjectMember(project: Pick<ProjectDetail, "members">, accountId: string): boolean {
  if (!accountId) return false;
  const target = accountId.toLowerCase();
  return project.members.some((member) => member.accountId.toLowerCase() === target);
}

export interface ProjectUiPermissions {
  readonly isGuest: boolean;
  readonly isArchived: boolean;
  readonly isLead: boolean;
  readonly isMember: boolean;
  readonly canManage: boolean;
  readonly canViewGuests: boolean;
  readonly canManageGuests: boolean;
  readonly canEditProperties: boolean;
  readonly canManageMembers: boolean;
  readonly canManageMilestones: boolean;
  readonly canManageTeams: boolean;
  readonly canArchive: boolean;
  readonly canUnarchive: boolean;
  readonly canPostUpdate: boolean;
  readonly canEditUpdate: (authorAccountId: string) => boolean;
  readonly canDeleteUpdate: (authorAccountId: string) => boolean;
}

/**
 * Czy osoba może zmieniać właściwości projektu z listy lub osi czasu (daty, nazwa, kamienie): osoba prowadząca
 * albo osoba z `projects.manage`; gość i zarchiwizowany projekt są tylko do odczytu. Ostatecznie decyduje serwer.
 */
export function canEditProjectSummary(
  project: Pick<ProjectSummary, "archivedAt" | "lead" | "viewerAccess">,
  accountId: string,
  capabilities: Capabilities,
  options: { readonly manageDenied?: boolean } = {},
): boolean {
  if (isProjectGuest(project)) return false;
  if (project.archivedAt !== null) return false;
  const isLead = isAccountProjectLead(project, accountId);
  const canManage = capabilities.hasProductAccess && capabilities.manageProjects && !options.manageDenied;
  return isLead || canManage;
}

/**
 * Wylicza widoczność akcji edycji projektu w interfejsie zgodnie z regułami API
 * (ostateczną autoryzację zawsze egzekwuje serwer):
 * - gość (`GUEST`): wyłącznie podgląd, bez edycji, ustawień, członków, kamieni, aktualizacji i udostępniania,
 * - właściwości, członkowie i kamienie: osoba prowadząca lub osoba z `projects.manage`,
 * - zespoły i archiwizacja/przywracanie: wyłącznie osoba z `projects.manage`,
 * - aktualizacje: prowadzący, członek projektu lub osoba z `projects.manage`; edycja tylko autor; usunięcie autor lub `projects.manage`,
 * - zarchiwizowany projekt jest tylko do odczytu poza akcją „Przywróć”.
 */
export function resolveProjectPermissions(
  project: ProjectDetail,
  accountId: string,
  capabilities: Capabilities,
  options: { readonly manageDenied?: boolean } = {},
): ProjectUiPermissions {
  const isGuest = isProjectGuest(project);
  const isArchived = project.archivedAt !== null;
  const isLead = !isGuest && isAccountProjectLead(project, accountId);
  const isMember = !isGuest && isAccountProjectMember(project, accountId);
  const canManage = !isGuest && capabilities.hasProductAccess && capabilities.manageProjects && !options.manageDenied;
  const canEdit = canEditProjectSummary(project, accountId, capabilities, options);
  const normalizedAccountId = accountId.toLowerCase();

  return {
    isGuest,
    isArchived,
    isLead,
    isMember,
    canManage,
    canViewGuests: !isGuest,
    canManageGuests: !isGuest && project.canManageGuests && !options.manageDenied,
    canEditProperties: canEdit,
    canManageMembers: canEdit,
    canManageMilestones: canEdit,
    canManageTeams: !isGuest && !isArchived && canManage,
    canArchive: !isGuest && !isArchived && canManage,
    canUnarchive: !isGuest && isArchived && canManage,
    canPostUpdate: !isGuest && !isArchived && (isLead || isMember || canManage),
    canEditUpdate: (authorAccountId: string) =>
      !isGuest && !isArchived && authorAccountId.toLowerCase() === normalizedAccountId,
    canDeleteUpdate: (authorAccountId: string) =>
      !isGuest && !isArchived && (authorAccountId.toLowerCase() === normalizedAccountId || canManage),
  };
}

// ── Łączenie listy członków z wielu zespołów ─────────────────────────────────

/**
 * Scala listy członków z wielu zespołów bez duplikatów (po `accountId`),
 * zachowując informację o nieobecności i sortując alfabetycznie po imieniu i nazwisku.
 */
export function mergeTeamMembers(memberLists: readonly (readonly TeamMember[])[]): TeamMember[] {
  const byAccountId = new Map<string, TeamMember>();
  for (const list of memberLists) {
    for (const member of list) {
      const key = member.accountId.toLowerCase();
      const existing = byAccountId.get(key);
      if (!existing || (!existing.absence && member.absence)) {
        byAccountId.set(key, member);
      }
    }
  }
  return [...byAccountId.values()].sort((a, b) => formatMemberName(a).localeCompare(formatMemberName(b), "pl"));
}
