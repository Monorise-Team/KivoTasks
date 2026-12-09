import "server-only";
import {
  AddInitiativeProjectInput,
  CreateInitiativeInput,
  InitiativeListQuery,
  UpdateInitiativeInput,
  type InitiativeDetail,
  type InitiativeProject,
  type InitiativesList,
  type InitiativeSummary,
  type ProjectHealth,
  type ProjectPerson,
  type ProjectProgress,
  type ProjectStatus,
} from "@kivotasks/contracts";
import type { PermissionSnapshot } from "@monorise-team/permissions";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { isActiveOrganizationMember, tryResolveOrganizationMemberNames, UNKNOWN_PERSON_NAME } from "./core-directory";
import {
  ARCHIVED_INITIATIVE_READONLY_MESSAGE,
  prismaInitiativesStore,
  type RawInitiative,
  type RawInitiativeProject,
} from "./initiatives-store-prisma";
import {
  canManageInitiatives,
  guestProjectIdsFromSnapshot,
  readableIssueTeamsFilter,
  requireAuthorizedSnapshot,
  resolveProjectViewerAccess,
} from "./permissions";
import { computeProjectProgress } from "./project-helpers";
import { hydrateProjectSummary } from "./projects-service";

const MANAGE_INITIATIVES_DENIED_MESSAGE = "Inicjatywy zakłada i zmienia osoba zarządzająca projektami w całej firmie";
const INITIATIVE_NOT_FOUND_MESSAGE = "Nie znaleziono inicjatywy";
const OWNER_INVALID_MESSAGE = "Właściciel inicjatywy musi być aktywnym pracownikiem firmy z kontem";

const ACTIVE_HEALTH_STATUSES = new Set<ProjectStatus>(["BACKLOG", "PLANNED", "STARTED", "PAUSED"]);

const HEALTH_SEVERITY: Record<ProjectHealth, number> = {
  ON_TRACK: 1,
  AT_RISK: 2,
  OFF_TRACK: 3,
};

function queryParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    record[key] = value;
  }
  return record;
}

function assertCanManageInitiatives(snapshot: PermissionSnapshot): void {
  if (!canManageInitiatives(snapshot)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", MANAGE_INITIATIVES_DENIED_MESSAGE);
  }
}

function hasOrganizationInitiativeListAccess(snapshot: PermissionSnapshot): boolean {
  if (canManageInitiatives(snapshot)) return true;
  const teams = readableIssueTeamsFilter(snapshot);
  return teams === "ALL" || teams.length > 0;
}

function filterVisibleProjects(
  projects: readonly RawInitiativeProject[],
  snapshot: PermissionSnapshot,
): RawInitiativeProject[] {
  return projects.filter(
    (item) =>
      resolveProjectViewerAccess(snapshot, {
        id: item.summary.id,
        teamIds: item.summary.teams.map((team) => team.id),
      }) !== null,
  );
}

function computeInitiativeProgress(projects: readonly RawInitiativeProject[]): ProjectProgress {
  let total = 0;
  let completed = 0;
  let canceled = 0;
  for (const item of projects) {
    total += item.summary.progress.total;
    completed += item.summary.progress.completed;
    canceled += item.summary.progress.canceled;
  }
  return computeProjectProgress({ total, completed, canceled });
}

function computeInitiativeHealth(projects: readonly RawInitiativeProject[]): ProjectHealth | null {
  let worst: ProjectHealth | null = null;
  for (const item of projects) {
    if (!ACTIVE_HEALTH_STATUSES.has(item.summary.status)) continue;
    if (item.health === null) continue;
    if (worst === null || HEALTH_SEVERITY[item.health] > HEALTH_SEVERITY[worst]) {
      worst = item.health;
    }
  }
  return worst;
}

function resolveDisplayName(accountId: string, names: ReadonlyMap<string, string>, caller: Caller): string {
  const key = accountId.toLowerCase();
  const fromDir = names.get(key);
  if (fromDir && fromDir !== UNKNOWN_PERSON_NAME) {
    return fromDir;
  }
  if (key === caller.accountId.toLowerCase()) {
    const fromSession = caller.session?.profile.name?.trim();
    if (fromSession) return fromSession;
  }
  return fromDir ?? UNKNOWN_PERSON_NAME;
}

function toPerson(accountId: string, names: ReadonlyMap<string, string>, caller: Caller): ProjectPerson {
  return {
    accountId,
    name: resolveDisplayName(accountId, names, caller),
  };
}

function toInitiativeSummary(
  row: RawInitiative,
  visibleProjects: readonly RawInitiativeProject[],
  names: ReadonlyMap<string, string>,
  caller: Caller,
): InitiativeSummary {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    owner: row.ownerAccountId ? toPerson(row.ownerAccountId, names, caller) : null,
    targetDate: row.targetDate,
    sortOrder: row.sortOrder,
    archivedAt: row.archivedAt,
    projectIds: visibleProjects.map((item) => item.summary.id),
    progress: computeInitiativeProgress(visibleProjects),
    health: computeInitiativeHealth(visibleProjects),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function hydrateDetail(
  row: RawInitiative,
  visibleProjects: readonly RawInitiativeProject[],
  caller: Caller,
  snapshot: PermissionSnapshot,
): Promise<InitiativeDetail> {
  const neededIds = new Set<string>();
  if (row.ownerAccountId) neededIds.add(row.ownerAccountId);
  for (const item of visibleProjects) {
    if (item.summary.leadAccountId) neededIds.add(item.summary.leadAccountId);
  }

  const names = await tryResolveOrganizationMemberNames(caller.organizationId, neededIds);
  const summary = toInitiativeSummary(row, visibleProjects, names, caller);
  const projects: InitiativeProject[] = visibleProjects.map((item) => ({
    ...hydrateProjectSummary(item.summary, names, caller, snapshot),
    health: item.health,
  }));

  return {
    ...summary,
    description: row.description,
    creatorAccountId: row.creatorAccountId,
    projects,
    canManage: canManageInitiatives(snapshot),
  };
}

async function assertActiveOwner(organizationId: string, ownerAccountId: string): Promise<void> {
  const isActive = await isActiveOrganizationMember(organizationId, ownerAccountId);
  if (!isActive) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "ownerAccountId", message: OWNER_INVALID_MESSAGE },
    ]);
  }
}

/**
 * Zwraca listę inicjatyw firmy (z opcjonalnym filtrem statusu i archiwum).
 * Osoby z dostępem do co najmniej jednego zespołu lub `projects.manage` w całej firmie widzą wszystkie inicjatywy,
 * a goście (`RESOURCE`) wyłącznie inicjatywy zawierające co najmniej jeden udostępniony im aktywny projekt.
 */
export async function listInitiatives(caller: Caller, searchParams: URLSearchParams): Promise<InitiativesList> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const parsed = InitiativeListQuery.parse(queryParamsToRecord(searchParams));

  const hasOrgAccess = hasOrganizationInitiativeListAccess(snapshot);
  if (!hasOrgAccess && guestProjectIdsFromSnapshot(snapshot).length === 0) {
    return { initiatives: [] };
  }

  const rawInitiatives = await prismaInitiativesStore.listInitiatives(caller, {
    status: parsed.status,
    includeArchived: parsed.includeArchived,
  });

  const visibleEntries: { row: RawInitiative; visibleProjects: RawInitiativeProject[] }[] = [];
  for (const row of rawInitiatives) {
    const visibleProjects = filterVisibleProjects(row.projects, snapshot);
    if (!hasOrgAccess && visibleProjects.length === 0) {
      continue;
    }
    visibleEntries.push({ row, visibleProjects });
  }

  const ownerIds = new Set<string>();
  for (const entry of visibleEntries) {
    if (entry.row.ownerAccountId) ownerIds.add(entry.row.ownerAccountId);
  }
  const names = await tryResolveOrganizationMemberNames(caller.organizationId, ownerIds);

  return {
    initiatives: visibleEntries.map((entry) => toInitiativeSummary(entry.row, entry.visibleProjects, names, caller)),
  };
}

/** Tworzy inicjatywę (`kivotasks.projects.manage` w całej firmie) i przypina wskazane projekty. */
export async function createInitiative(caller: Caller, rawInput: unknown): Promise<InitiativeDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  assertCanManageInitiatives(snapshot);

  const input = CreateInitiativeInput.parse(rawInput);
  const ownerAccountId = input.ownerAccountId ?? null;
  if (ownerAccountId !== null) {
    await assertActiveOwner(caller.organizationId, ownerAccountId);
  }

  const projectIds = [...new Set(input.projectIds ?? [])];
  const created = await prismaInitiativesStore.createInitiative(caller, {
    name: input.name,
    description: input.description ?? null,
    status: input.status,
    ownerAccountId,
    targetDate: input.targetDate ?? null,
    projectIds,
  });

  return hydrateDetail(created, filterVisibleProjects(created.projects, snapshot), caller, snapshot);
}

/** Szczegóły inicjatywy; niewidoczne dla gościa oraz nieistniejące zwracają `404 NOT_FOUND`. */
export async function getInitiative(caller: Caller, initiativeId: string): Promise<InitiativeDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const hasOrgAccess = hasOrganizationInitiativeListAccess(snapshot);
  if (!hasOrgAccess && guestProjectIdsFromSnapshot(snapshot).length === 0) {
    throw new ApiFailure(404, "NOT_FOUND", INITIATIVE_NOT_FOUND_MESSAGE);
  }

  const row = await prismaInitiativesStore.getInitiativeById(caller, initiativeId);
  if (!row) {
    throw new ApiFailure(404, "NOT_FOUND", INITIATIVE_NOT_FOUND_MESSAGE);
  }

  const visibleProjects = filterVisibleProjects(row.projects, snapshot);
  if (!hasOrgAccess && visibleProjects.length === 0) {
    throw new ApiFailure(404, "NOT_FOUND", INITIATIVE_NOT_FOUND_MESSAGE);
  }

  return hydrateDetail(row, visibleProjects, caller, snapshot);
}

/** Aktualizuje pola inicjatywy lub archiwizuje/przywraca ją (`kivotasks.projects.manage` w całej firmie). */
export async function updateInitiative(
  caller: Caller,
  initiativeId: string,
  rawInput: unknown,
): Promise<InitiativeDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  assertCanManageInitiatives(snapshot);

  const input = UpdateInitiativeInput.parse(rawInput);
  if (input.ownerAccountId !== undefined && input.ownerAccountId !== null) {
    const existing = await prismaInitiativesStore.findInitiativeState(caller, initiativeId);
    if (!existing) {
      throw new ApiFailure(404, "NOT_FOUND", INITIATIVE_NOT_FOUND_MESSAGE);
    }
    const hasOtherChanges =
      input.name !== undefined ||
      input.description !== undefined ||
      input.status !== undefined ||
      input.ownerAccountId !== undefined ||
      input.targetDate !== undefined ||
      input.sortOrder !== undefined;
    if (existing.archivedAt !== null && (input.archived !== false || hasOtherChanges)) {
      throw new ApiFailure(409, "CONFLICT", ARCHIVED_INITIATIVE_READONLY_MESSAGE);
    }
    await assertActiveOwner(caller.organizationId, input.ownerAccountId);
  }

  const updated = await prismaInitiativesStore.updateInitiative(caller, initiativeId, input);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", INITIATIVE_NOT_FOUND_MESSAGE);
  }

  return hydrateDetail(updated, filterVisibleProjects(updated.projects, snapshot), caller, snapshot);
}

/** Idempotentnie dodaje aktywny projekt firmy do inicjatywy (`kivotasks.projects.manage` w całej firmie). */
export async function addInitiativeProject(
  caller: Caller,
  initiativeId: string,
  rawInput: unknown,
): Promise<InitiativeDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  assertCanManageInitiatives(snapshot);

  const input = AddInitiativeProjectInput.parse(rawInput);
  const updated = await prismaInitiativesStore.addInitiativeProject(caller, initiativeId, input);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", INITIATIVE_NOT_FOUND_MESSAGE);
  }

  return hydrateDetail(updated, filterVisibleProjects(updated.projects, snapshot), caller, snapshot);
}

/** Idempotentnie odpina projekt od inicjatywy (`204`, `kivotasks.projects.manage` w całej firmie). */
export async function removeInitiativeProject(caller: Caller, initiativeId: string, projectId: string): Promise<void> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  assertCanManageInitiatives(snapshot);

  const ok = await prismaInitiativesStore.removeInitiativeProject(caller, initiativeId, projectId);
  if (!ok) {
    throw new ApiFailure(404, "NOT_FOUND", INITIATIVE_NOT_FOUND_MESSAGE);
  }
}
