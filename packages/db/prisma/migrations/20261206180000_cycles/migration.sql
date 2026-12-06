-- Migracja etapu 3c-1 KivoTasks (KivoTasks#55, ADR-0037, ADR-0103, plan `Plans/kivotasks-stage-3/plan.md`):
-- cykle zespołów z ustawieniami w `teams`, cykl w zadaniu, wpisy systemowe w historii zadania (bez osoby)
-- i lista firm z cyklami dla zadania w tle. Złożone klucze obce przypięte do firmy i zespołu, ograniczenia CHECK
-- i wymuszone RLS (ENABLE + FORCE ROW LEVEL SECURITY) na `cycles`.

-- AlterEnum
ALTER TYPE "public"."IssueEventType" ADD VALUE 'CYCLE_CHANGED';

-- AlterTable: wpis historii bez osoby to wpis systemowy (np. przeniesienie zadania przez zadanie w tle cykli)
ALTER TABLE "public"."issue_events" ALTER COLUMN "actor_account_id" DROP NOT NULL;

-- AlterTable: ustawienia cykli zespołu
ALTER TABLE "public"."teams" ADD COLUMN     "cycles_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "cycle_duration_weeks" SMALLINT NOT NULL DEFAULT 2,
ADD COLUMN     "cycle_start_weekday" SMALLINT NOT NULL DEFAULT 1,
ADD COLUMN     "cycle_upcoming_count" SMALLINT NOT NULL DEFAULT 2,
ADD COLUMN     "next_cycle_number" INTEGER NOT NULL DEFAULT 1,
ADD CONSTRAINT "teams_cycle_duration_weeks_check" CHECK ("cycle_duration_weeks" BETWEEN 1 AND 8),
-- Numeracja ISO: 1 = poniedziałek ... 7 = niedziela
ADD CONSTRAINT "teams_cycle_start_weekday_check" CHECK ("cycle_start_weekday" BETWEEN 1 AND 7),
ADD CONSTRAINT "teams_cycle_upcoming_count_check" CHECK ("cycle_upcoming_count" BETWEEN 1 AND 6),
ADD CONSTRAINT "teams_next_cycle_number_check" CHECK ("next_cycle_number" >= 1);

-- AlterTable
ALTER TABLE "public"."issues" ADD COLUMN     "cycle_id" UUID;

-- CreateTable
CREATE TABLE "public"."cycles" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "completed_at" TIMESTAMPTZ(3),
    "issue_count_at_close" INTEGER,
    "completed_count_at_close" INTEGER,
    "canceled_count_at_close" INTEGER,
    "rolled_over_count" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cycles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cycles_number_check" CHECK ("number" >= 1),
    CONSTRAINT "cycles_name_length_check" CHECK ("name" IS NULL OR char_length("name") BETWEEN 1 AND 80),
    -- `ends_on` to ostatni dzień cyklu (włącznie)
    CONSTRAINT "cycles_dates_order_check" CHECK ("ends_on" >= "starts_on"),
    -- Wynik z chwili zamknięcia: wszystkie pola puste dla otwartego cyklu i wszystkie ustawione dla zamkniętego
    CONSTRAINT "cycles_close_result_check" CHECK (
        ("completed_at" IS NULL
            AND "issue_count_at_close" IS NULL
            AND "completed_count_at_close" IS NULL
            AND "canceled_count_at_close" IS NULL
            AND "rolled_over_count" IS NULL)
        OR ("completed_at" IS NOT NULL
            AND "issue_count_at_close" >= 0
            AND "completed_count_at_close" >= 0
            AND "canceled_count_at_close" >= 0
            AND "rolled_over_count" >= 0
            AND "completed_count_at_close" + "canceled_count_at_close" <= "issue_count_at_close"
            AND "rolled_over_count" <= "issue_count_at_close")
    )
);

-- CreateTable: tylko identyfikatory firm z cyklami, bez danych firmowych i bez RLS (jak `sessions`
-- i `event_feed_cursors`); zadanie w tle bierze z niej listę firm, a pracę dla firmy wykonuje pod jej RLS
CREATE TABLE "public"."cycle_organizations" (
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cycle_organizations_pkey" PRIMARY KEY ("organization_id")
);

-- CreateIndex
CREATE INDEX "cycles_organization_id_team_id_starts_on_idx" ON "public"."cycles"("organization_id", "team_id", "starts_on");

-- CreateIndex
CREATE INDEX "cycles_organization_id_team_id_completed_at_idx" ON "public"."cycles"("organization_id", "team_id", "completed_at");

-- CreateIndex
CREATE UNIQUE INDEX "cycles_organization_id_team_id_id_key" ON "public"."cycles"("organization_id", "team_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cycles_team_id_number_key" ON "public"."cycles"("team_id", "number");

-- CreateIndex
CREATE INDEX "issues_organization_id_cycle_id_deleted_at_idx" ON "public"."issues"("organization_id", "cycle_id", "deleted_at");

-- AddForeignKey: cykl zadania zawsze należy do zespołu zadania (przeniesienie zadania do innego zespołu
-- z dotychczasowym cyklem jest odrzucane przez bazę, więc serwis czyści cykl w tej samej zmianie)
ALTER TABLE "public"."issues" ADD CONSTRAINT "issues_organization_id_team_id_cycle_id_fkey" FOREIGN KEY ("organization_id", "team_id", "cycle_id") REFERENCES "public"."cycles"("organization_id", "team_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."cycles" ADD CONSTRAINT "cycles_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowych tabelach ──────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON
    "public"."cycles",
    "public"."cycle_organizations"
TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."cycles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."cycles" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."cycles"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
