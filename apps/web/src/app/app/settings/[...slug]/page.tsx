import { redirect } from "next/navigation";
import { APP_PATHS } from "../../app-views";

export const dynamic = "force-dynamic";

export default function UnknownSettingsPage() {
  redirect(APP_PATHS.settingsAppearance);
}
