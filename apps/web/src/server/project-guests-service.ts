import "server-only";
import {
  AddProjectGuestInput,
  KIVOTASKS_PERMISSIONS,
  type ProjectGuest,
  type ProjectGuestsList,
} from "@kivotasks/contracts";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";

type ProductResourceRole = Awaited<ReturnType<CoreClient["createProductResourceRole"]>>;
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

function mapCreateGuestCoreError(error: CoreApiError): ApiFailure {
  const lowerMessage = error.message.toLowerCase();

  if (error.status === 409 && error.code === "APP_ACCESS_REQUIRED") {
    return new ApiFailure(
      409,
      "APP_ACCESS_REQUIRED",
      "Ta osoba nie ma włączonego KivoTasks. Poproś administratora firmy o jego włączenie.",
    );
  }

  if (error.status === 409 && error.code === "CONFLICT") {
    if (lowerMessage.includes("nie jest aktywne")) {
      if (lowerMessage.includes("wykonawcy")) {
        return new ApiFailure(503, "INTERNAL_ERROR", CORE_UNAVAILABLE_MESSAGE);
      }
      return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "accountId", message: "Wybrana osoba nie ma aktywnego konta w firmie" },
      ]);
    }
    if (lowerMessage.includes("limit")) {
      return new ApiFailure(409, "CONFLICT", "Osiągnięto limit gości w tym projekcie");
    }
    return new ApiFailure(409, "CONFLICT", "Ta osoba ma już dostęp do projektu");
  }

  if (error.status === 404 && error.code === "NOT_FOUND") {
    if (!lowerMessage.includes("szablonu") && !lowerMessage.includes("wykonawcy") && lowerMessage.includes("konta")) {
      return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "accountId", message: "Nie znaleziono tej osoby w firmie" },
      ]);
    }
    return new ApiFailure(503, "INTERNAL_ERROR", CORE_UNAVAILABLE_MESSAGE);
  }

  if (error.status === 422 && error.code === "VALIDATION_FAILED") {
    if (error.details.some((detail) => detail.field === "validUntil") || lowerMessage.includes("validuntil")) {
      return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "validUntil", message: "Data wygaśnięcia musi być w przyszłości" },
      ]);
    }
    if (error.details.some((detail) => detail.field === "accountId")) {
      return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "accountId", message: "Niepoprawny identyfikator konta" },
      ]);
    }
    return new ApiFailure(503, "INTERNAL_ERROR", CORE_UNAVAILABLE_MESSAGE);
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
