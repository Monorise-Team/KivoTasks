import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { previewTeamImport } from "@/server/imports-service";

export const dynamic = "force-dynamic";

export const POST = route<{ teamId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  return previewTeamImport(caller, teamId, await readJson(request));
});
