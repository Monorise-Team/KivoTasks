import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { ProjectsListView } from "../components/ProjectsListView";

export const dynamic = "force-dynamic";

export default function ProjectsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <ProjectsListView />
    </Suspense>
  );
}
