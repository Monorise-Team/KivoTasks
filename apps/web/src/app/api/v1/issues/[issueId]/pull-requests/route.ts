import { NextResponse } from "next/server";
import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { linkIssuePullRequest } from "@/server/github-service";

export const dynamic = "force-dynamic";

export const POST = route<{ issueId: string }>(
  async ({ request, params, requestId }) => {
    const caller = await requireUser(request);
    const issueId = parseUuidParam(params.issueId, "issueId", "Niepoprawny identyfikator zadania");
    const result = await linkIssuePullRequest(caller, issueId, await readJson(request));
    if (result.created) {
      return result.pullRequest;
    }
    return NextResponse.json(
      { data: result.pullRequest, meta: { requestId }, error: null },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  },
  { status: 201 },
);
