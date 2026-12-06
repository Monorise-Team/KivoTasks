import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getCycle, updateCycle } from "@/server/cycles-service";

export const dynamic = "force-dynamic";

export const GET = route<{ cycleId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const cycleId = parseUuidParam(params.cycleId, "cycleId", "Niepoprawny identyfikator cyklu");
  return getCycle(caller, cycleId);
});

export const PATCH = route<{ cycleId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const cycleId = parseUuidParam(params.cycleId, "cycleId", "Niepoprawny identyfikator cyklu");
  return updateCycle(caller, cycleId, await readJson(request));
});
