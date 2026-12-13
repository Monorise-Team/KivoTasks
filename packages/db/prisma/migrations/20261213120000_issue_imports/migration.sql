-- Migracja etapu 4f-1 KivoTasks (KivoTasks#110, ADR-0103, plan `Plans/kivotasks-stage-4/plan.md`): import zadań z CSV
-- i z eksportu CSV z Jiry. Import powstaje razem ze swoimi zadaniami w jednej transakcji, więc ma tylko stan „gotowy”
-- albo „cofnięty”. Samego pliku nie przechowujemy, tylko nazwę, rozmiar i liczby. Zadanie pamięta swój import
-- (`import_batch_id`) i klucz w źródle (`import_key`, np. `WH-104` z Jiry). Klucz obcy zadania do importu jest bez
-- zespołu, bo zadanie można przenieść do innego zespołu; cofnięcie importu usuwa tylko zadania z zespołu importu.

-- CreateEnum
CREATE TYPE "public"."ImportSource" AS ENUM ('CSV', 'JIRA');

-- CreateEnum
CREATE TYPE "public"."ImportBatchStatus" AS ENUM ('COMPLETED', 'UNDONE');

-- CreateTable
CREATE TABLE "public"."import_batches" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "source" "public"."ImportSource" NOT NULL,
    "status" "public"."ImportBatchStatus" NOT NULL DEFAULT 'COMPLETED',
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "row_count" INTEGER NOT NULL,
    "imported_count" INTEGER NOT NULL,
    "skipped_count" INTEGER NOT NULL,
    "created_label_count" INTEGER NOT NULL DEFAULT 0,
    "created_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undone_at" TIMESTAMPTZ(3),
    "undone_by_account_id" UUID,

    CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "import_batches_file_name_length_check" CHECK (char_length("file_name") BETWEEN 1 AND 255),
    -- Limity z planu: plik do 5 MB i do 5000 wierszy danych
    CONSTRAINT "import_batches_file_size_check" CHECK ("file_size" BETWEEN 1 AND 5242880),
    CONSTRAINT "import_batches_row_count_check" CHECK ("row_count" BETWEEN 1 AND 5000),
    CONSTRAINT "import_batches_counts_check" CHECK (
        "imported_count" >= 1
        AND "skipped_count" >= 0
        AND "imported_count" + "skipped_count" = "row_count"
    ),
    CONSTRAINT "import_batches_created_label_count_check" CHECK ("created_label_count" BETWEEN 0 AND 100),
    -- Cofnięty import ma datę i osobę cofnięcia, gotowy nie ma żadnej z nich
    CONSTRAINT "import_batches_undo_check" CHECK (
        ("status" = 'COMPLETED' AND "undone_at" IS NULL AND "undone_by_account_id" IS NULL)
        OR ("status" = 'UNDONE' AND "undone_at" IS NOT NULL AND "undone_by_account_id" IS NOT NULL)
    )
);

-- AlterTable
ALTER TABLE "public"."issues" ADD COLUMN "import_batch_id" UUID,
ADD COLUMN "import_key" TEXT,
ADD CONSTRAINT "issues_import_key_check" CHECK (
    "import_key" IS NULL OR ("import_batch_id" IS NOT NULL AND char_length("import_key") BETWEEN 1 AND 100)
);

-- CreateIndex
CREATE INDEX "import_batches_organization_id_team_id_created_at_idx" ON "public"."import_batches"("organization_id", "team_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "import_batches_organization_id_id_key" ON "public"."import_batches"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "import_batches_organization_id_team_id_id_key" ON "public"."import_batches"("organization_id", "team_id", "id");

-- CreateIndex
CREATE INDEX "issues_organization_id_import_batch_id_idx" ON "public"."issues"("organization_id", "import_batch_id");

-- AddForeignKey
ALTER TABLE "public"."import_batches" ADD CONSTRAINT "import_batches_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."issues" ADD CONSTRAINT "issues_organization_id_import_batch_id_fkey" FOREIGN KEY ("organization_id", "import_batch_id") REFERENCES "public"."import_batches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowej tabeli ─────────────────────────────────────────────────────
-- Aplikacja importów nie usuwa (cofnięcie zmienia stan); DELETE jak przy innych tabelach, dla sprzątania w testach
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."import_batches" TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."import_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."import_batches" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."import_batches"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
