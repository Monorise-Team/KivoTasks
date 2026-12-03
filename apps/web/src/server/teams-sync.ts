import "server-only";
import { setTransactionOrganization, type Tx } from "@kivotasks/db";

/** Zmiana jednostki Core z kanału zdarzeń (`organization.unit.created|updated|archived`, K-12). */
export interface UnitSyncInput {
  readonly organizationId: string;
  /** Identyfikator jednostki Core, który jest też identyfikatorem zespołu KivoTasks. */
  readonly unitId: string;
  readonly name: string;
  readonly status: string;
  readonly resourceVersion: number;
  readonly now?: Date;
}

/**
 * Przenosi nazwę i archiwizację jednostki Core na zespół o tym samym identyfikatorze, w transakcji odbiorcy
 * kanału (kontekst firmy dla RLS). Zmienia zespół tylko przy wyższej wersji jednostki niż ostatnio zastosowana;
 * jednostka bez zespołu w KivoTasks niczego nie zmienia.
 */
export async function applyUnitChangeInTx(tx: Pick<Tx, "$executeRaw">, input: UnitSyncInput): Promise<void> {
  const now = input.now ?? new Date();
  const archived = input.status === "ARCHIVED";
  await setTransactionOrganization(tx, input.organizationId);
  await tx.$executeRaw`
    UPDATE "public"."teams"
    SET "name" = ${input.name},
        "archived_at" = CASE WHEN ${archived}::boolean THEN COALESCE("archived_at", ${now}) ELSE NULL END,
        "core_version" = ${input.resourceVersion}::integer,
        "updated_at" = ${now}
    WHERE "organization_id" = ${input.organizationId}::uuid
      AND "id" = ${input.unitId}::uuid
      AND "core_version" < ${input.resourceVersion}::integer
  `;
}
