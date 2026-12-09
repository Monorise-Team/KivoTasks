-- Migracja etapu 4c-1 KivoTasks (KivoTasks#88, ADR-0037, ADR-0103, plan `Plans/kivotasks-stage-4/plan.md`):
-- inicjatywy łączące projekty firmy. Projekt może należeć do kilku inicjatyw. Złożone klucze obce przypięte do firmy,
-- ograniczenia CHECK i wymuszone RLS (ENABLE + FORCE ROW LEVEL SECURITY).

-- CreateEnum
CREATE TYPE "public"."InitiativeStatus" AS ENUM ('PLANNED', 'ACTIVE', 'COMPLETED');

-- CreateTable
CREATE TABLE "public"."initiatives" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "public"."InitiativeStatus" NOT NULL DEFAULT 'PLANNED',
    "owner_account_id" UUID,
    "target_date" DATE,
    "sort_order" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "creator_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "initiatives_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "initiatives_name_length_check" CHECK (char_length("name") BETWEEN 1 AND 80),
    CONSTRAINT "initiatives_description_length_check" CHECK ("description" IS NULL OR char_length("description") <= 10000)
);

-- CreateTable
CREATE TABLE "public"."initiative_projects" (
    "organization_id" UUID NOT NULL,
    "initiative_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "sort_order" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "initiative_projects_pkey" PRIMARY KEY ("initiative_id", "project_id")
);

-- CreateIndex
CREATE INDEX "initiatives_organization_id_archived_at_sort_order_idx" ON "public"."initiatives"("organization_id", "archived_at", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "initiatives_organization_id_id_key" ON "public"."initiatives"("organization_id", "id");

-- CreateIndex
CREATE INDEX "initiative_projects_organization_id_project_id_idx" ON "public"."initiative_projects"("organization_id", "project_id");

-- AddForeignKey
ALTER TABLE "public"."initiative_projects" ADD CONSTRAINT "initiative_projects_organization_id_initiative_id_fkey" FOREIGN KEY ("organization_id", "initiative_id") REFERENCES "public"."initiatives"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."initiative_projects" ADD CONSTRAINT "initiative_projects_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowych tabelach ──────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."initiatives" TO kivo_tasks_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."initiative_projects" TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."initiatives" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."initiatives" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."initiatives"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."initiative_projects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."initiative_projects" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."initiative_projects"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
