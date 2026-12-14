import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { startGithubConnect } from "@/server/github-connect";

export const dynamic = "force-dynamic";

export const POST = route(async ({ request, cookies }) => {
  const caller = await requireUser(request);
  return startGithubConnect(caller, cookies);
});
