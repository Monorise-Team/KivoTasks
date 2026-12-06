import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { MyRequestsView } from "../../components/IssueListView";

export const dynamic = "force-dynamic";

export default function MyRequestsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <MyRequestsView />
    </Suspense>
  );
}
