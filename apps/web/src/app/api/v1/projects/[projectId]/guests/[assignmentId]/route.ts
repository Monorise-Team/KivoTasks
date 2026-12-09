import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { removeProjectGuest } from "@/server/project-guests-service";

export const dynamic = "force-dynamic";

export const DELETE = route<{ projectId: string; assignmentId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
    const assignmentId = parseUuidParam(params.assignmentId, "assignmentId", "Niepoprawny identyfikator przypisania");
    await removeProjectGuest(caller, projectId, assignmentId);
  },
  { status: 204 },
);
