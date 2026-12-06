import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getTeamTriageSettings, updateTeamTriageSettings } from "@/server/triage-service";

export const dynamic = "force-dynamic";

export const GET = route<{ teamId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  return getTeamTriageSettings(caller, teamId);
});

export const PUT = route<{ teamId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  return updateTeamTriageSettings(caller, teamId, await readJson(request));
});
