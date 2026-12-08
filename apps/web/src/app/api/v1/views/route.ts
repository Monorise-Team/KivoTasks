import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createSavedView, listSavedViews } from "@/server/saved-views-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listSavedViews(caller, request.nextUrl.searchParams);
});

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    return createSavedView(caller, await readJson(request));
  },
  { status: 201 },
);
