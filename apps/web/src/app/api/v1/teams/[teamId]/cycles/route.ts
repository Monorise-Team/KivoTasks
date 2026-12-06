import { paginated, parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { listTeamCycles } from "@/server/cycles-service";

export const dynamic = "force-dynamic";

export const GET = route<{ teamId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const teamId = parseUuidParam(params.teamId, "teamId", "Niepoprawny identyfikator zespołu");
  const page = await listTeamCycles(caller, teamId, request.nextUrl.searchParams);
  return paginated(page.items, page.nextCursor);
});
