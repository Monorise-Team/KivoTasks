import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { listMyEmailNotificationPreferences } from "@/server/notification-preferences-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listMyEmailNotificationPreferences(caller);
});
