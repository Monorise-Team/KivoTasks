import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { CycleDetailView } from "../../../../../components/CycleDetailView";

export const dynamic = "force-dynamic";

export default async function CycleBoardPage({ params }: { params: Promise<{ key: string; cycleId: string }> }) {
  const { key, cycleId } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <CycleDetailView teamKey={key} cycleId={cycleId} activeTab="board" />
    </Suspense>
  );
}
