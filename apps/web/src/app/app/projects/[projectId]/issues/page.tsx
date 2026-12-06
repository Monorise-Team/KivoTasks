import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { ProjectDetailView } from "../../../components/ProjectDetailView";

export const dynamic = "force-dynamic";

export default async function ProjectIssuesPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <ProjectDetailView projectId={projectId} activeTab="issues" />
    </Suspense>
  );
}
