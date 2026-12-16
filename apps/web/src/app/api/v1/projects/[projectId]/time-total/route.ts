import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getProjectTimeTotal } from "@/server/time-service";

export const dynamic = "force-dynamic";

export const GET = route<{ projectId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
  return getProjectTimeTotal(caller, projectId);
});
