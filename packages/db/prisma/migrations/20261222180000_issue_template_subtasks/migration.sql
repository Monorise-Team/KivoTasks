-- Migracja etapu 4a integracji K-07 (KivoTasks#172, ADR-0123, ADR-0037):
-- podzadania w szablonach zadań zespołu. Przypisanie `PERSON` (osoba, której dotyczy lista przyjęcia albo
-- odejścia) i `PERSON_MANAGER` (kierownik działu, do którego trafia osoba) są rozwiązywane w listach
-- automatycznych w kolejnym etapie; przy ręcznym użyciu szablonu oznaczają brak osoby.
-- `due_offset_days` liczy dni robocze firmy od daty odniesienia (np. -3 = 3 dni robocze przed,
-- 0 = ta sama data nawet w dzień wolny, 5 = 5 dni roboczych po, NULL = brak terminu).
-- Złożony klucz obcy przypięty do firmy i zespołu pilnuje izolacji, a tabela ma wymuszone RLS.

-- CreateEnum
CREATE TYPE "public"."TemplateSubtaskAssignee" AS ENUM ('NONE', 'ACCOUNT', 'PERSON', 'PERSON_MANAGER');

-- CreateTable
CREATE TABLE "public"."issue_template_subtasks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "assignee_kind" "public"."TemplateSubtaskAssignee" NOT NULL DEFAULT 'NONE',
    "assignee_account_id" UUID,
    "due_offset_days" SMALLINT,

    CONSTRAINT "issue_template_subtasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "issue_template_subtasks_position_check" CHECK ("position" BETWEEN 0 AND 49),
    CONSTRAINT "issue_template_subtasks_title_length_check" CHECK (char_length("title") BETWEEN 1 AND 255),
    CONSTRAINT "issue_template_subtasks_description_length_check" CHECK ("description" IS NULL OR char_length("description") <= 10000),
    CONSTRAINT "issue_template_subtasks_assignee_check" CHECK (("assignee_kind" = 'ACCOUNT') = ("assignee_account_id" IS NOT NULL)),
    CONSTRAINT "issue_template_subtasks_due_offset_days_check" CHECK ("due_offset_days" IS NULL OR ("due_offset_days" BETWEEN -60 AND 60))
);

-- CreateIndex
CREATE UNIQUE INDEX "issue_template_subtasks_template_id_position_key" ON "public"."issue_template_subtasks"("template_id", "position");

-- CreateIndex
CREATE INDEX "issue_template_subtasks_organization_id_team_id_template_id_idx" ON "public"."issue_template_subtasks"("organization_id", "team_id", "template_id");

-- AddForeignKey
ALTER TABLE "public"."issue_template_subtasks" ADD CONSTRAINT "issue_template_subtasks_organization_id_team_id_template_id_fkey" FOREIGN KEY ("organization_id", "team_id", "template_id") REFERENCES "public"."issue_templates"("organization_id", "team_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowej tabeli ─────────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."issue_template_subtasks" TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."issue_template_subtasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."issue_template_subtasks" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."issue_template_subtasks"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
