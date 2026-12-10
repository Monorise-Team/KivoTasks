import "server-only";
import { UpdateTeamSlaSettingsInput, type TeamSlaSettings } from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getTeamSlaSettings as readTeamSlaSettings, replaceTeamSlaRules } from "./sla-store-prisma";
import { requireTeamAccess } from "./teams-service";

/** Reguły SLA zespołu (etap 4e): odczyt dla osób widzących zespół. */
export async function getTeamSlaSettings(caller: Caller, teamId: string): Promise<TeamSlaSettings> {
  await requireTeamAccess(caller, teamId, "read");
  const settings = await readTeamSlaSettings(caller, teamId);
  if (!settings) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return settings;
}

/**
 * Nowe reguły SLA zespołu (`kivotasks.teams.manage` na zespole). Działają przy nowych startach SLA i zmianach
 * priorytetu; istniejące terminy zadań zostają.
 */
export async function updateTeamSlaSettings(
  caller: Caller,
  teamId: string,
  rawInput: unknown,
): Promise<TeamSlaSettings> {
  await requireTeamAccess(caller, teamId, "manage");
  const input = UpdateTeamSlaSettingsInput.parse(rawInput);
  const updated = await replaceTeamSlaRules(caller, teamId, input.rules);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono zespołu");
  }
  return updated;
}
