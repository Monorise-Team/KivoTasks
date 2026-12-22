import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { parsePersonListKindParam, updateTeamPersonListRule } from "@/server/person-list-rules-service";

export const dynamic = "force-dynamic";

export const PUT = route<{ teamId: string; kind: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  const kind = parsePersonListKindParam(params.kind);
  return updateTeamPersonListRule(caller, teamId, kind, await readJson(request));
});
