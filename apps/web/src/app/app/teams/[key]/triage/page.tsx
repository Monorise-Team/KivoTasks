import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { TeamTriageView } from "../../../components/TeamTriageView";

export const dynamic = "force-dynamic";

export default async function TeamTriagePage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <TeamTriageView teamKey={key} />
    </Suspense>
  );
}
