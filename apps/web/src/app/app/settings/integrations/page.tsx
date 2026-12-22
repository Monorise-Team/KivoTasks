import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { IntegrationsView } from "../../IntegrationsView";

export const dynamic = "force-dynamic";

export default function SettingsIntegrationsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <IntegrationsView />
    </Suspense>
  );
}
