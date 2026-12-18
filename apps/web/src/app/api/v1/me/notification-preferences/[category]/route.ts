import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { updateMyEmailNotificationPreference } from "@/server/notification-preferences-service";

export const dynamic = "force-dynamic";

export const PUT = route<{ category: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  return updateMyEmailNotificationPreference(caller, params.category, await readJson(request));
});
