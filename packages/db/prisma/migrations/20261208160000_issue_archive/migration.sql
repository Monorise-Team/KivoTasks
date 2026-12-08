-- Migracja etapu 4b-1 KivoTasks (KivoTasks#74, ADR-0103, plan `Plans/kivotasks-stage-4/plan.md`): archiwum zadań.
-- Zadanie w archiwum znika z list i tablic, zostaje w wyszukiwarce i jest tylko do odczytu, dopóki ktoś go nie
-- przywróci. Zespół ustala, po ilu miesiącach od zamknięcia zadanie trafia samo do archiwum, i może włączyć
-- samoczynne anulowanie zadań z backlogu bez zmian. Nowe wartości historii nie są tu używane, więc mogą być
-- w tej samej migracji co kolumny (PostgreSQL 12+). Tabele mają już wymuszone RLS, nowe kolumny go dziedziczą.

-- AlterEnum: wpisy historii o archiwizacji i przywróceniu zadania
ALTER TYPE "public"."IssueEventType" ADD VALUE 'ARCHIVED';
ALTER TYPE "public"."IssueEventType" ADD VALUE 'UNARCHIVED';

-- AlterTable: ustawienia archiwum zespołu
ALTER TABLE "public"."teams" ADD COLUMN "auto_archive_months" SMALLINT NOT NULL DEFAULT 6,
ADD COLUMN "auto_close_months" SMALLINT,
ADD CONSTRAINT "teams_auto_archive_months_check" CHECK ("auto_archive_months" IN (1, 3, 6, 9, 12)),
ADD CONSTRAINT "teams_auto_close_months_check" CHECK ("auto_close_months" IS NULL OR "auto_close_months" IN (1, 3, 6, 9, 12));

-- AlterTable: znacznik archiwum zadania
ALTER TABLE "public"."issues" ADD COLUMN "archived_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "issues_organization_id_team_id_archived_at_idx" ON "public"."issues"("organization_id", "team_id", "archived_at");

-- Kandydaci do samoczynnej archiwizacji dla zadania w tle; indeks częściowy spoza schematu Prisma
CREATE INDEX "issues_auto_archive_candidates_idx" ON "public"."issues"("team_id", COALESCE("completed_at", "canceled_at"))
    WHERE "archived_at" IS NULL AND "deleted_at" IS NULL AND ("completed_at" IS NOT NULL OR "canceled_at" IS NOT NULL);

-- CreateTable: tylko identyfikatory firm, które mają zespoły, bez danych firmowych i bez RLS (jak
-- `cycle_organizations`); zadanie w tle archiwum bierze z niej listę firm, a pracę wykonuje pod RLS danej firmy
CREATE TABLE "public"."team_organizations" (
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_organizations_pkey" PRIMARY KEY ("organization_id")
);

GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."team_organizations" TO kivo_tasks_app;

-- Uzupełnienie listy firm z istniejących zespołów. Migrację uruchamia kivo_tasks_owner, a `teams` ma FORCE RLS,
-- więc na czas odczytu wyłączamy FORCE RLS i przywracamy je w tej samej transakcji (jak w migracji współpracy).
ALTER TABLE "public"."teams" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "public"."team_organizations" ("organization_id", "created_at")
SELECT "organization_id", MIN("created_at")
FROM "public"."teams"
GROUP BY "organization_id"
ON CONFLICT ("organization_id") DO NOTHING;

ALTER TABLE "public"."teams" FORCE ROW LEVEL SECURITY;
