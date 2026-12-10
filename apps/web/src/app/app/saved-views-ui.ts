import type { ProjectTeamSummary, SavedView, SavedViewFilters, SavedViewLayout } from "@kivotasks/client";
import { DEFAULT_ISSUE_LIST_FILTERS, type IssueListFilters } from "./issue-ui";

export const SIDEBAR_PERSONAL_VIEWS_LIMIT = 10;
export const SAVED_VIEW_NAME_MAX_LENGTH = 80;
export const SAVED_VIEW_DESCRIPTION_MAX_LENGTH = 500;

export const SAVED_VIEW_LAYOUT_LABELS: Record<SavedViewLayout, string> = {
  LIST: "Lista",
  BOARD: "Tablica",
};

export const ISSUE_FILTER_QUERY_KEYS = [
  "teamId",
  "stateId",
  "stateCategory",
  "assignee",
  "labelId",
  "projectId",
  "cycleId",
  "priority",
  "sla",
  "q",
  "includeCompleted",
  "sort",
  "group",
  "cleared",
] as const;

export function formatSavedViewLayoutLabel(layout: SavedViewLayout): string {
  return SAVED_VIEW_LAYOUT_LABELS[layout] ?? layout;
}

/** Zamienia filtry zapisanego widoku oraz sortowanie na obiekt filtrów używany w URL i pasku filtrów. */
export function savedViewToIssueFilters(view: Pick<SavedView, "filters" | "sort">): IssueListFilters {
  const { filters } = view;
  return {
    teamId: filters.teamId ?? "",
    stateId: filters.stateId ?? "",
    stateCategory: filters.stateCategory ?? "",
    assignee: filters.assignee ?? "",
    labelId: filters.labelId ?? "",
    projectId: filters.projectId ?? "",
    cycleId: filters.cycleId ?? "",
    priority: filters.priority !== undefined ? String(filters.priority) : "",
    sla: filters.sla ?? "",
    q: filters.q ?? "",
    includeCompleted: Boolean(filters.includeCompleted),
    includeArchived: false,
    sort: view.sort ?? DEFAULT_ISSUE_LIST_FILTERS.sort,
    groupBy: filters.groupBy ?? DEFAULT_ISSUE_LIST_FILTERS.groupBy,
  };
}

/**
 * Zamienia filtry z URL / paska filtrów na ścisły obiekt `SavedViewFilters`.
 * Pomija puste pola oraz `includeCompleted: false`, a identyfikatory normalizuje do małych liter.
 */
export function issueFiltersToSavedViewFilters(
  filters: IssueListFilters,
  overrides?: { readonly teamId?: string | null; readonly assignee?: string },
): SavedViewFilters {
  const saved: SavedViewFilters = {};

  const effectiveTeamId = overrides?.teamId !== undefined ? (overrides.teamId ?? "") : filters.teamId;
  if (effectiveTeamId) {
    saved.teamId = effectiveTeamId.toLowerCase();
  }
  if (filters.stateId) {
    saved.stateId = filters.stateId.toLowerCase();
  }
  if (filters.stateCategory) {
    saved.stateCategory = filters.stateCategory;
  }

  const effectiveAssignee = overrides?.assignee !== undefined ? overrides.assignee : filters.assignee;
  if (effectiveAssignee) {
    saved.assignee = effectiveAssignee.toLowerCase();
  }

  if (filters.labelId) {
    saved.labelId = filters.labelId.toLowerCase();
  }
  if (filters.projectId) {
    saved.projectId = filters.projectId.toLowerCase();
  }
  if (filters.cycleId) {
    saved.cycleId = filters.cycleId.toLowerCase();
  }
  if (filters.priority !== "") {
    const priorityNum = Number(filters.priority);
    if (Number.isInteger(priorityNum) && priorityNum >= 0 && priorityNum <= 4) {
      saved.priority = priorityNum;
    }
  }
  if (filters.sla) {
    saved.sla = filters.sla;
  }
  const trimmedQ = filters.q.trim().slice(0, 200);
  if (trimmedQ) {
    saved.q = trimmedQ;
  }
  if (filters.includeCompleted) {
    saved.includeCompleted = true;
  }
  if (filters.groupBy && filters.groupBy !== "status") {
    saved.groupBy = filters.groupBy;
  }

  return saved;
}

function normalizeSavedFilters(filters: SavedViewFilters): SavedViewFilters {
  return issueFiltersToSavedViewFilters(savedViewToIssueFilters({ filters, sort: "updated" }));
}

/** Sprawdza, czy bieżące filtry lub sortowanie różnią się od zapisanych w widoku. */
export function hasSavedViewChanges(
  saved: Pick<SavedView, "filters" | "sort">,
  currentFilters: IssueListFilters,
  overrides?: { readonly teamId?: string | null },
): boolean {
  const expectedSort = saved.sort ?? DEFAULT_ISSUE_LIST_FILTERS.sort;
  if (currentFilters.sort !== expectedSort) return true;

  const fa = normalizeSavedFilters(saved.filters);
  const fb = issueFiltersToSavedViewFilters(currentFilters, overrides);

  return (
    fa.teamId !== fb.teamId ||
    fa.stateId !== fb.stateId ||
    fa.stateCategory !== fb.stateCategory ||
    fa.assignee !== fb.assignee ||
    fa.labelId !== fb.labelId ||
    fa.projectId !== fb.projectId ||
    fa.cycleId !== fb.cycleId ||
    fa.priority !== fb.priority ||
    fa.q !== fb.q ||
    fa.includeCompleted !== fb.includeCompleted ||
    fa.groupBy !== fb.groupBy
  );
}

/** Sprawdza, czy adres URL zawiera jawne parametry filtrów lub znacznik wyczyszczenia. */
export function hasUrlFilterParams(searchParams: URLSearchParams | Readonly<URLSearchParams>): boolean {
  return ISSUE_FILTER_QUERY_KEYS.some((key) => searchParams.has(key));
}

export function isSavedViewOwner(view: Pick<SavedView, "owner">, accountId: string): boolean {
  return view.owner.accountId.toLowerCase() === accountId.toLowerCase();
}

/**
 * Aktualizuje `teamId` w filtrach i czyści pola zależne od zespołu (status, etykieta, cykl,
 * a przy zmianie zespołu także konkretny projekt i konkretną osobę przypisaną).
 */
export function prepareFiltersForTeamChange(filters: IssueListFilters, nextTeamId: string): IssueListFilters {
  if (nextTeamId.toLowerCase() === filters.teamId.toLowerCase()) {
    return { ...filters, teamId: nextTeamId };
  }

  const hadTeam = Boolean(filters.teamId);
  const keepProject = !hadTeam || filters.projectId === "" || filters.projectId === "none";
  const keepAssignee = !hadTeam || filters.assignee === "" || filters.assignee === "me" || filters.assignee === "none";

  return {
    ...filters,
    teamId: nextTeamId,
    stateId: "",
    stateCategory: nextTeamId ? "" : filters.stateCategory,
    labelId: "",
    cycleId: "",
    projectId: keepProject ? filters.projectId : "",
    assignee: keepAssignee ? filters.assignee : "",
  };
}

/**
 * Przygotowuje `SavedViewFilters` do udostępnienia widoku wybranemu zespołowi:
 * wymusza docelowy `teamId` i usuwa filtry specyficzne dla poprzedniego zespołu.
 */
export function prepareFiltersForSharing(filters: SavedViewFilters, targetTeamId: string): SavedViewFilters {
  const normalizedTeamId = targetTeamId.toLowerCase();
  if (filters.teamId?.toLowerCase() === normalizedTeamId) {
    return { ...normalizeSavedFilters(filters), teamId: normalizedTeamId };
  }

  const nextFilters: SavedViewFilters = {
    teamId: normalizedTeamId,
  };
  if (filters.assignee === "me" || filters.assignee === "none") {
    nextFilters.assignee = filters.assignee;
  }
  if (filters.projectId === "none") {
    nextFilters.projectId = "none";
  }
  if (filters.priority !== undefined) {
    nextFilters.priority = filters.priority;
  }
  if (filters.q?.trim()) {
    nextFilters.q = filters.q.trim().slice(0, 200);
  }
  if (filters.includeCompleted) {
    nextFilters.includeCompleted = true;
  }
  if (filters.groupBy && filters.groupBy !== "status") {
    nextFilters.groupBy = filters.groupBy;
  }
  return nextFilters;
}

export interface SavedViewFormErrors {
  readonly name?: string;
  readonly description?: string;
}

/** Waliduje nazwę i opis zapisanego widoku przed wysłaniem do API. */
export function validateSavedViewForm(input: { name: string; description: string }): SavedViewFormErrors {
  const errors: { name?: string; description?: string } = {};
  const trimmedName = input.name.trim();

  if (!trimmedName) {
    errors.name = "Nazwa widoku jest wymagana";
  } else if (trimmedName.length > SAVED_VIEW_NAME_MAX_LENGTH) {
    errors.name = `Nazwa widoku może mieć najwyżej ${SAVED_VIEW_NAME_MAX_LENGTH} znaków`;
  } else if (input.name.includes("\u0000")) {
    errors.name = "Nazwa widoku nie może zawierać znaku NUL";
  }

  if (input.description.length > SAVED_VIEW_DESCRIPTION_MAX_LENGTH) {
    errors.description = `Opis widoku może mieć najwyżej ${SAVED_VIEW_DESCRIPTION_MAX_LENGTH} znaków`;
  } else if (input.description.includes("\u0000")) {
    errors.description = "Opis widoku nie może zawierać znaku NUL";
  }

  return errors;
}

export interface SavedViewTeamGroup {
  readonly team: ProjectTeamSummary;
  readonly views: SavedView[];
}

/** Rozdziela listę widoków na sekcję osobistą i grupy zespołów w kolejności zwróconej przez API. */
export function partitionSavedViews(views: readonly SavedView[]): {
  readonly personal: SavedView[];
  readonly teamGroups: SavedViewTeamGroup[];
} {
  const personal: SavedView[] = [];
  const teamGroups: SavedViewTeamGroup[] = [];
  const groupByTeamId = new Map<string, SavedViewTeamGroup>();

  for (const view of views) {
    if (view.scope === "PERSONAL" || !view.team) {
      personal.push(view);
      continue;
    }
    const existing = groupByTeamId.get(view.team.id);
    if (existing) {
      existing.views.push(view);
    } else {
      const group: SavedViewTeamGroup = { team: view.team, views: [view] };
      groupByTeamId.set(view.team.id, group);
      teamGroups.push(group);
    }
  }

  return { personal, teamGroups };
}
