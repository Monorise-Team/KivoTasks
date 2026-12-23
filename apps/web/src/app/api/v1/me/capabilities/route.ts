import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getUserCapabilities } from "@/server/permissions";

export const dynamic = "force-dynamic";

/** Możliwości osoby dla aplikacji na telefon (ADR-0124); profil osoby i firmy telefon czyta z Core API. */
export const GET = route(async ({ request }) => getUserCapabilities(await requireUser(request)));
