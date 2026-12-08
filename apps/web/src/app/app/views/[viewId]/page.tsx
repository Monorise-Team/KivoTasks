import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { SavedViewDetailView } from "../../components/SavedViewDetailView";

export const dynamic = "force-dynamic";

export default async function SavedViewDetailPage({ params }: { params: Promise<{ viewId: string }> }) {
  const { viewId } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <SavedViewDetailView viewId={viewId} />
    </Suspense>
  );
}
