import "server-only";
import {
  AddProjectMemberInput,
  CreateProjectInput,
  CreateProjectMilestoneInput,
  CreateProjectUpdateInput,
  ProjectListQuery,
  ProjectUpdatesQuery,
  UpdateProjectInput,
  UpdateProjectMilestoneInput,
  UpdateProjectUpdateInput,
  type PaginatedResult,
  type ProjectDetail,
  type ProjectMembersList,
  type ProjectMilestone,
  type ProjectPerson,
  type ProjectsList,
  type ProjectSummary,
  type ProjectUpdate,
} from "@kivotasks/contracts";
import type { PermissionSnapshot } from "@monorise-team/permissions";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { decodeTimeIdCursor } from "./collaboration-helpers";
import { listTeamMembersWithAccount, tryResolveOrganizationMemberNames, UNKNOWN_PERSON_NAME } from "./core-directory";
import {
  canManageProjectsForAllTeams,
  canSeeProject,
  hasAnyProjectManage,
  PERMISSION_DENIED_MESSAGE,
  requireAuthorizedSnapshot,
  resolveProjectViewerAccess,
  resolveReadableIssueScope,
} from "./permissions";
import {
  prismaProjectsStore,
  type LockedProjectAuthContext,
  type ProjectLocation,
  type RawProjectDetail,
  type RawProjectSummary,
  type RawProjectUpdate,
} from "./projects-store-prisma";

const ARCHIVED_PROJECT_READONLY_MESSAGE =
  "Zarchiwizowany projekt jest tylko do odczytu; najpierw przywróć go z archiwum";
const TEAM_SET_CHANGED_CONFLICT_MESSAGE = "Zespoły projektu zmieniły się, spróbuj ponownie";

function queryParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    record[key] = value;
  }
  return record;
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

function hydrateUpdate(raw: RawProjectUpdate, names: ReadonlyMap<string, string>, caller: Caller): ProjectUpdate {
  return {
    id: raw.id,
    projectId: raw.projectId,
    author: toPerson(raw.authorAccountId, names, caller),
    health: raw.health,
    body: raw.body,
    createdAt: raw.createdAt,
    editedAt: raw.editedAt,
  };
}

export function hydrateProjectSummary(
  raw: RawProjectSummary,
  names: ReadonlyMap<string, string>,
  caller: Caller,
  snapshot: PermissionSnapshot,
): ProjectSummary {
  const teamIds = raw.teams.map((team) => team.id);
  const viewerAccess = resolveProjectViewerAccess(snapshot, { id: raw.id, teamIds }) ?? "TEAM";
  const summary: ProjectSummary = {
    id: raw.id,
    name: raw.name,
    color: raw.color,
    status: raw.status,
    lead: raw.leadAccountId ? toPerson(raw.leadAccountId, names, caller) : null,
    teams: raw.teams,
    startDate: raw.startDate,
    targetDate: raw.targetDate,
    startedAt: raw.startedAt,
    completedAt: raw.completedAt,
    canceledAt: raw.canceledAt,
    archivedAt: raw.archivedAt,
    sortOrder: raw.sortOrder,
    progress: raw.progress,
    viewerAccess,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
  if (raw.milestones !== undefined) {
    summary.milestones = raw.milestones;
  }
  return summary;
}

async function hydrateDetail(
  raw: RawProjectDetail,
  caller: Caller,
  snapshot: PermissionSnapshot,
): Promise<ProjectDetail> {
  const neededIds = new Set<string>();
  if (raw.leadAccountId) neededIds.add(raw.leadAccountId);
  for (const id of raw.memberAccountIds) neededIds.add(id);
  if (raw.latestUpdate) neededIds.add(raw.latestUpdate.authorAccountId);

  const names = await tryResolveOrganizationMemberNames(caller.organizationId, neededIds);
  const summary = hydrateProjectSummary(raw, names, caller, snapshot);
  const members = raw.memberAccountIds.map((accountId) => toPerson(accountId, names, caller));
  const teamIds = raw.teams.map((team) => team.id);

  return {
    ...summary,
    description: raw.description,
    members,
    milestones: raw.milestones,
    latestUpdate: raw.latestUpdate ? hydrateUpdate(raw.latestUpdate, names, caller) : null,
    creatorAccountId: raw.creatorAccountId,
    canManageGuests: canSeeProject(snapshot, teamIds) && canManageProjectsForAllTeams(snapshot, teamIds),
  };
}

async function listActiveAccountIdsAcrossTeams(
  organizationId: string,
  teamIds: readonly string[],
): Promise<Set<string>> {
  const uniqueTeamIds = [...new Set(teamIds)];
  const teamMemberLists = await Promise.all(
    uniqueTeamIds.map((teamId) => listTeamMembersWithAccount(organizationId, teamId)),
  );
  const activeAccountIds = new Set<string>();
  for (const members of teamMemberLists) {
    for (const member of members) {
      activeAccountIds.add(member.accountId.toLowerCase());
    }
  }
  return activeAccountIds;
}

function sameTeamSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a.map((id) => id.toLowerCase()));
  if (setA.size !== b.length) return false;
  return b.every((id) => setA.has(id.toLowerCase()));
}

function isProjectLead(project: Pick<LockedProjectAuthContext, "leadAccountId">, caller: Caller): boolean {
  return project.leadAccountId !== null && project.leadAccountId.toLowerCase() === caller.accountId.toLowerCase();
}

function isProjectMember(project: Pick<LockedProjectAuthContext, "memberAccountIds">, caller: Caller): boolean {
  const target = caller.accountId.toLowerCase();
  return project.memberAccountIds.some((id) => id.toLowerCase() === target);
}

function assertVisibleProject(snapshot: PermissionSnapshot, teamIds: readonly string[]): void {
  // 404 przed 403 dla projektów spoza zasięgu osoby (poziom TEAM; mutacje nie są dostępne dla gości)
  if (!canSeeProject(snapshot, teamIds)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }
}

function assertCanReadProject(
  snapshot: PermissionSnapshot,
  project: { readonly id: string; readonly teamIds: readonly string[] },
): void {
  if (resolveProjectViewerAccess(snapshot, project) === null) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }
}

async function resolveVisibleProject(
  caller: Caller,
  projectId: string,
): Promise<{ snapshot: PermissionSnapshot; project: ProjectLocation }> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const project = await prismaProjectsStore.findProjectLocation(caller, projectId);
  if (!project) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }
  assertVisibleProject(snapshot, project.teamIds);
  return { snapshot, project };
}

function assertCanEditProjectProperties(
  snapshot: PermissionSnapshot,
  caller: Caller,
  project: Pick<LockedProjectAuthContext, "leadAccountId" | "teamIds">,
): void {
  if (!isProjectLead(project, caller) && !canManageProjectsForAllTeams(snapshot, project.teamIds)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
}

function assertCanMutateProject(
  snapshot: PermissionSnapshot,
  caller: Caller,
  project: Pick<LockedProjectAuthContext, "leadAccountId" | "teamIds" | "archivedAt">,
): void {
  assertVisibleProject(snapshot, project.teamIds);
  assertCanEditProjectProperties(snapshot, caller, project);
  if (project.archivedAt !== null) {
    throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
  }
}

function assertCanUpdateProject(
  snapshot: PermissionSnapshot,
  caller: Caller,
  project: Pick<LockedProjectAuthContext, "leadAccountId" | "teamIds" | "archivedAt">,
  input: UpdateProjectInput,
  flags: { wantsTeamChange: boolean; wantsArchiveChange: boolean; wantsPropertyChange: boolean },
): void {
  assertVisibleProject(snapshot, project.teamIds);
  const canManageCurrent = canManageProjectsForAllTeams(snapshot, project.teamIds);

  if (flags.wantsTeamChange || flags.wantsArchiveChange) {
    if (!canManageCurrent) {
      throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
    }
    if (input.teamIds !== undefined && !canManageProjectsForAllTeams(snapshot, input.teamIds)) {
      throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
    }
  }

  if (flags.wantsPropertyChange && !isProjectLead(project, caller) && !canManageCurrent) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  if (project.archivedAt !== null && (input.archived !== false || flags.wantsPropertyChange || flags.wantsTeamChange)) {
    throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
  }
}

function assertCanCreateProjectUpdate(
  snapshot: PermissionSnapshot,
  caller: Caller,
  project: Pick<LockedProjectAuthContext, "leadAccountId" | "memberAccountIds" | "teamIds" | "archivedAt">,
): void {
  assertVisibleProject(snapshot, project.teamIds);
  const canCreate =
    isProjectLead(project, caller) ||
    isProjectMember(project, caller) ||
    canManageProjectsForAllTeams(snapshot, project.teamIds);
  if (!canCreate) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  if (project.archivedAt !== null) {
    throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
  }
}

// ── Projekty ────────────────────────────────────────────────────────────────

export async function listProjects(caller: Caller, searchParams: URLSearchParams): Promise<ProjectsList> {
  const { snapshot, readScope } = await resolveReadableIssueScope(caller);
  const parsed = ProjectListQuery.parse(queryParamsToRecord(searchParams));

  const rawProjects = await prismaProjectsStore.listProjects(caller, {
    readScope,
    sharedWithMe: parsed.sharedWithMe,
    status: parsed.status,
    teamId: parsed.teamId,
    includeArchived: parsed.includeArchived,
    includeMilestones: parsed.includeMilestones,
  });

  const leadIds = new Set<string>();
  for (const project of rawProjects) {
    if (project.leadAccountId) leadIds.add(project.leadAccountId);
  }
  const names = await tryResolveOrganizationMemberNames(caller.organizationId, leadIds);

  return {
    projects: rawProjects.map((project) => hydrateProjectSummary(project, names, caller, snapshot)),
  };
}

export async function createProject(caller: Caller, rawInput: unknown): Promise<ProjectDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  if (!hasAnyProjectManage(snapshot)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  const input = CreateProjectInput.parse(rawInput);

  if (!canManageProjectsForAllTeams(snapshot, input.teamIds)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const activeTeamIds = await prismaProjectsStore.findActiveTeamIds(caller, input.teamIds);
  if (activeTeamIds.length !== input.teamIds.length) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "teamIds", message: "Wszystkie wybrane zespoły muszą istnieć i być aktywne" },
    ]);
  }

  const leadAccountId = input.leadAccountId ?? null;
  const memberAccountIds = input.memberAccountIds ?? [];
  if (leadAccountId !== null || memberAccountIds.length > 0) {
    const allowedAccountIds = await listActiveAccountIdsAcrossTeams(caller.organizationId, input.teamIds);
    if (leadAccountId !== null && !allowedAccountIds.has(leadAccountId.toLowerCase())) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        {
          field: "leadAccountId",
          message: "Osoba prowadząca musi być członkiem jednego z zespołów projektu z aktywnym kontem",
        },
      ]);
    }
    for (const memberId of memberAccountIds) {
      if (!allowedAccountIds.has(memberId.toLowerCase())) {
        throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
          {
            field: "memberAccountIds",
            message: "Każdy członek projektu musi być członkiem jednego z zespołów projektu z aktywnym kontem",
          },
        ]);
      }
    }
  }

  const created = await prismaProjectsStore.createProject(caller, {
    name: input.name,
    description: input.description ?? null,
    color: input.color,
    status: input.status,
    leadAccountId,
    startDate: input.startDate ?? null,
    targetDate: input.targetDate ?? null,
    teamIds: input.teamIds,
    memberAccountIds,
  });

  return hydrateDetail(created, caller, snapshot);
}

export async function getProject(caller: Caller, projectId: string): Promise<ProjectDetail> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const detail = await prismaProjectsStore.getProjectDetail(caller, projectId, (locked) => {
    assertCanReadProject(snapshot, locked);
  });
  if (!detail) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }
  return hydrateDetail(detail, caller, snapshot);
}

export async function updateProject(caller: Caller, projectId: string, rawInput: unknown): Promise<ProjectDetail> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  const input = UpdateProjectInput.parse(rawInput);

  const flags = {
    wantsTeamChange: input.teamIds !== undefined,
    wantsArchiveChange: input.archived !== undefined,
    wantsPropertyChange:
      input.name !== undefined ||
      input.description !== undefined ||
      input.color !== undefined ||
      input.status !== undefined ||
      input.leadAccountId !== undefined ||
      input.startDate !== undefined ||
      input.targetDate !== undefined ||
      input.sortOrder !== undefined,
  };

  assertCanUpdateProject(snapshot, caller, project, input, flags);

  const effectiveStart = input.startDate !== undefined ? input.startDate : project.startDate;
  const effectiveTarget = input.targetDate !== undefined ? input.targetDate : project.targetDate;
  if (effectiveStart && effectiveTarget && effectiveTarget < effectiveStart) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "targetDate", message: "Data docelowa nie może być wcześniejsza niż data rozpoczęcia" },
    ]);
  }

  if (input.teamIds !== undefined) {
    const currentTeamSet = new Set(project.teamIds);
    const addedTeamIds = input.teamIds.filter((teamId) => !currentTeamSet.has(teamId));
    if (addedTeamIds.length > 0) {
      const activeAddedTeamIds = await prismaProjectsStore.findActiveTeamIds(caller, addedTeamIds);
      if (activeAddedTeamIds.length !== addedTeamIds.length) {
        throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
          { field: "teamIds", message: "Wszystkie wybrane zespoły muszą istnieć i być aktywne" },
        ]);
      }
    }
  }

  let validatedLeadTeamIds: readonly string[] | null = null;
  if (input.leadAccountId !== undefined && input.leadAccountId !== null) {
    const effectiveTeamIds = input.teamIds ?? project.teamIds;
    validatedLeadTeamIds = effectiveTeamIds;
    const allowedAccountIds = await listActiveAccountIdsAcrossTeams(caller.organizationId, effectiveTeamIds);
    if (!allowedAccountIds.has(input.leadAccountId.toLowerCase())) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        {
          field: "leadAccountId",
          message: "Osoba prowadząca musi być członkiem jednego z zespołów projektu z aktywnym kontem",
        },
      ]);
    }
  }

  const updated = await prismaProjectsStore.updateProject(caller, projectId, input, (locked) => {
    assertCanUpdateProject(snapshot, caller, locked, input, flags);
    if (validatedLeadTeamIds !== null) {
      const lockedEffectiveTeamIds = input.teamIds ?? locked.teamIds;
      if (!sameTeamSet(lockedEffectiveTeamIds, validatedLeadTeamIds)) {
        throw new ApiFailure(409, "CONFLICT", TEAM_SET_CHANGED_CONFLICT_MESSAGE);
      }
    }
  });
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }
  return hydrateDetail(updated, caller, snapshot);
}

// Uwaga (ADR-0109): KivoTasks nie ma dziś usuwania projektów (tylko archiwizację).
// Gdy powstanie `DELETE /api/v1/projects/{projectId}`, należy po usunięciu projektu odebrać wszystkie
// przypisania gości w MonoriseCore przez `getResourceRolesCoreClient().deleteProductResourceRoles(...)`
// z `resourceId: formatProjectResourceId(projectId)` oraz wyczyścić pamięć podręczną uprawnień.

// ── Członkowie projektu ─────────────────────────────────────────────────────

export async function addProjectMember(
  caller: Caller,
  projectId: string,
  rawInput: unknown,
): Promise<ProjectMembersList> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  assertCanMutateProject(snapshot, caller, project);

  const input = AddProjectMemberInput.parse(rawInput);
  const validatedTeamIds = project.teamIds;
  const allowedAccountIds = await listActiveAccountIdsAcrossTeams(caller.organizationId, validatedTeamIds);
  if (!allowedAccountIds.has(input.accountId.toLowerCase())) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      {
        field: "accountId",
        message: "Członek projektu musi być członkiem jednego z zespołów projektu z aktywnym kontem",
      },
    ]);
  }

  const memberIds = await prismaProjectsStore.addProjectMember(caller, projectId, input.accountId, (locked) => {
    assertCanMutateProject(snapshot, caller, locked);
    if (!sameTeamSet(locked.teamIds, validatedTeamIds)) {
      throw new ApiFailure(409, "CONFLICT", TEAM_SET_CHANGED_CONFLICT_MESSAGE);
    }
  });
  if (!memberIds) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }

  const names = await tryResolveOrganizationMemberNames(caller.organizationId, new Set(memberIds));
  return {
    members: memberIds.map((accountId) => toPerson(accountId, names, caller)),
  };
}

export async function removeProjectMember(caller: Caller, projectId: string, accountId: string): Promise<void> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  assertCanMutateProject(snapshot, caller, project);
  if (project.leadAccountId !== null && project.leadAccountId.toLowerCase() === accountId.toLowerCase()) {
    throw new ApiFailure(
      409,
      "CONFLICT",
      "Nie można usunąć osoby prowadzącej z członków projektu; najpierw zmień osobę prowadzącą",
    );
  }

  const ok = await prismaProjectsStore.removeProjectMember(caller, projectId, accountId, (locked) => {
    assertCanMutateProject(snapshot, caller, locked);
    if (locked.leadAccountId !== null && locked.leadAccountId.toLowerCase() === accountId.toLowerCase()) {
      throw new ApiFailure(
        409,
        "CONFLICT",
        "Nie można usunąć osoby prowadzącej z członków projektu; najpierw zmień osobę prowadzącą",
      );
    }
  });
  if (!ok) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }
}

// ── Kamienie milowe projektu ────────────────────────────────────────────────

export async function createProjectMilestone(
  caller: Caller,
  projectId: string,
  rawInput: unknown,
): Promise<ProjectMilestone> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  assertCanMutateProject(snapshot, caller, project);

  const input = CreateProjectMilestoneInput.parse(rawInput);
  const created = await prismaProjectsStore.createProjectMilestone(
    caller,
    {
      projectId,
      name: input.name,
      description: input.description ?? null,
      targetDate: input.targetDate ?? null,
      sortOrder: input.sortOrder,
    },
    (locked) => {
      assertCanMutateProject(snapshot, caller, locked);
    },
  );
  if (!created) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }
  return created;
}

export async function updateProjectMilestone(
  caller: Caller,
  projectId: string,
  milestoneId: string,
  rawInput: unknown,
): Promise<ProjectMilestone> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  assertCanMutateProject(snapshot, caller, project);

  const input = UpdateProjectMilestoneInput.parse(rawInput);
  const updated = await prismaProjectsStore.updateProjectMilestone(caller, projectId, milestoneId, input, (locked) => {
    assertCanMutateProject(snapshot, caller, locked);
  });
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono kamienia milowego");
  }
  return updated;
}

export async function deleteProjectMilestone(caller: Caller, projectId: string, milestoneId: string): Promise<void> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  assertCanMutateProject(snapshot, caller, project);

  const deleted = await prismaProjectsStore.deleteProjectMilestone(caller, projectId, milestoneId, (locked) => {
    assertCanMutateProject(snapshot, caller, locked);
  });
  if (!deleted) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono kamienia milowego");
  }
}

// ── Aktualizacje projektu ───────────────────────────────────────────────────

export async function listProjectUpdates(
  caller: Caller,
  projectId: string,
  searchParams: URLSearchParams,
): Promise<PaginatedResult<ProjectUpdate>> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const parsed = ProjectUpdatesQuery.parse(queryParamsToRecord(searchParams));
  const cursor = parsed.cursor ? decodeTimeIdCursor(parsed.cursor) : undefined;

  const page = await prismaProjectsStore.listProjectUpdates(
    caller,
    {
      projectId,
      limit: parsed.limit,
      cursor,
    },
    (locked) => {
      assertCanReadProject(snapshot, locked);
    },
  );
  if (!page) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }

  const authorIds = new Set(page.items.map((item) => item.authorAccountId));
  const names = await tryResolveOrganizationMemberNames(caller.organizationId, authorIds);

  return {
    items: page.items.map((item) => hydrateUpdate(item, names, caller)),
    nextCursor: page.nextCursor,
  };
}

export async function createProjectUpdate(
  caller: Caller,
  projectId: string,
  rawInput: unknown,
): Promise<ProjectUpdate> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  assertCanCreateProjectUpdate(snapshot, caller, project);

  const input = CreateProjectUpdateInput.parse(rawInput);
  const created = await prismaProjectsStore.createProjectUpdate(
    caller,
    {
      projectId,
      health: input.health,
      body: input.body,
    },
    (locked) => {
      assertCanCreateProjectUpdate(snapshot, caller, locked);
    },
  );
  if (!created) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono projektu");
  }

  const names = await tryResolveOrganizationMemberNames(caller.organizationId, new Set([created.authorAccountId]));
  return hydrateUpdate(created, names, caller);
}

export async function updateProjectUpdate(
  caller: Caller,
  projectId: string,
  updateId: string,
  rawInput: unknown,
): Promise<ProjectUpdate> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  const existing = await prismaProjectsStore.findProjectUpdateLocation(caller, projectId, updateId);
  if (!existing || existing.deletedAt !== null) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono aktualizacji projektu");
  }
  if (existing.authorAccountId.toLowerCase() !== caller.accountId.toLowerCase()) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Tylko autor może edytować swoją aktualizację");
  }
  if (project.archivedAt !== null) {
    throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
  }

  const input = UpdateProjectUpdateInput.parse(rawInput);
  const updated = await prismaProjectsStore.updateProjectUpdate(
    caller,
    projectId,
    updateId,
    input,
    (lockedProject, lockedUpdate) => {
      assertVisibleProject(snapshot, lockedProject.teamIds);
      if (!lockedUpdate) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono aktualizacji projektu");
      }
      if (lockedUpdate.authorAccountId.toLowerCase() !== caller.accountId.toLowerCase()) {
        throw new ApiFailure(403, "PERMISSION_DENIED", "Tylko autor może edytować swoją aktualizację");
      }
      if (lockedProject.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }
    },
  );
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono aktualizacji projektu");
  }

  const names = await tryResolveOrganizationMemberNames(caller.organizationId, new Set([updated.authorAccountId]));
  return hydrateUpdate(updated, names, caller);
}

export async function deleteProjectUpdate(caller: Caller, projectId: string, updateId: string): Promise<void> {
  const { snapshot, project } = await resolveVisibleProject(caller, projectId);
  const existing = await prismaProjectsStore.findProjectUpdateLocation(caller, projectId, updateId);
  if (!existing || existing.deletedAt !== null) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono aktualizacji projektu");
  }

  const isAuthor = existing.authorAccountId.toLowerCase() === caller.accountId.toLowerCase();
  if (!isAuthor && !canManageProjectsForAllTeams(snapshot, project.teamIds)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do usunięcia tej aktualizacji");
  }
  if (project.archivedAt !== null) {
    throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
  }

  const deleted = await prismaProjectsStore.softDeleteProjectUpdate(
    caller,
    projectId,
    updateId,
    (lockedProject, lockedUpdate) => {
      assertVisibleProject(snapshot, lockedProject.teamIds);
      if (!lockedUpdate) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono aktualizacji projektu");
      }
      const lockedIsAuthor = lockedUpdate.authorAccountId.toLowerCase() === caller.accountId.toLowerCase();
      if (!lockedIsAuthor && !canManageProjectsForAllTeams(snapshot, lockedProject.teamIds)) {
        throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do usunięcia tej aktualizacji");
      }
      if (lockedProject.archivedAt !== null) {
        throw new ApiFailure(409, "CONFLICT", ARCHIVED_PROJECT_READONLY_MESSAGE);
      }
    },
  );
  if (!deleted) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono aktualizacji projektu");
  }
}
