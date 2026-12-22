-- Migracja etapu 5a-1 integracji K-07 (KivoTasks#175, ADR-0123, ADR-0037):
-- reguły zespołów i tabele pod automatyczne listy zadań przy przyjęciu i odejściu osoby.
-- Tabele `person_employments`, `person_lists` i `person_list_items` uzupełni kolejny etap
-- (odbiorca zdarzeń oraz zadanie w tle); wszystkie tabele mają złożone klucze obce z `organization_id`,
-- uprawnienia dla `kivo_tasks_app` i wymuszone RLS.

-- CreateEnum
CREATE TYPE "public"."PersonListKind" AS ENUM ('COMPANY_JOIN', 'TEAM_JOIN', 'COMPANY_LEAVE');

-- CreateEnum
CREATE TYPE "public"."PersonListSource" AS ENUM ('CORE', 'HIRAHR');

-- CreateEnum
CREATE TYPE "public"."PersonListStatus" AS ENUM ('PENDING', 'CREATED', 'CANCELLED', 'FAILED');

-- CreateTable: reguły zespołu (brak wiersza oznacza wyłączoną regułę)
CREATE TABLE "public"."person_list_rules" (
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "kind" "public"."PersonListKind" NOT NULL,
    "template_id" UUID NOT NULL,
    "updated_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "person_list_rules_pkey" PRIMARY KEY ("team_id", "kind")
);

-- CreateTable: minimalna kopia zatrudnień z HiraHR (tylko identyfikatory i daty)
CREATE TABLE "public"."person_employments" (
    "organization_id" UUID NOT NULL,
    "resource_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "start_date" DATE,
    "last_day" DATE,
    "start_version" INTEGER NOT NULL DEFAULT 0,
    "end_version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "person_employments_pkey" PRIMARY KEY ("organization_id", "resource_id"),
    CONSTRAINT "person_employments_start_version_check" CHECK ("start_version" >= 0),
    CONSTRAINT "person_employments_end_version_check" CHECK ("end_version" >= 0)
);

-- CreateTable: listy zadań przyjęcia albo odejścia osoby (`template_id` bez klucza obcego jako migawka reguły)
CREATE TABLE "public"."person_lists" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "kind" "public"."PersonListKind" NOT NULL,
    "employee_id" UUID NOT NULL,
    "template_id" UUID,
    "creator_account_id" UUID NOT NULL,
    "source" "public"."PersonListSource" NOT NULL,
    "employment_resource_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "reference_date" DATE,
    "status" "public"."PersonListStatus" NOT NULL DEFAULT 'PENDING',
    "cancel_requested_at" TIMESTAMPTZ(3),
    "issue_id" UUID,
    "planned_title" TEXT,
    "applied_reference_date" DATE,
    "sync_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "person_lists_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "person_lists_attempts_check" CHECK ("attempts" >= 0)
);

-- CreateTable: pozycje (zadanie nadrzędne i podzadania) należące do listy przyjęcia albo odejścia
CREATE TABLE "public"."person_list_items" (
    "organization_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "is_parent" BOOLEAN NOT NULL DEFAULT false,
    "assignee_kind" "public"."TemplateSubtaskAssignee" NOT NULL,
    "due_offset_days" INTEGER,
    "planned_due_date" DATE,
    "planned_assignee_account_id" UUID,

    CONSTRAINT "person_list_items_pkey" PRIMARY KEY ("list_id", "issue_id"),
    CONSTRAINT "person_list_items_due_offset_days_check" CHECK ("due_offset_days" IS NULL OR ("due_offset_days" BETWEEN -60 AND 60))
);

-- CreateIndex
CREATE INDEX "person_list_rules_organization_id_team_id_idx" ON "public"."person_list_rules"("organization_id", "team_id");
CREATE INDEX "person_list_rules_organization_id_team_id_template_id_idx" ON "public"."person_list_rules"("organization_id", "team_id", "template_id");
CREATE INDEX "person_employments_organization_id_employee_id_idx" ON "public"."person_employments"("organization_id", "employee_id");
CREATE UNIQUE INDEX "person_lists_organization_id_id_key" ON "public"."person_lists"("organization_id", "id");
CREATE INDEX "person_lists_organization_id_employee_id_kind_idx" ON "public"."person_lists"("organization_id", "employee_id", "kind");
CREATE INDEX "person_lists_organization_id_issue_id_idx" ON "public"."person_lists"("organization_id", "issue_id");
-- Jedna aktywna lista na zespół, rodzaj, pracownika i zatrudnienie z HiraHR (indeks częściowy spoza schematu Prisma)
CREATE UNIQUE INDEX "person_lists_active_employment_key"
    ON "public"."person_lists"("team_id", "kind", "employee_id", "employment_resource_id")
    WHERE ("status" <> 'CANCELLED'::"public"."PersonListStatus" AND "cancel_requested_at" IS NULL AND "employment_resource_id" IS NOT NULL);
-- Kandydaci do synchronizacji w tle (indeks częściowy spoza schematu Prisma)
CREATE INDEX "person_lists_org_sync_at_idx"
    ON "public"."person_lists"("organization_id", "sync_at")
    WHERE ("sync_at" IS NOT NULL);
CREATE INDEX "person_list_items_organization_id_list_id_idx" ON "public"."person_list_items"("organization_id", "list_id");
CREATE INDEX "person_list_items_organization_id_issue_id_idx" ON "public"."person_list_items"("organization_id", "issue_id");

-- AddForeignKey
ALTER TABLE "public"."person_list_rules" ADD CONSTRAINT "person_list_rules_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."person_list_rules" ADD CONSTRAINT "person_list_rules_organization_id_team_id_template_id_fkey" FOREIGN KEY ("organization_id", "team_id", "template_id") REFERENCES "public"."issue_templates"("organization_id", "team_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "public"."person_lists" ADD CONSTRAINT "person_lists_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."person_lists" ADD CONSTRAINT "person_lists_organization_id_issue_id_fkey" FOREIGN KEY ("organization_id", "issue_id") REFERENCES "public"."issues"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."person_list_items" ADD CONSTRAINT "person_list_items_organization_id_list_id_fkey" FOREIGN KEY ("organization_id", "list_id") REFERENCES "public"."person_lists"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."person_list_items" ADD CONSTRAINT "person_list_items_organization_id_issue_id_fkey" FOREIGN KEY ("organization_id", "issue_id") REFERENCES "public"."issues"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowych tabelach ──────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."person_list_rules" TO kivo_tasks_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."person_employments" TO kivo_tasks_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."person_lists" TO kivo_tasks_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."person_list_items" TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."person_list_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."person_list_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."person_list_rules"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."person_employments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."person_employments" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."person_employments"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."person_lists" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."person_lists" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."person_lists"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."person_list_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."person_list_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."person_list_items"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
