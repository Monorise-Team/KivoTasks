import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { TeamInsightsView } from "../../../components/TeamInsightsView";

export const dynamic = "force-dynamic";

export default async function TeamInsightsPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <TeamInsightsView teamKey={key} />
    </Suspense>
  );
}
