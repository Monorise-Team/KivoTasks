import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { removeProjectMember } from "@/server/projects-service";

export const dynamic = "force-dynamic";

export const DELETE = route<{ projectId: string; accountId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
    const accountId = parseUuidParam(params.accountId, "accountId", "Niepoprawny identyfikator konta");
    await removeProjectMember(caller, projectId, accountId);
  },
  { status: 204 },
);
