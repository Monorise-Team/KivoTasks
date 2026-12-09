import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { InitiativesListView } from "../components/InitiativesListView";

export const dynamic = "force-dynamic";

export default function InitiativesPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <InitiativesListView />
    </Suspense>
  );
}
