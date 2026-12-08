import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { unarchiveIssue } from "@/server/issue-archive-service";

export const dynamic = "force-dynamic";

export const POST = route<{ issueId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const issueId = parseUuidParam(params.issueId, "issueId", "Niepoprawny identyfikator zadania");
  return unarchiveIssue(caller, issueId);
});
