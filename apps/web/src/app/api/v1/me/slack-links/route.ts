import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { confirmMySlackLink, listMySlackLinks } from "@/server/slack-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listMySlackLinks(caller);
});

export const POST = route(async ({ request }) => {
  const caller = await requireUser(request);
  return confirmMySlackLink(caller, await readJson(request));
});
