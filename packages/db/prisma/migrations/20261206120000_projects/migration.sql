-- Migracja etapu 3a KivoTasks (KivoTasks#49, ADR-0037, ADR-0103, plan `Plans/kivotasks-stage-3/plan.md`):
-- projekty ponad zespołami z zespołami i członkami projektu, kamieniami milowymi i aktualizacjami, projekt i kamień
-- milowy w zadaniach oraz nowe rodzaje historii zadania. Złożone klucze obce przypięte do firmy, ograniczenia CHECK
-- i wymuszone RLS (ENABLE + FORCE ROW LEVEL SECURITY).

-- CreateEnum
CREATE TYPE "public"."ProjectStatus" AS ENUM ('BACKLOG', 'PLANNED', 'STARTED', 'PAUSED', 'COMPLETED', 'CANCELED');

-- CreateEnum
CREATE TYPE "public"."ProjectHealth" AS ENUM ('ON_TRACK', 'AT_RISK', 'OFF_TRACK');

-- AlterEnum
ALTER TYPE "public"."IssueEventType" ADD VALUE 'PROJECT_CHANGED';
ALTER TYPE "public"."IssueEventType" ADD VALUE 'MILESTONE_CHANGED';

-- AlterTable
ALTER TABLE "public"."issues" ADD COLUMN     "project_id" UUID,
ADD COLUMN     "project_milestone_id" UUID,
-- Kamień milowy tylko razem z projektem: przy pustym project_id złożony klucz obcy kamienia nie byłby sprawdzany
ADD CONSTRAINT "issues_milestone_requires_project_check" CHECK ("project_milestone_id" IS NULL OR "project_id" IS NOT NULL);

-- CreateTable
CREATE TABLE "public"."projects" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "color" TEXT NOT NULL,
    "status" "public"."ProjectStatus" NOT NULL DEFAULT 'PLANNED',
    "lead_account_id" UUID,
    "start_date" DATE,
    "target_date" DATE,
    "sort_order" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "creator_account_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "canceled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "projects_name_length_check" CHECK (char_length("name") BETWEEN 1 AND 80),
    CONSTRAINT "projects_description_length_check" CHECK ("description" IS NULL OR char_length("description") <= 10000),
    CONSTRAINT "projects_color_check" CHECK (char_length("color") BETWEEN 1 AND 20),
    CONSTRAINT "projects_dates_order_check" CHECK ("start_date" IS NULL OR "target_date" IS NULL OR "target_date" >= "start_date")
);

-- CreateTable
CREATE TABLE "public"."project_teams" (
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_teams_pkey" PRIMARY KEY ("project_id","team_id")
);

-- CreateTable
CREATE TABLE "public"."project_members" (
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_members_pkey" PRIMARY KEY ("project_id","account_id")
);

-- CreateTable
CREATE TABLE "public"."project_milestones" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "target_date" DATE,
    "sort_order" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "project_milestones_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_milestones_name_length_check" CHECK (char_length("name") BETWEEN 1 AND 80),
    CONSTRAINT "project_milestones_description_length_check" CHECK ("description" IS NULL OR char_length("description") <= 2000)
);

-- CreateTable
CREATE TABLE "public"."project_updates" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "author_account_id" UUID NOT NULL,
    "health" "public"."ProjectHealth" NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "edited_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "project_updates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_updates_body_length_check" CHECK (char_length("body") BETWEEN 1 AND 10000)
);

-- CreateIndex
CREATE INDEX "projects_organization_id_archived_at_sort_order_idx" ON "public"."projects"("organization_id", "archived_at", "sort_order");

-- CreateIndex
CREATE INDEX "projects_organization_id_status_idx" ON "public"."projects"("organization_id", "status");

-- CreateIndex
CREATE INDEX "projects_organization_id_lead_account_id_idx" ON "public"."projects"("organization_id", "lead_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "projects_organization_id_id_key" ON "public"."projects"("organization_id", "id");

-- CreateIndex
CREATE INDEX "project_teams_organization_id_team_id_idx" ON "public"."project_teams"("organization_id", "team_id");

-- CreateIndex
CREATE INDEX "project_members_organization_id_account_id_idx" ON "public"."project_members"("organization_id", "account_id");

-- CreateIndex
CREATE INDEX "project_milestones_organization_id_project_id_sort_order_idx" ON "public"."project_milestones"("organization_id", "project_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "project_milestones_organization_id_project_id_id_key" ON "public"."project_milestones"("organization_id", "project_id", "id");

-- CreateIndex
CREATE INDEX "project_updates_org_project_created_idx" ON "public"."project_updates"("organization_id", "project_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "issues_organization_id_project_id_deleted_at_idx" ON "public"."issues"("organization_id", "project_id", "deleted_at");

-- CreateIndex
CREATE INDEX "issues_organization_id_project_milestone_id_idx" ON "public"."issues"("organization_id", "project_milestone_id");

-- AddForeignKey
ALTER TABLE "public"."issues" ADD CONSTRAINT "issues_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."issues" ADD CONSTRAINT "issues_organization_id_project_id_project_milestone_id_fkey" FOREIGN KEY ("organization_id", "project_id", "project_milestone_id") REFERENCES "public"."project_milestones"("organization_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."project_teams" ADD CONSTRAINT "project_teams_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."project_teams" ADD CONSTRAINT "project_teams_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."project_members" ADD CONSTRAINT "project_members_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."project_milestones" ADD CONSTRAINT "project_milestones_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."project_updates" ADD CONSTRAINT "project_updates_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowych tabelach ──────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON
    "public"."projects",
    "public"."project_teams",
    "public"."project_members",
    "public"."project_milestones",
    "public"."project_updates"
TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."projects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."projects" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."projects"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."project_teams" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."project_teams" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."project_teams"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."project_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."project_members" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."project_members"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."project_milestones" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."project_milestones" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."project_milestones"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."project_updates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."project_updates" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."project_updates"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
