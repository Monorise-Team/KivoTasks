import { TeamSettingsView } from "../../../components/TeamSettingsView";

export const dynamic = "force-dynamic";

export default async function TeamSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const [{ key }, query] = await Promise.all([params, searchParams]);
  const tab = Array.isArray(query.tab) ? query.tab[0] : query.tab;
  return <TeamSettingsView teamKey={key} initialTab={tab} />;
}
