import {
  INITIATIVE_STATUSES,
  MAX_INITIATIVE_PROJECTS,
  type InitiativeListQuery,
  type InitiativeStatus,
  type InitiativeSummary,
  type ProjectSummary,
} from "@kivotasks/client";
import type { BadgeTone } from "@monorise-team/ui";

// ── Etykiety statusów inicjatyw ──────────────────────────────────────────────

export const INITIATIVE_STATUS_LABELS: Record<InitiativeStatus, string> = {
  PLANNED: "Zaplanowana",
  ACTIVE: "Aktywna",
  COMPLETED: "Ukończona",
};

export const INITIATIVE_STATUS_TONES: Record<InitiativeStatus, BadgeTone> = {
  PLANNED: "accent",
  ACTIVE: "warning",
  COMPLETED: "success",
};

export function formatInitiativeStatusLabel(status: InitiativeStatus): string {
  return INITIATIVE_STATUS_LABELS[status];
}

export function isInitiativeStatus(value: string | null): value is InitiativeStatus {
  return Boolean(value && (INITIATIVE_STATUSES as readonly string[]).includes(value));
}

export function formatInitiativeProjectCount(count: number): string {
  if (count === 1) return "1 projekt";
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${count} projekty`;
  }
  return `${count} projektów`;
}

// ── Walidacja formularza inicjatywy ──────────────────────────────────────────

export interface InitiativeFormValidationErrors {
  readonly name?: string;
  readonly description?: string;
  readonly projectIds?: string;
}

export function validateInitiativeForm(input: {
  readonly name: string;
  readonly description: string;
  readonly projectIds: readonly string[];
}): InitiativeFormValidationErrors {
  const errors: { name?: string; description?: string; projectIds?: string } = {};
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    errors.name = "Nazwa inicjatywy jest wymagana.";
  } else if (trimmedName.length > 80) {
    errors.name = "Nazwa inicjatywy może mieć najwyżej 80 znaków.";
  }
  if (input.description.length > 10_000) {
    errors.description = "Opis inicjatywy może mieć najwyżej 10 000 znaków.";
  }
  if (input.projectIds.length > MAX_INITIATIVE_PROJECTS) {
    errors.projectIds = `Inicjatywa może mieć najwyżej ${MAX_INITIATIVE_PROJECTS} projektów.`;
  }
  return errors;
}

// ── Filtry listy inicjatyw w URL ─────────────────────────────────────────────

export interface InitiativeListFilters {
  readonly status: InitiativeStatus | "";
  readonly includeArchived: boolean;
}

export const DEFAULT_INITIATIVE_LIST_FILTERS: InitiativeListFilters = {
  status: "",
  includeArchived: false,
};

export function parseInitiativeListFilters(
  searchParams: URLSearchParams | Readonly<URLSearchParams>,
): InitiativeListFilters {
  const rawStatus = searchParams.get("status");
  const rawIncludeArchived = searchParams.get("includeArchived");

  return {
    status: isInitiativeStatus(rawStatus) ? rawStatus : "",
    includeArchived: rawIncludeArchived === "true" || rawIncludeArchived === "1",
  };
}

export function serializeInitiativeListFilters(filters: InitiativeListFilters): string {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.includeArchived) params.set("includeArchived", "true");
  return params.toString();
}

export function hasActiveInitiativeFilters(filters: InitiativeListFilters): boolean {
  return Boolean(filters.status || filters.includeArchived);
}

export function toApiInitiativeListQuery(filters: InitiativeListFilters): InitiativeListQuery {
  const query: InitiativeListQuery = {};
  if (filters.status) query.status = filters.status;
  if (filters.includeArchived) query.includeArchived = true;
  return query;
}

// ── Sortowanie i grupowanie projektów według inicjatyw ───────────────────────

export const NO_INITIATIVE_GROUP_KEY = "__no_initiative__";
export const NO_INITIATIVE_GROUP_LABEL = "Bez inicjatywy";

export interface InitiativeProjectGroup<T extends Pick<ProjectSummary, "id"> = ProjectSummary> {
  readonly key: string;
  readonly initiative: InitiativeSummary | null;
  readonly label: string;
  readonly projects: readonly T[];
}

export function sortInitiatives<T extends Pick<InitiativeSummary, "id" | "name" | "sortOrder">>(
  initiatives: readonly T[],
): T[] {
  return [...initiatives].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const nameDiff = a.name.localeCompare(b.name, "pl");
    if (nameDiff !== 0) return nameDiff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Grupuje projekty według inicjatyw w kolejności `sortOrder ASC`.
 * Projekt przypisany do wielu inicjatyw pojawia się w każdej z nich, a projekty bez aktywnej inicjatywy
 * trafiają na koniec do grupy „Bez inicjatywy”. Domyślnie pomija inicjatywy zarchiwizowane.
 */
export function groupProjectsByInitiative<T extends Pick<ProjectSummary, "id">>(
  projects: readonly T[],
  initiatives: readonly InitiativeSummary[],
  options: { readonly includeArchived?: boolean; readonly includeEmptyInitiatives?: boolean } = {},
): InitiativeProjectGroup<T>[] {
  const includeArchived = options.includeArchived === true;
  const includeEmptyInitiatives = options.includeEmptyInitiatives === true;

  const visibleInitiatives = sortInitiatives(
    includeArchived ? initiatives : initiatives.filter((item) => item.archivedAt === null),
  );

  const projectsById = new Map<string, T>();
  for (const project of projects) {
    projectsById.set(project.id.toLowerCase(), project);
  }

  const assignedIds = new Set<string>();
  const groups: InitiativeProjectGroup<T>[] = [];

  for (const initiative of visibleInitiatives) {
    const seenInInitiative = new Set<string>();
    const groupProjects: T[] = [];
    for (const rawProjectId of initiative.projectIds) {
      const normalizedId = rawProjectId.toLowerCase();
      if (seenInInitiative.has(normalizedId)) continue;
      const project = projectsById.get(normalizedId);
      if (!project) continue;
      seenInInitiative.add(normalizedId);
      assignedIds.add(normalizedId);
      groupProjects.push(project);
    }

    if (groupProjects.length > 0 || includeEmptyInitiatives) {
      groups.push({
        key: initiative.id,
        initiative,
        label: initiative.name,
        projects: groupProjects,
      });
    }
  }

  const unassigned = projects.filter((project) => !assignedIds.has(project.id.toLowerCase()));
  if (unassigned.length > 0) {
    groups.push({
      key: NO_INITIATIVE_GROUP_KEY,
      initiative: null,
      label: NO_INITIATIVE_GROUP_LABEL,
      projects: unassigned,
    });
  }

  return groups;
}
