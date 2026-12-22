import { redirect } from "next/navigation";
import { APP_PATHS, buildRedirectWithSearchParams, type SearchParamsRecord } from "../app-views";

export const dynamic = "force-dynamic";

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  redirect(buildRedirectWithSearchParams(APP_PATHS.settingsIntegrations, await searchParams));
}
