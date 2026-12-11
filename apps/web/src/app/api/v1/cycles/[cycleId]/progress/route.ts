import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getCycleProgress } from "@/server/insights-service";

export const dynamic = "force-dynamic";

export const GET = route<{ cycleId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const cycleId = parseUuidParam(params.cycleId, "cycleId", "Niepoprawny identyfikator cyklu");
  return getCycleProgress(caller, cycleId);
});
