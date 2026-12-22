-- Usunięcie danych osoby (K-26, ADR-0120): zlecenia z Core do potwierdzenia.
--
-- KivoTasks nie ma danych, które firma musi przechowywać z mocy prawa, więc usuwa wszystko w transakcji odbioru zdarzenia.
-- Tabela trzyma tylko identyfikatory (osoba w Core nie ma już wtedy danych) i datę potwierdzenia, dlatego bez RLS, jak
-- "processed_events". Proces w tle czyta z niej zlecenia wszystkich firm.
CREATE TABLE "public"."person_removals" (
    "request_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "confirmed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "person_removals_pkey" PRIMARY KEY ("request_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "person_removals_organization_id_employee_id_key" ON "public"."person_removals"("organization_id", "employee_id");

REVOKE ALL ON "public"."person_removals" FROM kivo_tasks_app;
GRANT SELECT, INSERT, UPDATE ON "public"."person_removals" TO kivo_tasks_app;
