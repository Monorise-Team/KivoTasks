import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getInitiative, updateInitiative } from "@/server/initiatives-service";

export const dynamic = "force-dynamic";

export const GET = route<{ initiativeId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const initiativeId = parseUuidParam(params.initiativeId, "initiativeId", "Niepoprawny identyfikator inicjatywy");
  return getInitiative(caller, initiativeId);
});

export const PATCH = route<{ initiativeId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const initiativeId = parseUuidParam(params.initiativeId, "initiativeId", "Niepoprawny identyfikator inicjatywy");
  return updateInitiative(caller, initiativeId, await readJson(request));
});
