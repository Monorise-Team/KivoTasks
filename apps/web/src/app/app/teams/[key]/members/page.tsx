import { Skeleton } from "@monorise-team/ui";
import { Suspense } from "react";
import { TeamMembersView } from "../../../components/TeamMembersView";

export const dynamic = "force-dynamic";

export default async function TeamMembersPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <TeamMembersView teamKey={key} />
    </Suspense>
  );
}
