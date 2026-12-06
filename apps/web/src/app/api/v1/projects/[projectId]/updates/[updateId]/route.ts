import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteProjectUpdate, updateProjectUpdate } from "@/server/projects-service";

export const dynamic = "force-dynamic";

export const PATCH = route<{ projectId: string; updateId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
  const updateId = parseUuidParam(params.updateId, "updateId", "Niepoprawny identyfikator aktualizacji projektu");
  return updateProjectUpdate(caller, projectId, updateId, await readJson(request));
});

export const DELETE = route<{ projectId: string; updateId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
    const updateId = parseUuidParam(params.updateId, "updateId", "Niepoprawny identyfikator aktualizacji projektu");
    await deleteProjectUpdate(caller, projectId, updateId);
  },
  { status: 204 },
);
