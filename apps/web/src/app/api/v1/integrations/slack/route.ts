import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getSlackIntegration } from "@/server/slack-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getSlackIntegration(caller);
});
