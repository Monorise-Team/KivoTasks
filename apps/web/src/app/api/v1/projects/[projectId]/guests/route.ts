import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { addProjectGuest, listProjectGuests } from "@/server/project-guests-service";

export const dynamic = "force-dynamic";

export const GET = route<{ projectId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
  return listProjectGuests(caller, projectId);
});

export const POST = route<{ projectId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
    return addProjectGuest(caller, projectId, await readJson(request));
  },
  { status: 201 },
);
