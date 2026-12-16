-- Migracja K-09 KivoTasks (KivoTasks#140, ADR-0115, plan `Plans/k09-task-time/plan.md`): czas pracy na zadaniach.
-- Osoba zapisuje czas przy zadaniu ręcznie albo licznikiem (jeden włączony licznik na osobę). Dzienna suma osoby
-- trafia przez transakcyjny outbox (wzór HiraHR, K-05) do kanału zdarzeń Core, skąd czyta ją TimoTime.
-- Nowa wartość `InboxItemKind` nie jest tu używana, więc może być w tej samej migracji (PostgreSQL 12+).

-- CreateEnum
CREATE TYPE "public"."TimeEntrySource" AS ENUM ('MANUAL', 'TIMER');

-- AlterEnum: wiadomość w skrzynce o automatycznym zatrzymaniu licznika po 12 godzinach
ALTER TYPE "public"."InboxItemKind" ADD VALUE 'TIMER_AUTO_STOPPED';

-- CreateTable: wpisy czasu. Odcinek licznika ma początek i koniec (najwyżej 24 h), wpis ręczny nie ma żadnego.
CREATE TABLE "public"."issue_time_entries" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "work_date" DATE NOT NULL,
    "minutes" SMALLINT NOT NULL,
    "note" TEXT,
    "source" "public"."TimeEntrySource" NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "issue_time_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "issue_time_entries_minutes_check" CHECK ("minutes" BETWEEN 1 AND 1440),
    CONSTRAINT "issue_time_entries_note_check" CHECK ("note" IS NULL OR char_length("note") BETWEEN 1 AND 500),
    CONSTRAINT "issue_time_entries_timer_span_check" CHECK (
        ("source" = 'MANUAL' AND "started_at" IS NULL AND "ended_at" IS NULL)
        OR ("source" = 'TIMER' AND "started_at" IS NOT NULL AND "ended_at" IS NOT NULL
            AND "ended_at" > "started_at" AND "ended_at" - "started_at" <= interval '24 hours')
    )
);

-- CreateTable: włączone liczniki, najwyżej jeden na osobę w firmie
CREATE TABLE "public"."issue_timers" (
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "issue_timers_pkey" PRIMARY KEY ("organization_id","account_id")
);

-- CreateTable: outbox zdarzeń KivoTasks dla Core (jak w HiraHR, typ z prefiksem kivotasks.)
CREATE TABLE "public"."outbox_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "resource_version" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failed_at" TIMESTAMPTZ(3),
    "last_error" TEXT,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "outbox_events_type_check" CHECK ("type" ~ '^kivotasks(\.[a-z][a-z0-9_]*)+$' AND char_length("type") <= 128),
    CONSTRAINT "outbox_events_version_check" CHECK ("version" BETWEEN 1 AND 1000),
    CONSTRAINT "outbox_events_resource_type_check" CHECK ("resource_type" ~ '^[a-z][a-z0-9_]{0,63}$'),
    CONSTRAINT "outbox_events_resource_id_check" CHECK (char_length("resource_id") BETWEEN 1 AND 128),
    CONSTRAINT "outbox_events_resource_version_check" CHECK ("resource_version" >= 1),
    CONSTRAINT "outbox_events_payload_check" CHECK (jsonb_typeof("payload") = 'object'),
    CONSTRAINT "outbox_events_attempts_check" CHECK ("attempts" >= 0),
    CONSTRAINT "outbox_events_last_error_check" CHECK ("last_error" IS NULL OR char_length("last_error") <= 500),
    CONSTRAINT "outbox_events_state_check" CHECK (NOT ("published_at" IS NOT NULL AND "failed_at" IS NOT NULL))
);

-- CreateIndex
CREATE INDEX "issue_time_entries_organization_id_issue_id_idx" ON "public"."issue_time_entries"("organization_id", "issue_id");
CREATE INDEX "issue_time_entries_organization_id_employee_id_work_date_idx" ON "public"."issue_time_entries"("organization_id", "employee_id", "work_date");
CREATE INDEX "issue_time_entries_organization_id_account_id_work_date_idx" ON "public"."issue_time_entries"("organization_id", "account_id", "work_date");
CREATE INDEX "issue_timers_organization_id_issue_id_idx" ON "public"."issue_timers"("organization_id", "issue_id");
CREATE INDEX "issue_timers_organization_id_started_at_idx" ON "public"."issue_timers"("organization_id", "started_at");
CREATE UNIQUE INDEX "outbox_events_resource_version_key" ON "public"."outbox_events"("organization_id", "resource_type", "resource_id", "resource_version");
CREATE INDEX "outbox_events_pending_idx" ON "public"."outbox_events"("next_attempt_at", "occurred_at", "id");
-- Kandydaci procesu wysyłającego; indeks częściowy spoza schematu Prisma
CREATE INDEX "outbox_events_unpublished_idx" ON "public"."outbox_events"("next_attempt_at", "occurred_at", "resource_version", "id")
    WHERE ("published_at" IS NULL AND "failed_at" IS NULL);

-- AddForeignKey: klucze z organization_id, bo sprawdzanie kluczy obcych omija RLS
ALTER TABLE "public"."issue_time_entries" ADD CONSTRAINT "issue_time_entries_organization_id_issue_id_fkey" FOREIGN KEY ("organization_id", "issue_id") REFERENCES "public"."issues"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."issue_timers" ADD CONSTRAINT "issue_timers_organization_id_issue_id_fkey" FOREIGN KEY ("organization_id", "issue_id") REFERENCES "public"."issues"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Niezmienność koperty zdarzenia przy UPDATE ────────────────────────────────────────────────────
CREATE FUNCTION "public"."guard_outbox_event_immutable"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
    OR NEW."type" IS DISTINCT FROM OLD."type"
    OR NEW."version" IS DISTINCT FROM OLD."version"
    OR NEW."resource_type" IS DISTINCT FROM OLD."resource_type"
    OR NEW."resource_id" IS DISTINCT FROM OLD."resource_id"
    OR NEW."resource_version" IS DISTINCT FROM OLD."resource_version"
    OR NEW."payload" IS DISTINCT FROM OLD."payload"
    OR NEW."occurred_at" IS DISTINCT FROM OLD."occurred_at"
  THEN
    RAISE EXCEPTION 'Koperta zdarzenia w outbox_events jest niezmienna';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "outbox_events_immutable_envelope"
  BEFORE UPDATE ON "public"."outbox_events"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_outbox_event_immutable"();

-- ── Uprawnienia roli aplikacji ────────────────────────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."issue_time_entries" TO kivo_tasks_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."issue_timers" TO kivo_tasks_app;
-- Bez DELETE w outboxie: wysłane wiersze mają published_at, a odrzucone (np. 409) failed_at, dzięki czemu
-- licznik wersji zasobu (resource_version) nigdy się nie cofa.
REVOKE ALL ON "public"."outbox_events" FROM kivo_tasks_app;
GRANT SELECT, INSERT, UPDATE ON "public"."outbox_events" TO kivo_tasks_app;

-- ── Separacja firm przez RLS i kontekst procesu wysyłającego (ADR-0037, ADR-0045) ────────────────
CREATE FUNCTION "public"."is_outbox_worker"() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT current_setting('app.outbox_worker', true) = 'true'
           AND "public"."current_organization_id"() IS NULL
           AND "public"."current_account_id"() IS NULL $$;

ALTER TABLE "public"."issue_time_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."issue_time_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."issue_time_entries"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."issue_timers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."issue_timers" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."issue_timers"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."outbox_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."outbox_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."outbox_events"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
CREATE POLICY outbox_worker_select ON "public"."outbox_events"
    FOR SELECT
    USING ("public"."is_outbox_worker"());
CREATE POLICY outbox_worker_update ON "public"."outbox_events"
    FOR UPDATE
    USING ("public"."is_outbox_worker"())
    WITH CHECK ("public"."is_outbox_worker"());
