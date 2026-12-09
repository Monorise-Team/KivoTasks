import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createInitiative, listInitiatives } from "@/server/initiatives-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listInitiatives(caller, request.nextUrl.searchParams);
});

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    return createInitiative(caller, await readJson(request));
  },
  { status: 201 },
);
