-- Migracja etapu 3d-1 KivoTasks (KivoTasks#63, ADR-0037, ADR-0103, plan `Plans/kivotasks-stage-3/plan.md`):
-- zapisane widoki listy zadań. Bez zespołu widok jest osobisty, z zespołem udostępniony zespołowi. Widok przechowuje
-- tylko filtry, więc wyniki zawsze liczy lista zadań z uprawnieniami osoby, która go otwiera. Złożony klucz obcy
-- przypięty do firmy, ograniczenia CHECK i wymuszone RLS (ENABLE + FORCE ROW LEVEL SECURITY).

-- CreateEnum
CREATE TYPE "public"."SavedViewLayout" AS ENUM ('LIST', 'BOARD');

-- CreateTable
CREATE TABLE "public"."saved_views" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "owner_account_id" UUID NOT NULL,
    "team_id" UUID,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "layout" "public"."SavedViewLayout" NOT NULL DEFAULT 'LIST',
    "sort" TEXT NOT NULL DEFAULT 'updated',
    "sort_order" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "saved_views_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "saved_views_name_length_check" CHECK (char_length("name") BETWEEN 1 AND 80),
    CONSTRAINT "saved_views_description_length_check" CHECK ("description" IS NULL OR char_length("description") <= 500),
    -- Filtry to obiekt JSON (`SavedViewFilters` w kontraktach) o rozmiarze do 4 KB
    CONSTRAINT "saved_views_filters_check" CHECK (jsonb_typeof("filters") = 'object' AND pg_column_size("filters") <= 4096),
    -- Wartości jak `IssueSort` w kontraktach
    CONSTRAINT "saved_views_sort_check" CHECK ("sort" IN ('priority', 'updated', 'created', 'dueDate', 'manual')),
    -- Widok zespołu zawsze filtruje po swoim zespole
    CONSTRAINT "saved_views_team_filter_check" CHECK ("team_id" IS NULL OR ("filters" ->> 'teamId') = "team_id"::text),
    -- Tablica wymaga zespołu, bo jej kolumny to statusy zespołu
    CONSTRAINT "saved_views_board_team_check" CHECK ("layout" = 'LIST' OR ("filters" ->> 'teamId') IS NOT NULL)
);

-- CreateIndex
CREATE INDEX "saved_views_organization_id_owner_account_id_team_id_idx" ON "public"."saved_views"("organization_id", "owner_account_id", "team_id");

-- CreateIndex
CREATE INDEX "saved_views_organization_id_team_id_sort_order_idx" ON "public"."saved_views"("organization_id", "team_id", "sort_order");

-- AddForeignKey
ALTER TABLE "public"."saved_views" ADD CONSTRAINT "saved_views_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji na nowej tabeli ─────────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."saved_views" TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."saved_views" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."saved_views" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."saved_views"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
