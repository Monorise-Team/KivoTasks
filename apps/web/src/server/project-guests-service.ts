import "server-only";
import {
  AddProjectGuestInput,
  KIVOTASKS_PERMISSIONS,
  type ProjectGuest,
  type ProjectGuestsList,
} from "@kivotasks/contracts";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";

import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getResourceRolesCoreClient } from "./core";
import { tryResolveOrganizationMemberNames, UNKNOWN_PERSON_NAME } from "./core-directory";
import {
  canManageProjectsForAllTeams,
  canSeeProject,
  formatProjectResourceId,
  invalidatePermissionCache,
  PERMISSION_DENIED_MESSAGE,
  requireAuthorizedSnapshot,
} from "./permissions";
import { prismaProjectsStore, type ProjectLocation } from "./projects-store-prisma";

type ProductResourceRole = Awaited<ReturnType<CoreClient["createProductResourceRole"]>>;

export const PROJECT_GUEST_ROLE_KEY = "kivotasks.guest";

const CORE_UNAVAILABLE_MESSAGE = "MonoriseCore jest chwilowo niedostępny";
const PROJECT_NOT_FOUND_MESSAGE = "Nie znaleziono projektu";
const GUEST_NOT_FOUND_MESSAGE = "Nie znaleziono gościa projektu";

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

function toProjectGuest(
  assignment: ProductResourceRole,
  names: ReadonlyMap<string, string>,
  caller: Caller,
): ProjectGuest {
  return {
    assignmentId: assignment.id,
    accountId: assignment.accountId,
    name: resolveDisplayName(assignment.accountId, names, caller),
    validUntil: assignment.validUntil,
    grantedByAccountId: assignment.grantedByAccountId,
    grantedByName: resolveDisplayName(assignment.grantedByAccountId, names, caller),
    createdAt: assignment.createdAt,
  };
}

async function resolveTeamVisibleProject(
  caller: Caller,
  projectId: string,
): Promise<{ snapshot: Awaited<ReturnType<typeof requireAuthorizedSnapshot>>; project: ProjectLocation }> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const project = await prismaProjectsStore.findProjectLocation(caller, projectId);
  if (!project || !canSeeProject(snapshot, project.teamIds)) {
    throw new ApiFailure(404, "NOT_FOUND", PROJECT_NOT_FOUND_MESSAGE);
  }
  return { snapshot, project };
}

async function listCoreProjectGuestAssignments(
  organizationId: string,
  projectId: string,
): Promise<ProductResourceRole[]> {
  try {
    const page = await getResourceRolesCoreClient().listProductResourceRoles({
      path: {
        organizationId,
        productKey: KIVOTASKS_PERMISSIONS.product,
      },
      query: {
        resourceId: formatProjectResourceId(projectId),
      },
    });
    return page.items.filter((item) => item.roleKey === PROJECT_GUEST_ROLE_KEY);
  } catch (error) {
    if (error instanceof CoreApiError) {
      throw new ApiFailure(503, "INTERNAL_ERROR", CORE_UNAVAILABLE_MESSAGE);
    }
    throw error;
  }
}

const MAX_PROJECT_GUESTS = 50;
const ALREADY_GUEST_MESSAGE = "Ta osoba ma już dostęp do projektu";
const GUEST_LIMIT_MESSAGE = `Projekt może mieć najwyżej ${MAX_PROJECT_GUESTS} gości`;

/**
 * Tłumaczy błąd Core po `createProductResourceRole`. Duplikat i limit KivoTasks sprawdza wcześniej sam
 * (lista z Core), więc tu zostają wyścigi i błędy konta. Core nie podaje pola, którego dotyczy błąd konta,
 * dlatego konto docelowe rozpoznajemy po słowie „docelow” w komunikacie (Core i atrapa Core), a resztę
 * traktujemy jak niedostępność Core.
 */
function mapCreateGuestCoreError(error: CoreApiError): ApiFailure {
  const message = error.message.toLowerCase();

  if (error.code === "APP_ACCESS_REQUIRED") {
    return new ApiFailure(
      409,
      "APP_ACCESS_REQUIRED",
      "Ta osoba nie ma włączonego KivoTasks. Poproś administratora firmy o jego włączenie.",
    );
  }
  if ((error.status === 404 || error.status === 409) && message.includes("docelow")) {
    return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "accountId", message: "Wybrana osoba nie ma aktywnego konta w firmie" },
    ]);
  }
  if (error.status === 409 && error.code === "CONFLICT") {
    return new ApiFailure(409, "CONFLICT", message.includes("już") ? ALREADY_GUEST_MESSAGE : GUEST_LIMIT_MESSAGE);
  }
  if (error.status === 422 && error.details.some((detail) => detail.field === "validUntil")) {
    return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "validUntil", message: "Data wygaśnięcia musi być w przyszłości" },
    ]);
  }
  return new ApiFailure(503, "INTERNAL_ERROR", CORE_UNAVAILABLE_MESSAGE);
}

/**
 * Zwraca listę gości projektu z MonoriseCore (`project:<id>`, rola `kivotasks.guest`, ADR-0109).
 * Wymaga widoczności projektu na poziomie zespołu (`canSeeProject`), inaczej `404`.
 */
export async function listProjectGuests(caller: Caller, projectId: string): Promise<ProjectGuestsList> {
  const { project } = await resolveTeamVisibleProject(caller, projectId);
  const assignments = await listCoreProjectGuestAssignments(caller.organizationId, project.id);

  const neededIds = new Set<string>();
  for (const assignment of assignments) {
    neededIds.add(assignment.accountId);
    neededIds.add(assignment.grantedByAccountId);
  }
  const names = await tryResolveOrganizationMemberNames(caller.organizationId, neededIds);

  return {
    guests: assignments.map((assignment) => toProjectGuest(assignment, names, caller)),
  };
}

/**
 * Udostępnia projekt osobie z firmy jako Gość (`kivotasks.guest`, ADR-0109).
 * Wymaga widoczności projektu (`404` przed `403`) oraz `kivotasks.projects.manage` na wszystkich zespołach projektu.
 */
export async function addProjectGuest(caller: Caller, projectId: string, rawInput: unknown): Promise<ProjectGuest> {
  const { snapshot, project } = await resolveTeamVisibleProject(caller, projectId);
  if (!canManageProjectsForAllTeams(snapshot, project.teamIds)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const input = AddProjectGuestInput.parse(rawInput);
  if (input.accountId.toLowerCase() === caller.accountId.toLowerCase()) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "accountId", message: "Nie możesz udostępnić projektu samemu sobie" },
    ]);
  }

  const existing = await listCoreProjectGuestAssignments(caller.organizationId, project.id);
  if (existing.some((item) => item.accountId.toLowerCase() === input.accountId.toLowerCase())) {
    throw new ApiFailure(409, "CONFLICT", ALREADY_GUEST_MESSAGE);
  }
  if (existing.length >= MAX_PROJECT_GUESTS) {
    throw new ApiFailure(409, "CONFLICT", GUEST_LIMIT_MESSAGE);
  }

  let created: ProductResourceRole;
  try {
    created = await getResourceRolesCoreClient().createProductResourceRole({
      path: {
        organizationId: caller.organizationId,
        productKey: KIVOTASKS_PERMISSIONS.product,
      },
      headers: {
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: {
        accountId: input.accountId,
        roleKey: PROJECT_GUEST_ROLE_KEY,
        resourceId: formatProjectResourceId(project.id),
        ...(input.validUntil ? { validUntil: input.validUntil } : {}),
        actorAccountId: caller.accountId,
      },
    });
  } catch (error) {
    if (error instanceof CoreApiError) {
      throw mapCreateGuestCoreError(error);
    }
    throw error;
  }

  invalidatePermissionCache({ organizationId: caller.organizationId, accountId: created.accountId });

  const names = await tryResolveOrganizationMemberNames(
    caller.organizationId,
    new Set([created.accountId, created.grantedByAccountId]),
  );
  return toProjectGuest(created, names, caller);
}

/**
 * Odbiera gościowi dostęp do projektu (`DELETE …/resource-roles/{assignmentId}`, ADR-0109).
 * Wcześniej sprawdza w Core, że przypisanie należy do tego projektu z rolą `kivotasks.guest` (inaczej `404`).
 */
export async function removeProjectGuest(caller: Caller, projectId: string, assignmentId: string): Promise<void> {
  const { snapshot, project } = await resolveTeamVisibleProject(caller, projectId);
  if (!canManageProjectsForAllTeams(snapshot, project.teamIds)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const assignments = await listCoreProjectGuestAssignments(caller.organizationId, project.id);
  const target = assignments.find((item) => item.id.toLowerCase() === assignmentId.toLowerCase());
  if (!target) {
    throw new ApiFailure(404, "NOT_FOUND", GUEST_NOT_FOUND_MESSAGE);
  }

  try {
    await getResourceRolesCoreClient().deleteProductResourceRole({
      path: {
        organizationId: caller.organizationId,
        productKey: KIVOTASKS_PERMISSIONS.product,
        assignmentId: target.id,
      },
      query: {
        actorAccountId: caller.accountId,
      },
    });
  } catch (error) {
    if (error instanceof CoreApiError) {
      if (error.status === 404) {
        throw new ApiFailure(404, "NOT_FOUND", GUEST_NOT_FOUND_MESSAGE);
      }
      throw new ApiFailure(503, "INTERNAL_ERROR", CORE_UNAVAILABLE_MESSAGE);
    }
    throw error;
  }

  invalidatePermissionCache({ organizationId: caller.organizationId, accountId: target.accountId });
}
