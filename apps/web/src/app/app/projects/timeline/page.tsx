import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { ProjectsTimelineView } from "../../components/ProjectsTimelineView";

export const dynamic = "force-dynamic";

export default function ProjectsTimelinePage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <ProjectsTimelineView />
    </Suspense>
  );
}
