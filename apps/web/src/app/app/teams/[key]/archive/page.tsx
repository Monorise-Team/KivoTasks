import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { TeamArchiveView } from "../../../components/TeamArchiveView";

export const dynamic = "force-dynamic";

export default async function TeamArchivePage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <TeamArchiveView teamKey={key} />
    </Suspense>
  );
}
