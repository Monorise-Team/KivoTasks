-- Migracja etapu 4a-1 KivoTasks (KivoTasks#72, ADR-0037, ADR-0103, plan `Plans/kivotasks-stage-4/plan.md`):
-- szablony zadań zespołu. Szablon tylko wypełnia formularz nowego zadania, a zadanie powstaje zwykłym tworzeniem,
-- więc wszystkie reguły zadań zostają w jednym miejscu. Złożone klucze obce przypięte do firmy i zespołu pilnują,
-- że status, projekt i etykiety należą do tej samej firmy (status i etykiety do zespołu szablonu). Ograniczenia CHECK
-- jak w zadaniach i wymuszone RLS (ENABLE + FORCE ROW LEVEL SECURITY).

-- CreateTable
CREATE TABLE "public"."issue_templates" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "title" TEXT NOT NULL DEFAULT '',
    "issue_description" TEXT,
    "state_id" UUID,
    "priority" SMALLINT NOT NULL DEFAULT 0,
    "estimate" SMALLINT,
    "assignee_account_id" UUID,
    "project_id" UUID,
    "sort_order" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "issue_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "issue_templates_name_length_check" CHECK (char_length("name") BETWEEN 1 AND 80),
    CONSTRAINT "issue_templates_description_length_check" CHECK ("description" IS NULL OR char_length("description") <= 500),
    -- Tytuł może być pusty (osoba dopisuje go w formularzu), limit jak w zadaniu
    CONSTRAINT "issue_templates_title_length_check" CHECK (char_length("title") <= 255),
    CONSTRAINT "issue_templates_issue_description_length_check" CHECK ("issue_description" IS NULL OR char_length("issue_description") <= 50000),
    CONSTRAINT "issue_templates_priority_check" CHECK ("priority" BETWEEN 0 AND 4),
    CONSTRAINT "issue_templates_estimate_check" CHECK ("estimate" IS NULL OR ("estimate" BETWEEN 0 AND 100))
);

-- CreateTable
CREATE TABLE "public"."issue_template_labels" (
    "template_id" UUID NOT NULL,
    "label_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,

    CONSTRAINT "issue_template_labels_pkey" PRIMARY KEY ("template_id","label_id")
);

-- CreateIndex
CREATE INDEX "issue_templates_organization_id_team_id_sort_order_idx" ON "public"."issue_templates"("organization_id", "team_id", "sort_order");

-- CreateIndex
CREATE INDEX "issue_templates_organization_id_project_id_idx" ON "public"."issue_templates"("organization_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "issue_templates_organization_id_team_id_id_key" ON "public"."issue_templates"("organization_id", "team_id", "id");

-- Nazwa szablonu unikalna w zespole bez względu na wielkość liter (jak nazwy etykiet); indeks spoza schematu Prisma
CREATE UNIQUE INDEX "issue_templates_team_id_lower_name_key" ON "public"."issue_templates"("team_id", lower("name"));

-- CreateIndex
CREATE INDEX "issue_template_labels_organization_id_team_id_label_id_idx" ON "public"."issue_template_labels"("organization_id", "team_id", "label_id");

-- AddForeignKey
ALTER TABLE "public"."issue_templates" ADD CONSTRAINT "issue_templates_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."issue_templates" ADD CONSTRAINT "issue_templates_organization_id_team_id_state_id_fkey" FOREIGN KEY ("organization_id", "team_id", "state_id") REFERENCES "public"."workflow_states"("organization_id", "team_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."issue_templates" ADD CONSTRAINT "issue_templates_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."issue_template_labels" ADD CONSTRAINT "issue_template_labels_organization_id_team_id_template_id_fkey" FOREIGN KEY ("organization_id", "team_id", "template_id") REFERENCES "public"."issue_templates"("organization_id", "team_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."issue_template_labels" ADD CONSTRAINT "issue_template_labels_organization_id_team_id_label_id_fkey" FOREIGN KEY ("organization_id", "team_id", "label_id") REFERENCES "public"."labels"("organization_id", "team_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowych tabelach ──────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."issue_templates", "public"."issue_template_labels" TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."issue_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."issue_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."issue_templates"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."issue_template_labels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."issue_template_labels" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."issue_template_labels"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
