import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createProject, listProjects } from "@/server/projects-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listProjects(caller, request.nextUrl.searchParams);
});

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    return createProject(caller, await readJson(request));
  },
  { status: 201 },
);
