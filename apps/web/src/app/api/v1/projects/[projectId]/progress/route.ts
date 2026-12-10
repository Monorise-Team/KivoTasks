import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getProjectProgress } from "@/server/insights-service";

export const dynamic = "force-dynamic";

export const GET = route<{ projectId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
  return getProjectProgress(caller, projectId);
});
