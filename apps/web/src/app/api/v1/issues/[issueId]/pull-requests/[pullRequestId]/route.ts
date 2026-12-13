import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { unlinkIssuePullRequest } from "@/server/github-service";

export const dynamic = "force-dynamic";

export const DELETE = route<{ issueId: string; pullRequestId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const issueId = parseUuidParam(params.issueId, "issueId", "Niepoprawny identyfikator zadania");
    const pullRequestId = parseUuidParam(
      params.pullRequestId,
      "pullRequestId",
      "Niepoprawny identyfikator pull requesta",
    );
    await unlinkIssuePullRequest(caller, issueId, pullRequestId);
  },
  { status: 204 },
);
