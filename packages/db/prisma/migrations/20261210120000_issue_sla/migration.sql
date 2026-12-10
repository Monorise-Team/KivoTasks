-- Migracja etapu 4e-1 KivoTasks (KivoTasks#98, ADR-0103, plan `Plans/kivotasks-stage-4/plan.md`): terminy reakcji (SLA).
-- Zespół ustala czas na zamknięcie zadania dla każdego priorytetu w godzinach zegarowych albo dniach roboczych, np.
-- w zespole MAG „Pilny: 1 dzień roboczy”. Zadanie dostaje start i termin SLA, a zadanie w tle zapisuje ostrzeżenie po
-- 80% czasu i przekroczenie oraz wysyła wpisy do skrzynki osoby przypisanej. Wpisy skrzynki są wtedy systemowe, więc
-- `inbox_items.actor_account_id` może być puste (CHECK `recipient_account_id <> actor_account_id` przepuszcza NULL).
-- Nowe wartości `InboxItemKind` nie są tu używane, więc mogą być w tej samej migracji (PostgreSQL 12+).

-- CreateEnum
CREATE TYPE "public"."SlaDurationUnit" AS ENUM ('HOURS', 'BUSINESS_DAYS');

-- AlterEnum: wpisy skrzynki zadania w tle SLA
ALTER TYPE "public"."InboxItemKind" ADD VALUE 'SLA_WARNING';
ALTER TYPE "public"."InboxItemKind" ADD VALUE 'SLA_BREACHED';

-- AlterTable: wpisy systemowe skrzynki bez osoby wykonującej
ALTER TABLE "public"."inbox_items" ALTER COLUMN "actor_account_id" DROP NOT NULL;

-- AlterTable: SLA zadania. Start i termin są ustawione razem, termin jest po starcie, a ostrzeżenie i przekroczenie
-- mają sens tylko przy terminie.
ALTER TABLE "public"."issues" ADD COLUMN "sla_started_at" TIMESTAMPTZ(3),
ADD COLUMN "sla_due_at" TIMESTAMPTZ(3),
ADD COLUMN "sla_warned_at" TIMESTAMPTZ(3),
ADD COLUMN "sla_breached_at" TIMESTAMPTZ(3),
ADD CONSTRAINT "issues_sla_pair_check" CHECK (("sla_started_at" IS NULL) = ("sla_due_at" IS NULL)),
ADD CONSTRAINT "issues_sla_due_after_start_check" CHECK ("sla_due_at" IS NULL OR "sla_due_at" > "sla_started_at"),
ADD CONSTRAINT "issues_sla_marks_check" CHECK ("sla_due_at" IS NOT NULL OR ("sla_warned_at" IS NULL AND "sla_breached_at" IS NULL));

-- Kandydaci zadania w tle SLA (otwarte terminy bez przekroczenia); indeks częściowy spoza schematu Prisma
CREATE INDEX "issues_sla_open_idx" ON "public"."issues"("organization_id", "sla_due_at")
    WHERE "sla_due_at" IS NOT NULL AND "sla_breached_at" IS NULL AND "deleted_at" IS NULL AND "archived_at" IS NULL;

-- CreateTable
CREATE TABLE "public"."team_sla_rules" (
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "priority" SMALLINT NOT NULL,
    "unit" "public"."SlaDurationUnit" NOT NULL,
    "amount" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "team_sla_rules_pkey" PRIMARY KEY ("team_id","priority"),
    CONSTRAINT "team_sla_rules_priority_check" CHECK ("priority" BETWEEN 1 AND 4),
    CONSTRAINT "team_sla_rules_amount_check" CHECK (
        ("unit" = 'HOURS' AND "amount" BETWEEN 1 AND 720)
        OR ("unit" = 'BUSINESS_DAYS' AND "amount" BETWEEN 1 AND 60)
    )
);

-- CreateIndex
CREATE INDEX "team_sla_rules_organization_id_team_id_idx" ON "public"."team_sla_rules"("organization_id", "team_id");

-- AddForeignKey
ALTER TABLE "public"."team_sla_rules" ADD CONSTRAINT "team_sla_rules_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowej tabeli ─────────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."team_sla_rules" TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."team_sla_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."team_sla_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."team_sla_rules"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
