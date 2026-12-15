import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getTeamSlack, removeTeamSlackChannel, updateTeamSlackChannel } from "@/server/slack-service";

export const dynamic = "force-dynamic";

export const GET = route<{ teamId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  return getTeamSlack(caller, teamId);
});

export const PUT = route<{ teamId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  return updateTeamSlackChannel(caller, teamId, await readJson(request));
});

export const DELETE = route<{ teamId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
    await removeTeamSlackChannel(caller, teamId);
  },
  { status: 204 },
);
