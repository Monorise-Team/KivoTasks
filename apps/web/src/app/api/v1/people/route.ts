import { PeopleSearchQuery, type PeopleSearchResult } from "@kivotasks/contracts";
import { ApiFailure, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { searchActiveOrganizationPeople } from "@/server/core-directory";
import { hasAnyProjectManage, PERMISSION_DENIED_MESSAGE, requireAuthorizedSnapshot } from "@/server/permissions";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }): Promise<PeopleSearchResult> => {
  const caller = await requireUser(request);
  const snapshot = await requireAuthorizedSnapshot(caller);
  if (!hasAnyProjectManage(snapshot)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }

  const rawQuery: Record<string, string> = {};
  for (const [key, value] of request.nextUrl.searchParams.entries()) {
    rawQuery[key] = value;
  }
  const parsed = PeopleSearchQuery.parse(rawQuery);
  const people = await searchActiveOrganizationPeople(caller.organizationId, {
    q: parsed.q,
    limit: parsed.limit,
    excludeAccountId: caller.accountId,
  });
  return { people };
});
