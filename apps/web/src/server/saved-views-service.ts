import "server-only";
import {
  CreateSavedViewInput,
  IssueSort,
  SavedViewFilters,
  SavedViewListQuery,
  UpdateSavedViewInput,
  type ProjectPerson,
  type ProjectTeamSummary,
  type SavedView,
  type SavedViewScope,
  type SavedViewsList,
} from "@kivotasks/contracts";
import type { PermissionSnapshot } from "@monorise-team/permissions";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { tryResolveOrganizationMemberNames, UNKNOWN_PERSON_NAME } from "./core-directory";
import {
  canManageTeam,
  canReadTeamIssues,
  canWriteTeamIssues,
  PERMISSION_DENIED_MESSAGE,
  readableIssueTeamsFilter,
  requireAuthorizedSnapshot,
} from "./permissions";
import { prismaSavedViewsStore, type PreparedSavedViewUpdate, type RawSavedView } from "./saved-views-store-prisma";

const VIEW_NOT_FOUND_MESSAGE = "Nie znaleziono widoku";
const TEAM_NOT_FOUND_MESSAGE = "Nie znaleziono zespołu";
const BOARD_REQUIRES_TEAM_MESSAGE = "Układ tablicy wymaga zespołu w filtrach albo widoku zespołu";
const FILTER_TEAM_MISMATCH_MESSAGE = "Widok zespołu musi filtrować po wybranym zespole";
const FILTER_TEAM_UNREADABLE_MESSAGE = "Wybrany zespół nie istnieje albo nie masz do niego dostępu";
const ONLY_AUTHOR_CAN_CHANGE_SHARING_MESSAGE = "Tylko autor może zmienić udostępnienie widoku";

function queryParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    record[key] = value;
  }
  return record;
}

function isOwner(ownerAccountId: string, caller: Caller): boolean {
  return ownerAccountId.toLowerCase() === caller.accountId.toLowerCase();
}

/**
 * Widoczność zapisanego widoku:
 * - widok osobisty (`teamId === null`): wyłącznie autor,
 * - widok zespołu (`teamId !== null`): zespół nie jest zarchiwizowany i osoba może odczytywać jego zadania.
 */
export function canSeeSavedView(
  snapshot: PermissionSnapshot,
  caller: Caller,
  view: Pick<RawSavedView, "ownerAccountId" | "teamId" | "team">,
): boolean {
  if (view.teamId === null) {
    return isOwner(view.ownerAccountId, caller);
  }
  return view.team !== null && view.team.archivedAt === null && canReadTeamIssues(snapshot, view.teamId);
}

/**
 * Prawo edycji i usunięcia zapisanego widoku (`viewerCanEdit`):
 * - widok osobisty: autor,
 * - widok zespołu: (autor z `issues.write` w zespole) albo `teams.manage` w zespole.
 */
export function canEditSavedView(
  snapshot: PermissionSnapshot,
  caller: Caller,
  view: Pick<RawSavedView, "ownerAccountId" | "teamId">,
): boolean {
  if (view.teamId === null) {
    return isOwner(view.ownerAccountId, caller);
  }
  return (
    (isOwner(view.ownerAccountId, caller) && canWriteTeamIssues(snapshot, view.teamId)) ||
    canManageTeam(snapshot, view.teamId)
  );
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

/**
 * Bezpiecznie parsuje zapisany obiekt JSON filtrów schematem `SavedViewFilters`.
 * Jeśli starszy wiersz zawiera niepoprawne albo nieznane klucze, odrzuca tylko błędne pola,
 * loguje ostrzeżenie bez danych osobowych i zachowuje `teamId` dla widoku zespołu.
 */
export function sanitizeStoredFilters(viewId: string, rawFilters: unknown, teamId: string | null): SavedViewFilters {
  const parsed = SavedViewFilters.safeParse(rawFilters);
  if (parsed.success) {
    if (teamId !== null && parsed.data.teamId !== teamId.toLowerCase()) {
      return { ...parsed.data, teamId: teamId.toLowerCase() };
    }
    return parsed.data;
  }

  const invalidPaths = parsed.error.issues.map((issue) => issue.path.join(".") || issue.code);
  console.warn(`[saved-views] Pominięto niepoprawne klucze filtrów widoku ${viewId}`, {
    issues: invalidPaths,
  });

  const recovered: Record<string, unknown> = {};
  if (typeof rawFilters === "object" && rawFilters !== null && !Array.isArray(rawFilters)) {
    const record = rawFilters as Record<string, unknown>;
    for (const [key, fieldSchema] of Object.entries(SavedViewFilters.shape)) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      const value = record[key];
      if (value === undefined) continue;
      const fieldResult = fieldSchema.safeParse(value);
      if (fieldResult.success && fieldResult.data !== undefined) {
        recovered[key] = fieldResult.data;
      }
    }
  }

  if (teamId !== null) {
    recovered.teamId = teamId.toLowerCase();
  }

  return recovered as SavedViewFilters;
}

function serializeSavedView(
  row: RawSavedView,
  snapshot: PermissionSnapshot,
  names: ReadonlyMap<string, string>,
  caller: Caller,
): SavedView {
  const parsedSort = IssueSort.safeParse(row.sort);
  const sort: IssueSort = parsedSort.success ? parsedSort.data : "updated";
  const scope: SavedViewScope = row.teamId !== null ? "TEAM" : "PERSONAL";
  const team: ProjectTeamSummary | null =
    row.teamId !== null && row.team !== null ? { id: row.team.id, key: row.team.key, name: row.team.name } : null;

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    scope,
    team,
    owner: toPerson(row.ownerAccountId, names, caller),
    filters: sanitizeStoredFilters(row.id, row.filters, row.teamId),
    layout: row.layout,
    sort,
    sortOrder: row.sortOrder,
    viewerCanEdit: canEditSavedView(snapshot, caller, row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function assertReadableFilterTeam(snapshot: PermissionSnapshot, teamId: string): void {
  if (!canReadTeamIssues(snapshot, teamId)) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "filters.teamId", message: FILTER_TEAM_UNREADABLE_MESSAGE },
    ]);
  }
}

/**
 * Lista zapisanych widoków:
 * - z `teamId`: wyłącznie widoki udostępnione temu zespołowi (niewidoczny lub zarchiwizowany zespół -> `404`),
 * - bez `teamId`: widoki osobiste zalogowanej osoby, następnie widoki wszystkich dostępnych aktywnych zespołów.
 */
export async function listSavedViews(caller: Caller, searchParams: URLSearchParams): Promise<SavedViewsList> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const parsed = SavedViewListQuery.parse(queryParamsToRecord(searchParams));

  if (parsed.teamId !== undefined && !canReadTeamIssues(snapshot, parsed.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
  }

  const rows = await prismaSavedViewsStore.listSavedViews(caller, {
    readableTeamIds: readableIssueTeamsFilter(snapshot),
    teamId: parsed.teamId,
  });
  if (rows === null) {
    throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
  }

  const ownerIds = new Set(rows.map((row) => row.ownerAccountId));
  const names = await tryResolveOrganizationMemberNames(caller.organizationId, ownerIds);

  return {
    views: rows.map((row) => serializeSavedView(row, snapshot, names, caller)),
  };
}

/**
 * Tworzy zapisany widok osobisty (`teamId` brak albo `null`) albo udostępniony zespołowi (`teamId`).
 * Limit 50 widoków osobistych / 50 widoków zespołu jest pilnowany w tej samej transakcji pod blokadą doradczą.
 */
export async function createSavedView(caller: Caller, rawInput: unknown): Promise<SavedView> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const input = CreateSavedViewInput.parse(rawInput);

  const teamId = input.teamId ?? null;
  let storedFilters: SavedViewFilters = input.filters;

  if (teamId !== null) {
    if (!canReadTeamIssues(snapshot, teamId)) {
      throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
    }
    storedFilters = { ...input.filters, teamId };
  } else if (input.filters.teamId !== undefined) {
    assertReadableFilterTeam(snapshot, input.filters.teamId);
  }

  const created = await prismaSavedViewsStore.createSavedView(
    caller,
    {
      teamId,
      name: input.name,
      description: input.description ?? null,
      filters: storedFilters,
      layout: input.layout,
      sort: input.sort,
      sortOrder: input.sortOrder,
    },
    teamId !== null
      ? () => {
          if (!canWriteTeamIssues(snapshot, teamId)) {
            throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
          }
          if (input.filters.teamId !== undefined && input.filters.teamId !== teamId) {
            throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
              { field: "filters.teamId", message: FILTER_TEAM_MISMATCH_MESSAGE },
            ]);
          }
        }
      : undefined,
  );

  const names = await tryResolveOrganizationMemberNames(caller.organizationId, new Set([created.ownerAccountId]));
  return serializeSavedView(created, snapshot, names, caller);
}

/** Szczegóły pojedynczego zapisanego widoku (`404`, gdy widok jest niewidoczny albo zespół jest zarchiwizowany). */
export async function getSavedView(caller: Caller, viewId: string): Promise<SavedView> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const row = await prismaSavedViewsStore.findSavedViewById(caller, viewId);
  if (!row || !canSeeSavedView(snapshot, caller, row)) {
    throw new ApiFailure(404, "NOT_FOUND", VIEW_NOT_FOUND_MESSAGE);
  }

  const names = await tryResolveOrganizationMemberNames(caller.organizationId, new Set([row.ownerAccountId]));
  return serializeSavedView(row, snapshot, names, caller);
}

/**
 * Aktualizuje zapisany widok (nazwa, opis, filtry, układ, sortowanie, kolejność oraz udostępnienie `teamId`).
 * Weryfikuje widoczność (`404`), prawo edycji (`403`), zmianę udostępnienia (tylko autor), spójność końcową
 * (`BOARD` wymaga `filters.teamId`, widok zespołu ma `filters.teamId === teamId`) i limity w jednej transakcji.
 */
export async function updateSavedView(caller: Caller, viewId: string, rawInput: unknown): Promise<SavedView> {
  const snapshot = await requireAuthorizedSnapshot(caller);

  const updated = await prismaSavedViewsStore.updateSavedView(caller, viewId, (existing): PreparedSavedViewUpdate => {
    if (!canSeeSavedView(snapshot, caller, existing)) {
      throw new ApiFailure(404, "NOT_FOUND", VIEW_NOT_FOUND_MESSAGE);
    }
    if (!canEditSavedView(snapshot, caller, existing)) {
      throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
    }

    const input = UpdateSavedViewInput.parse(rawInput);

    const currentTeamId = existing.teamId;
    const nextTeamId = input.teamId !== undefined ? input.teamId : currentTeamId;
    const isChangingTeam = input.teamId !== undefined && input.teamId !== currentTeamId;

    if (isChangingTeam && !isOwner(existing.ownerAccountId, caller)) {
      throw new ApiFailure(403, "PERMISSION_DENIED", ONLY_AUTHOR_CAN_CHANGE_SHARING_MESSAGE);
    }

    const existingFilters = sanitizeStoredFilters(existing.id, existing.filters, existing.teamId);
    const baseFilters: SavedViewFilters = input.filters !== undefined ? input.filters : existingFilters;

    let nextFilters: SavedViewFilters;
    let validateFilterTeamActive = false;
    let authorizeTargetTeam: PreparedSavedViewUpdate["authorizeTargetTeam"];

    if (isChangingTeam && nextTeamId !== null) {
      if (!canReadTeamIssues(snapshot, nextTeamId)) {
        throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
      }
      authorizeTargetTeam = () => {
        if (!canWriteTeamIssues(snapshot, nextTeamId)) {
          throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
        }
        if (input.filters?.teamId !== undefined && input.filters.teamId !== nextTeamId) {
          throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
            { field: "filters.teamId", message: FILTER_TEAM_MISMATCH_MESSAGE },
          ]);
        }
      };
      nextFilters = { ...baseFilters, teamId: nextTeamId };
    } else if (isChangingTeam && nextTeamId === null) {
      // Cofnięcie udostępnienia (zespół -> osobisty): zachowujemy `filters.teamId` jeśli nie podano nowych filtrów
      nextFilters = baseFilters;
      if (nextFilters.teamId !== undefined) {
        assertReadableFilterTeam(snapshot, nextFilters.teamId);
        validateFilterTeamActive = true;
      }
    } else if (nextTeamId !== null) {
      if (input.filters?.teamId !== undefined && input.filters.teamId !== nextTeamId) {
        throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
          { field: "filters.teamId", message: FILTER_TEAM_MISMATCH_MESSAGE },
        ]);
      }
      nextFilters = { ...baseFilters, teamId: nextTeamId };
    } else {
      nextFilters = baseFilters;
      if (input.filters !== undefined && nextFilters.teamId !== undefined) {
        assertReadableFilterTeam(snapshot, nextFilters.teamId);
        validateFilterTeamActive = true;
      }
    }

    const nextLayout = input.layout ?? existing.layout;
    const existingSortParsed = IssueSort.safeParse(existing.sort);
    const nextSort = input.sort ?? (existingSortParsed.success ? existingSortParsed.data : "updated");

    if (nextLayout === "BOARD" && !nextFilters.teamId) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "layout", message: BOARD_REQUIRES_TEAM_MESSAGE },
      ]);
    }

    if (nextTeamId !== null && nextFilters.teamId !== nextTeamId) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: "filters.teamId", message: FILTER_TEAM_MISMATCH_MESSAGE },
      ]);
    }

    return {
      teamId: nextTeamId,
      isChangingTeam,
      name: input.name ?? existing.name,
      description: input.description !== undefined ? input.description : existing.description,
      filters: nextFilters,
      layout: nextLayout,
      sort: nextSort,
      sortOrder: input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder,
      validateFilterTeamActive,
      authorizeTargetTeam,
    };
  });

  const names = await tryResolveOrganizationMemberNames(caller.organizationId, new Set([updated.ownerAccountId]));
  return serializeSavedView(updated, snapshot, names, caller);
}

/** Trwale usuwa zapisany widok (`204`; wymaga `viewerCanEdit`, niewidoczny -> `404`). */
export async function deleteSavedView(caller: Caller, viewId: string): Promise<void> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  await prismaSavedViewsStore.deleteSavedView(caller, viewId, (existing) => {
    if (!canSeeSavedView(snapshot, caller, existing)) {
      throw new ApiFailure(404, "NOT_FOUND", VIEW_NOT_FOUND_MESSAGE);
    }
    if (!canEditSavedView(snapshot, caller, existing)) {
      throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
    }
  });
}
