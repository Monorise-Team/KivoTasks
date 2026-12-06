import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { acceptTriageIssue } from "@/server/triage-service";

export const dynamic = "force-dynamic";

export const POST = route<{ issueId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const issueId = parseUuidParam(params.issueId, "issueId", "Niepoprawny identyfikator zadania");
  return acceptTriageIssue(caller, issueId, await readJson(request));
});
