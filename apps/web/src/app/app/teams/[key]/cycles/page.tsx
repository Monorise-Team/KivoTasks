import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { TeamCyclesView } from "../../../components/TeamCyclesView";

export const dynamic = "force-dynamic";

export default async function TeamCyclesPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <TeamCyclesView teamKey={key} />
    </Suspense>
  );
}
