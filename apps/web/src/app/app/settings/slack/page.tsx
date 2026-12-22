import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { SlackLinksView } from "../../SlackLinksView";

export const dynamic = "force-dynamic";

export default function SettingsSlackPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <SlackLinksView />
    </Suspense>
  );
}
