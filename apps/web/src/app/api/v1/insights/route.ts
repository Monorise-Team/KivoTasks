import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getIssueInsights } from "@/server/insights-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getIssueInsights(caller, request.nextUrl.searchParams);
});
