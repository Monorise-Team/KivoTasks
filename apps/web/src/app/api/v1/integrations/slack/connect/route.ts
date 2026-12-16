import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { startSlackConnect } from "@/server/slack-connect";

export const dynamic = "force-dynamic";

export const POST = route(async ({ request, cookies }) => {
  const caller = await requireUser(request);
  return startSlackConnect(caller, cookies);
});
