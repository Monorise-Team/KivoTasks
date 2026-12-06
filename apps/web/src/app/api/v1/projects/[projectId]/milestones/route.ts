import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createProjectMilestone } from "@/server/projects-service";

export const dynamic = "force-dynamic";

export const POST = route<{ projectId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
    return createProjectMilestone(caller, projectId, await readJson(request));
  },
  { status: 201 },
);
