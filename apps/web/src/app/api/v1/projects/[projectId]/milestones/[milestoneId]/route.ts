import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteProjectMilestone, updateProjectMilestone } from "@/server/projects-service";

export const dynamic = "force-dynamic";

export const PATCH = route<{ projectId: string; milestoneId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
  const milestoneId = parseUuidParam(params.milestoneId, "milestoneId", "Niepoprawny identyfikator kamienia milowego");
  return updateProjectMilestone(caller, projectId, milestoneId, await readJson(request));
});

export const DELETE = route<{ projectId: string; milestoneId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
    const milestoneId = parseUuidParam(
      params.milestoneId,
      "milestoneId",
      "Niepoprawny identyfikator kamienia milowego",
    );
    await deleteProjectMilestone(caller, projectId, milestoneId);
  },
  { status: 204 },
);
