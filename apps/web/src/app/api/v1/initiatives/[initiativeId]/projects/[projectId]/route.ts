import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { removeInitiativeProject } from "@/server/initiatives-service";

export const dynamic = "force-dynamic";

export const DELETE = route<{ initiativeId: string; projectId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const initiativeId = parseUuidParam(params.initiativeId, "initiativeId", "Niepoprawny identyfikator inicjatywy");
    const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
    await removeInitiativeProject(caller, initiativeId, projectId);
  },
  { status: 204 },
);
