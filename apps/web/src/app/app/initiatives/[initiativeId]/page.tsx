import { InitiativeDetailView } from "../../components/InitiativeDetailView";

export const dynamic = "force-dynamic";

export default async function InitiativeDetailPage({ params }: { params: Promise<{ initiativeId: string }> }) {
  const { initiativeId } = await params;
  return <InitiativeDetailView initiativeId={initiativeId} />;
}
