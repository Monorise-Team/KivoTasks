import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { startTimer } from "@/server/time-service";

export const dynamic = "force-dynamic";

export const POST = route<{ issueId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const issueId = parseUuidParam(params.issueId, "issueId", "Niepoprawny identyfikator zadania");
  return startTimer(caller, issueId);
});
