import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { addInitiativeProject } from "@/server/initiatives-service";

export const dynamic = "force-dynamic";

export const POST = route<{ initiativeId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const initiativeId = parseUuidParam(params.initiativeId, "initiativeId", "Niepoprawny identyfikator inicjatywy");
  return addInitiativeProject(caller, initiativeId, await readJson(request));
});
