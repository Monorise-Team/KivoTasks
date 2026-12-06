import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getProject, updateProject } from "@/server/projects-service";

export const dynamic = "force-dynamic";

export const GET = route<{ projectId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
  return getProject(caller, projectId);
});

export const PATCH = route<{ projectId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
  return updateProject(caller, projectId, await readJson(request));
});
