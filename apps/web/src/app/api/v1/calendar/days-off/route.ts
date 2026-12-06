import { CompanyDaysOffQuery, type CompanyDaysOff } from "@kivotasks/contracts";
import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { requireCompanyCalendarDays } from "@/server/company-calendar";
import { requireAuthorizedSnapshot } from "@/server/permissions";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }): Promise<CompanyDaysOff> => {
  const caller = await requireUser(request);
  await requireAuthorizedSnapshot(caller);
  const query = CompanyDaysOffQuery.parse({
    year: request.nextUrl.searchParams.get("year") ?? undefined,
  });
  const days = await requireCompanyCalendarDays(caller.organizationId, query.year);
  return { year: query.year, days: [...days] };
});
