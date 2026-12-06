import { paginated, parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createProjectUpdate, listProjectUpdates } from "@/server/projects-service";

export const dynamic = "force-dynamic";

export const GET = route<{ projectId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
  const page = await listProjectUpdates(caller, projectId, request.nextUrl.searchParams);
  return paginated(page.items, page.nextCursor);
});

export const POST = route<{ projectId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const projectId = parseUuidParam(params.projectId, "projectId", "Niepoprawny identyfikator projektu");
    return createProjectUpdate(caller, projectId, await readJson(request));
  },
  { status: 201 },
);
