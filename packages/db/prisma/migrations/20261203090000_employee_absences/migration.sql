-- Integracja K-05 (ADR-0105): nieobecności pracowników z HiraHR (kanał zdarzeń Core).
-- Przechowuje wyłącznie identyfikator pracownika Core i zakres dat włącznie (nigdy rodzaju nieobecności).
-- Anulowanie zapisuje tombstone (`cancelled_at`), aby opóźnione starsze `hirahr.absence.approved`
-- z niższym `resource_version` nie przywróciło usuniętej nieobecności.

-- CreateTable
CREATE TABLE "public"."employee_absences" (
    "organization_id" UUID NOT NULL,
    "resource_id" TEXT NOT NULL,
    "employee_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "resource_version" INTEGER NOT NULL,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "employee_absences_pkey" PRIMARY KEY ("organization_id", "resource_id"),
    CONSTRAINT "employee_absences_resource_id_check" CHECK (char_length("resource_id") BETWEEN 1 AND 128),
    CONSTRAINT "employee_absences_date_range_check" CHECK ("end_date" >= "start_date"),
    CONSTRAINT "employee_absences_resource_version_check" CHECK ("resource_version" >= 0)
);

-- CreateIndex
CREATE INDEX "employee_absences_org_employee_dates_idx"
    ON "public"."employee_absences"("organization_id", "employee_id", "start_date", "end_date");
-- Szybkie wyszukiwanie aktywnych nieobecności pracownika (z pominięciem tombstone)
CREATE INDEX "employee_absences_active_employee_idx"
    ON "public"."employee_absences"("organization_id", "employee_id", "end_date", "start_date")
    WHERE "cancelled_at" IS NULL;

-- ── Uprawnienia roli aplikacji ─────────────────────────────────────────────────────────────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."employee_absences" TO kivo_tasks_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."employee_absences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."employee_absences" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."employee_absences"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
