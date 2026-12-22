import "server-only";
import {
  can,
  createPermissionCache,
  scopeOf,
  type AccessScope,
  type PermissionCacheFilter,
  type PermissionSnapshot,
} from "@monorise-team/permissions";
import {
  KIVOTASKS_PERMISSIONS,
  type Capabilities,
  type IssueViewerAccess,
  type KivotasksPermissionKey,
  type PersonListKind,
  type ProjectViewerAccess,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getMachineCoreClient } from "./core";

/**
 * Komunikat zwracany, gdy produkt `kivotasks` nie znajduje się w `snapshot.products` (brak dostępu firmy
 * albo brak włączonego KivoTasks na koncie; z samej migawki nie da się tych sytuacji rozróżnić).
 */
export const PRODUCT_ACCESS_REQUIRED_MESSAGE =
  "KivoTasks nie jest włączony dla Twojego konta. Poproś Ownera firmy o dostęp.";

export const PERMISSION_DENIED_MESSAGE = "Brak uprawnienia do tej operacji";

type PermissionCache = ReturnType<typeof createPermissionCache>;

/**
 * Jedna pamięć na proces. Next.js wczytuje `instrumentation.ts` (pobieranie zdarzeń z Core) i trasy API
 * jako osobne kopie modułów, więc zwykła zmienna modułu dałaby dwie różne pamięci: zdarzenie czyściłoby
 * nie tę, z której korzystają trasy.
 */
const processGlobal = globalThis as typeof globalThis & { __kivotasksPermissionCache?: PermissionCache };
const permissionCache = (processGlobal.__kivotasksPermissionCache ??= createPermissionCache({
  load: ({ organizationId, accountId }) =>
    getMachineCoreClient().getProductPermissionSnapshot({
      path: { productKey: KIVOTASKS_PERMISSIONS.product },
      query: { organizationId, accountId },
    }),
}));

/**
 * Pobiera migawkę uprawnień z pamięci podręcznej (5 min, odświeżana od razu przy wyższym `authz_rev`).
 * `organizationId`, `accountId` i `authzRevision` pochodzą wyłącznie ze zweryfikowanego tokenu/sesji.
 */
export function getPermissionSnapshot(caller: Caller): Promise<PermissionSnapshot> {
  return permissionCache.get({
    organizationId: caller.organizationId,
    accountId: caller.accountId,
    authzRevision: caller.context.authzRevision,
  });
}

/**
 * Pobiera zawsze świeżą migawkę uprawnień z MonoriseCore (z pominięciem 5-minutowej pamięci podręcznej).
 * Używane przy akcjach ze Slacka, gdzie cofnięty dostęp albo rola muszą zadziałać natychmiast (ADR-0114).
 */
export function getFreshPermissionSnapshot(actor: {
  readonly organizationId: string;
  readonly accountId: string;
}): Promise<PermissionSnapshot> {
  return getMachineCoreClient().getProductPermissionSnapshot({
    path: { productKey: KIVOTASKS_PERMISSIONS.product },
    query: { organizationId: actor.organizationId, accountId: actor.accountId },
  });
}

/** Czyści pamięć podręczną migawek uprawnień (np. w testach lub po zdarzeniu zmiany uprawnień). */
export function invalidatePermissionCache(filter?: PermissionCacheFilter): void {
  permissionCache.invalidate(filter);
}

export function assertProductAccess(snapshot: PermissionSnapshot): void {
  if (!snapshot.products.includes(KIVOTASKS_PERMISSIONS.product)) {
    throw new ApiFailure(403, "PRODUCT_ACCESS_REQUIRED", PRODUCT_ACCESS_REQUIRED_MESSAGE);
  }
}

/** Wymaga dostępu do produktu `kivotasks` (bez osobnego uprawnienia roli). */
export async function requireProductAccess(caller: Caller): Promise<PermissionSnapshot> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  return snapshot;
}

/** Prefiks identyfikatorów projektów w zakresie `RESOURCE` MonoriseCore (`project:<uuid>`, ADR-0109). */
export const PROJECT_RESOURCE_PREFIX = "project:";

const RESOURCE_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Formatuje identyfikator projektu jako `resourceId` w MonoriseCore (`project:<uuid>`). */
export function formatProjectResourceId(projectId: string): string {
  return `${PROJECT_RESOURCE_PREFIX}${projectId.toLowerCase()}`;
}

/** Zwraca `true`, gdy zakres daje uprawnienie w firmie albo co najmniej jednej jednostce (ignoruje `RESOURCE`). */
export function hasTeamOrOrgScope(scope: AccessScope): boolean {
  return scope.type === "ORGANIZATION" || (scope.type === "LIMITED" && scope.unitIds.length > 0);
}

/** Wyłuskuje poprawne UUID projektów z `scope.resourceIds` o prefiksie `project:` (inne prefiksy pomija). */
export function projectIdsFromScope(scope: AccessScope): string[] {
  if (scope.type !== "LIMITED" || scope.resourceIds.length === 0) return [];
  const ids = new Set<string>();
  for (const resourceId of scope.resourceIds) {
    if (!resourceId.startsWith(PROJECT_RESOURCE_PREFIX)) continue;
    const projectId = resourceId.slice(PROJECT_RESOURCE_PREFIX.length).toLowerCase();
    if (RESOURCE_UUID_REGEX.test(projectId)) {
      ids.add(projectId);
    }
  }
  return [...ids];
}

/**
 * Zwraca unikalne identyfikatory projektów udostępnionych osobie w zakresie `RESOURCE`
 * (z `issues.read` oraz `issues.comment`, prefiks `project:`; inne prefiksy i pozostałe uprawnienia ignoruje).
 */
export function guestProjectIdsFromSnapshot(snapshot: PermissionSnapshot): string[] {
  const readIds = projectIdsFromScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.read"]));
  const commentIds = projectIdsFromScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.comment"]));
  return [...new Set([...readIds, ...commentIds])];
}

/**
 * Wylicza możliwości widoczne w interfejsie KivoTasks na podstawie migawki uprawnień z Core.
 * Zakresy `RESOURCE` dla `issues.write`, `teams.manage` i `projects.manage` są wszędzie ignorowane.
 */
export function capabilitiesFromSnapshot(snapshot: PermissionSnapshot): Capabilities {
  const readScope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.read"]);
  const writeScope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.write"]);
  const commentScope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.comment"]);
  const manageTeamsScope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["teams.manage"]);
  const manageProjectsScope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["projects.manage"]);
  const canWriteIssues = hasTeamOrOrgScope(writeScope);
  const hasGuestProjects = guestProjectIdsFromSnapshot(snapshot).length > 0;
  const canCommentViaCommentPermission =
    hasTeamOrOrgScope(commentScope) || projectIdsFromScope(commentScope).length > 0;
  return {
    hasProductAccess: snapshot.products.includes(KIVOTASKS_PERMISSIONS.product),
    readIssues: hasTeamOrOrgScope(readScope) || canWriteIssues || hasGuestProjects,
    writeIssues: canWriteIssues,
    commentIssues: canWriteIssues || canCommentViaCommentPermission,
    manageTeams: hasTeamOrOrgScope(manageTeamsScope),
    createTeams: manageTeamsScope.type === "ORGANIZATION",
    manageProjects: hasTeamOrOrgScope(manageProjectsScope),
    manageInitiatives: canManageInitiatives(snapshot),
    manageIntegrations: canManageIntegrations(snapshot),
  };
}

/** Zwraca możliwości zalogowanej osoby dla trasy `GET /api/v1/me`. */
export async function getUserCapabilities(caller: Caller): Promise<Capabilities> {
  const snapshot = await getPermissionSnapshot(caller);
  return capabilitiesFromSnapshot(snapshot);
}

/**
 * Jedyny punkt sprawdzania uprawnień po stronie serwera KivoTasks (ADR-0036).
 * Sprawdza obecność produktu `kivotasks` w migawce (`403 PRODUCT_ACCESS_REQUIRED`)
 * oraz wskazane uprawnienie (`403 PERMISSION_DENIED`).
 */
export async function assertPermission(
  caller: Caller,
  permission: KivotasksPermissionKey,
): Promise<PermissionSnapshot> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  if (!can(snapshot, permission)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  return snapshot;
}

/**
 * Zwraca efektywny zakres uprawnienia (`ORGANIZATION` albo `LIMITED`: `unitIds` / `resourceIds`).
 * Brak produktu daje `403 PRODUCT_ACCESS_REQUIRED`, a zakres `NONE` daje `403 PERMISSION_DENIED`.
 */
export async function assertPermissionScope(
  caller: Caller,
  permission: KivotasksPermissionKey,
): Promise<Exclude<AccessScope, { type: "NONE" }>> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const scope = scopeOf(snapshot, permission);
  if (scope.type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  return scope;
}

/**
 * Zwraca `true`, gdy efektywny zakres uprawnienia (z rozwiniętymi poddrzewami jednostek z Core)
 * obejmuje wskazany zespół (`unitId`).
 */
export function scopeCoversTeam(scope: AccessScope, teamId: string): boolean {
  if (scope.type === "ORGANIZATION") return true;
  if (scope.type === "LIMITED") return scope.unitIds.includes(teamId);
  return false;
}

/** Zwraca `true`, jeśli konto ma co najmniej jedno aktywne uprawnienie KivoTasks (albo jest Ownerem). */
export function hasAnyKivotasksPermission(snapshot: PermissionSnapshot): boolean {
  return (
    hasTeamOrOrgScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.read"])) ||
    hasTeamOrOrgScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.write"])) ||
    hasTeamOrOrgScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.comment"])) ||
    hasTeamOrOrgScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["teams.manage"])) ||
    hasTeamOrOrgScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["projects.manage"])) ||
    guestProjectIdsFromSnapshot(snapshot).length > 0
  );
}

/**
 * Wymaga dostępu do produktu (`403 PRODUCT_ACCESS_REQUIRED`) i co najmniej jednego uprawnienia KivoTasks
 * (`403 PERMISSION_DENIED`), zanim trasa odwoła się do konkretnego zespołu lub zadania (ADR-0046).
 */
export async function requireAuthorizedSnapshot(caller: Caller): Promise<PermissionSnapshot> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  if (!hasAnyKivotasksPermission(snapshot)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  return snapshot;
}

export type TeamFilterScope = "ALL" | string[];

/** Zakres odczytu zadań i projektów: zespoły (`TEAM`) oraz udostępnione projekty (`GUEST`, ADR-0109). */
export interface IssueReadScope {
  readonly teams: TeamFilterScope;
  readonly guestProjectIds: readonly string[];
}

/** Zamienia efektywny zakres uprawnienia na filtr `teamId` (`"ALL"` albo lista UUID zespołów). */
export function teamFilterFromScope(scope: AccessScope): TeamFilterScope {
  if (scope.type === "ORGANIZATION") return "ALL";
  if (scope.type === "LIMITED") return [...scope.unitIds];
  return [];
}

/** Suma dwóch filtrów zespołów (np. `issues.read` i `issues.write`, bo zapis też daje wgląd w zadanie). */
export function mergeTeamFilters(a: TeamFilterScope, b: TeamFilterScope): TeamFilterScope {
  if (a === "ALL" || b === "ALL") return "ALL";
  return [...new Set([...a, ...b])];
}

/**
 * Zwraca filtr zespołów, których zadania osoba może widzieć (`issues.read` lub `issues.write`).
 * Jedno źródło prawdy dla widoczności zadań i zespołów z tytułu pracy na zadaniach.
 */
export function readableIssueTeamsFilter(snapshot: PermissionSnapshot): TeamFilterScope {
  return mergeTeamFilters(
    teamFilterFromScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.read"])),
    teamFilterFromScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.write"])),
  );
}

/**
 * Zwraca pełny zakres odczytu zadań i projektów: zespoły (`TEAM`) oraz udostępnione projekty (`GUEST`).
 */
export function readableIssueScope(snapshot: PermissionSnapshot): IssueReadScope {
  return {
    teams: readableIssueTeamsFilter(snapshot),
    guestProjectIds: guestProjectIdsFromSnapshot(snapshot),
  };
}

/** Zwraca `true`, gdy osoba ma `issues.read` lub `issues.write` na tym zespole. */
export function canReadTeamIssues(snapshot: PermissionSnapshot, teamId: string): boolean {
  const filter = readableIssueTeamsFilter(snapshot);
  return filter === "ALL" || filter.includes(teamId);
}

/** Zwraca `true`, gdy osoba ma prawo widzieć zespół (`issues.read`, `issues.write` albo `teams.manage` na tym zespole). */
export function canReadTeam(snapshot: PermissionSnapshot, teamId: string): boolean {
  return canReadTeamIssues(snapshot, teamId) || canManageTeam(snapshot, teamId);
}

/** Zwraca `true`, gdy osoba ma `issues.write` na tym zespole. */
export function canWriteTeamIssues(snapshot: PermissionSnapshot, teamId: string): boolean {
  return scopeCoversTeam(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.write"]), teamId);
}

/** Zwraca `true`, gdy osoba ma `issues.write` w co najmniej jednym zespole (albo w całej firmie; ignoruje `RESOURCE`). */
export function hasAnyIssueWrite(snapshot: PermissionSnapshot): boolean {
  return hasTeamOrOrgScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.write"]));
}

/** Zwraca `true`, gdy osoba ma `projects.manage` w co najmniej jednym zespole (albo w całej firmie; ignoruje `RESOURCE`). */
export function hasAnyProjectManage(snapshot: PermissionSnapshot): boolean {
  return hasTeamOrOrgScope(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["projects.manage"]));
}

/**
 * Jedna reguła dla komentowania i reakcji (ADR-0108, ADR-0109):
 * dozwolone dla `REQUESTER`, albo gdy `issues.write`/`issues.comment` obejmuje zespół zadania,
 * albo gdy `issues.comment` obejmuje `project:<issue.projectId>`.
 */
export function canCommentOnIssue(
  snapshot: PermissionSnapshot,
  issue: { readonly teamId: string; readonly projectId: string | null },
  viewerAccess: IssueViewerAccess,
): boolean {
  if (viewerAccess === "REQUESTER") {
    return true;
  }
  if (canWriteTeamIssues(snapshot, issue.teamId)) {
    return true;
  }
  const commentScope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["issues.comment"]);
  if (scopeCoversTeam(commentScope, issue.teamId)) {
    return true;
  }
  if (issue.projectId !== null) {
    const commentProjectIds = projectIdsFromScope(commentScope);
    if (commentProjectIds.includes(issue.projectId.toLowerCase())) {
      return true;
    }
  }
  return false;
}

/** Zwraca `true`, gdy osoba ma `teams.manage` na tym zespole. */
export function canManageTeam(snapshot: PermissionSnapshot, teamId: string): boolean {
  return scopeCoversTeam(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["teams.manage"]), teamId);
}

/**
 * Zwraca `true`, gdy osoba może zmieniać regułę przyjęć i odejść danego rodzaju (K-07, ADR-0123):
 * `TEAM_JOIN` wymaga `teams.manage` obejmującego zespół; `COMPANY_JOIN` i `COMPANY_LEAVE` dotyczą całej firmy
 * i wymagają `teams.manage` w zakresie `ORGANIZATION`.
 */
export function canManagePersonListRule(snapshot: PermissionSnapshot, teamId: string, kind: PersonListKind): boolean {
  const scope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["teams.manage"]);
  if (kind === "TEAM_JOIN") {
    return scopeCoversTeam(scope, teamId);
  }
  return scope.type === "ORGANIZATION";
}

/**
 * Zwraca `true`, gdy osoba może zapisywać własny czas przy zadaniach zespołu (K-09, ADR-0115): `time.log` i `issues.write`
 * w zespole (czas zapisuje się tylko przy zadaniach, które osoba może edytować).
 */
export function canLogTeamTime(snapshot: PermissionSnapshot, teamId: string): boolean {
  return (
    canWriteTeamIssues(snapshot, teamId) &&
    scopeCoversTeam(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["time.log"]), teamId)
  );
}

/** Zwraca `true`, gdy osoba widzi wpisy czasu innych osób w zespole (`time.read`, K-09, ADR-0115). */
export function canReadTeamTime(snapshot: PermissionSnapshot, teamId: string): boolean {
  return scopeCoversTeam(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["time.read"]), teamId);
}

/** Zwraca `true`, gdy osoba ma `projects.manage` na tym zespole. */
export function canManageProjectsForTeam(snapshot: PermissionSnapshot, teamId: string): boolean {
  return scopeCoversTeam(scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["projects.manage"]), teamId);
}

/** Zwraca `true`, gdy osoba ma `projects.manage` obejmujące wszystkie wskazane zespoły. */
export function canManageProjectsForAllTeams(snapshot: PermissionSnapshot, teamIds: readonly string[]): boolean {
  return teamIds.length > 0 && teamIds.every((teamId) => canManageProjectsForTeam(snapshot, teamId));
}

/** Zwraca `true`, gdy osoba ma `projects.manage` w zakresie całej firmy (`ORGANIZATION`, obejmuje Ownera). */
export function canManageInitiatives(snapshot: PermissionSnapshot): boolean {
  return scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["projects.manage"]).type === "ORGANIZATION";
}

/** Zwraca `true`, gdy osoba ma `integrations.manage` w zakresie całej firmy (ADR-0112; inne zakresy nie wystarczają). */
export function canManageIntegrations(snapshot: PermissionSnapshot): boolean {
  return scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["integrations.manage"]).type === "ORGANIZATION";
}

/** Wymaga `kivotasks.integrations.manage` w zakresie całej firmy (połączenia z GitHubem, ADR-0112). */
export async function assertIntegrationsManagePermission(caller: Caller): Promise<PermissionSnapshot> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  if (!canManageIntegrations(snapshot)) {
    throw new ApiFailure(
      403,
      "PERMISSION_DENIED",
      "Integracje firmy wymagają uprawnienia zarządzania integracjami w całej firmie",
    );
  }
  return snapshot;
}

/** Zwraca `true`, gdy osoba widzi projekt z poziomu zespołu (`issues.read` lub `issues.write` na co najmniej jednym zespole projektu). */
export function canSeeProject(snapshot: PermissionSnapshot, projectTeamIds: readonly string[]): boolean {
  return projectTeamIds.some((teamId) => canReadTeamIssues(snapshot, teamId));
}

/**
 * Rozstrzyga poziom dostępu osoby do projektu (`TEAM` > `GUEST` > `null`, ADR-0109).
 */
export function resolveProjectViewerAccess(
  snapshot: PermissionSnapshot,
  project: { readonly id: string; readonly teamIds: readonly string[] },
): ProjectViewerAccess | null {
  if (canSeeProject(snapshot, project.teamIds)) {
    return "TEAM";
  }
  if (guestProjectIdsFromSnapshot(snapshot).includes(project.id.toLowerCase())) {
    return "GUEST";
  }
  return null;
}

/**
 * Zwraca zakres odczytu zadań i projektów (`teams` + `guestProjectIds`) oraz migawkę uprawnień.
 * Rzuca `403 PERMISSION_DENIED`, gdy osoba nie ma dostępu do żadnego zespołu ani udostępnionego projektu.
 */
export async function resolveReadableIssueScope(
  caller: Caller,
): Promise<{ snapshot: PermissionSnapshot; readScope: IssueReadScope }> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const readScope = readableIssueScope(snapshot);
  if (readScope.teams !== "ALL" && readScope.teams.length === 0 && readScope.guestProjectIds.length === 0) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  return { snapshot, readScope };
}

/**
 * Zwraca zbiór zespołów, których zadania osoba może odczytywać (`issues.read` lub `issues.write`).
 * Zwraca `403 PERMISSION_DENIED`, gdy oba uprawnienia nie obejmują żadnego zespołu (także dla samego `RESOURCE`).
 */
export async function resolveReadableIssuesFilter(caller: Caller): Promise<TeamFilterScope> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const filter = readableIssueTeamsFilter(snapshot);
  if (filter !== "ALL" && filter.length === 0) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  return filter;
}

/**
 * Zwraca zbiór zespołów widocznych na liście `GET /api/v1/teams` (`issues.read`, `issues.write` lub `teams.manage`).
 * Brak jakiegokolwiek zespołu (w tym osoba mająca wyłącznie `RESOURCE`) daje `403 PERMISSION_DENIED`.
 */
export async function resolveReadableTeamsFilter(caller: Caller): Promise<TeamFilterScope> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const manageScope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["teams.manage"]);
  const filter = mergeTeamFilters(readableIssueTeamsFilter(snapshot), teamFilterFromScope(manageScope));
  if (filter !== "ALL" && filter.length === 0) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  return filter;
}

/** Wymaga `kivotasks.teams.manage` w zakresie całej firmy (`ORGANIZATION`, obejmuje również Ownera). */
export async function assertOrgTeamManagePermission(caller: Caller): Promise<PermissionSnapshot> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const scope = scopeOf(snapshot, KIVOTASKS_PERMISSIONS.keys["teams.manage"]);
  if (scope.type !== "ORGANIZATION") {
    throw new ApiFailure(
      403,
      "PERMISSION_DENIED",
      "Tworzenie zespołu z jednostki firmy wymaga uprawnienia zarządzania zespołami w całej firmie",
    );
  }
  return snapshot;
}
