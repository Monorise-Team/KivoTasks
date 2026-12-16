import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createTimeEntry, getIssueTime } from "@/server/time-service";

export const dynamic = "force-dynamic";

export const GET = route<{ issueId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const issueId = parseUuidParam(params.issueId, "issueId", "Niepoprawny identyfikator zadania");
  return getIssueTime(caller, issueId);
});

export const POST = route<{ issueId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const issueId = parseUuidParam(params.issueId, "issueId", "Niepoprawny identyfikator zadania");
    return createTimeEntry(caller, issueId, await readJson(request));
  },
  { status: 201 },
);
