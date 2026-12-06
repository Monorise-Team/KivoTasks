import "server-only";
import {
  CycleListQuery,
  UpdateCycleInput,
  UpdateTeamCycleSettingsInput,
  type Cycle,
  type PaginatedResult,
  type TeamCycleSettings,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { decodeCompletedCycleCursor } from "./cycle-helpers";
import { prismaCyclesStore } from "./cycles-store-prisma";
import { getIssuesStore } from "./issues-store";
import { resolveOrganizationToday } from "./organization-time-zone";
import {
  canReadTeamIssues,
  canWriteTeamIssues,
  PERMISSION_DENIED_MESSAGE,
  requireAuthorizedSnapshot,
} from "./permissions";
import { requireTeamAccess } from "./teams-service";

function queryParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    record[key] = value;
  }
  return record;
}

/** Odczyt ustawień cykli zespołu (wymaga podglądu zespołu jak statusy i etykiety). */
export async function getTeamCycleSettings(caller: Caller, teamId: string): Promise<TeamCycleSettings> {
  await requireTeamAccess(caller, teamId, "read");
  const settings = await prismaCyclesStore.getTeamCycleSettings(caller, teamId);
  if (!settings) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return settings;
}

/**
 * Zmiana ustawień cykli zespołu (`teams.manage`): włączenie, zmiana parametrów lub wyłączenie.
 * Wyznacza „dziś” w trybie ścisłym ze strefy czasowej firmy w Core (awaria Core -> `503`).
 */
export async function updateTeamCycleSettings(
  caller: Caller,
  teamId: string,
  rawInput: unknown,
  options?: { readonly now?: Date },
): Promise<TeamCycleSettings> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = UpdateTeamCycleSettingsInput.parse(rawInput);
  const { today, now } = await resolveOrganizationToday(caller.organizationId, {
    mode: "strict",
    now: options?.now,
  });

  const updated = await prismaCyclesStore.updateTeamCycleSettings(caller, teamId, input, { today, now });
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return updated;
}

/**
 * Lista cykli zespołu (`status=active|completed`, domyślnie `active`).
 * Wymaga odczytu zadań w zespole (`issues.read` lub `issues.write`).
 */
export async function listTeamCycles(
  caller: Caller,
  teamId: string,
  searchParams: URLSearchParams,
  options?: { readonly now?: Date },
): Promise<PaginatedResult<Cycle>> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  if (!canReadTeamIssues(snapshot, teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  const team = await getIssuesStore().findTeamById(caller, teamId);
  if (!team) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }

  const parsed = CycleListQuery.parse(queryParamsToRecord(searchParams));
  const cursor = parsed.status === "completed" && parsed.cursor ? decodeCompletedCycleCursor(parsed.cursor) : undefined;
  const { today } = await resolveOrganizationToday(caller.organizationId, {
    mode: "lenient",
    now: options?.now,
  });

  return prismaCyclesStore.listTeamCycles(caller, {
    teamId,
    status: parsed.status,
    today,
    limit: parsed.limit,
    cursor,
  });
}

/** Szczegóły pojedynczego cyklu (wymaga `issues.read` lub `issues.write` w jego zespole; inaczej `404`). */
export async function getCycle(caller: Caller, cycleId: string, options?: { readonly now?: Date }): Promise<Cycle> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const location = await prismaCyclesStore.findCycleLocationById(caller, cycleId);
  if (!location || !canReadTeamIssues(snapshot, location.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono cyklu");
  }

  const { today } = await resolveOrganizationToday(caller.organizationId, {
    mode: "lenient",
    now: options?.now,
  });
  const cycle = await prismaCyclesStore.findCycleById(caller, cycleId, today);
  if (!cycle) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono cyklu");
  }
  return cycle;
}

/**
 * Zmiana nazwy cyklu (dozwolona także dla zamkniętych cykli).
 * Wymaga `issues.write` w zespole cyklu (404 przed 403 dla niewidocznego zespołu).
 */
export async function updateCycle(
  caller: Caller,
  cycleId: string,
  rawInput: unknown,
  options?: { readonly now?: Date },
): Promise<Cycle> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  const location = await prismaCyclesStore.findCycleLocationById(caller, cycleId);
  if (!location || !canReadTeamIssues(snapshot, location.teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono cyklu");
  }
  if (!canWriteTeamIssues(snapshot, location.teamId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const input = UpdateCycleInput.parse(rawInput);
  const { today, now } = await resolveOrganizationToday(caller.organizationId, {
    mode: "lenient",
    now: options?.now,
  });
  const updated = await prismaCyclesStore.updateCycleName(caller, cycleId, input.name, { today, now });
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono cyklu");
  }
  return updated;
}
