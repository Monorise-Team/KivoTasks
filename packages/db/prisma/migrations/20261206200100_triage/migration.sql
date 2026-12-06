-- Migracja etapu 3c-3a KivoTasks (KivoTasks#59, ADR-0037, ADR-0108), część 2: triage w zespole i zgłaszający
-- w zadaniu. RLS bez zmian: zgłoszenie należy do firmy jak każde zadanie, a wyjątek odczytu dla zgłaszającego
-- (tylko jego zgłoszenie) pilnuje serwis.

-- AlterTable: zespół przyjmuje zgłoszenia od osób spoza zespołu
ALTER TABLE "public"."teams" ADD COLUMN     "triage_enabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: osoba spoza zespołu, która zgłosiła zadanie (konto Monorise z Core)
ALTER TABLE "public"."issues" ADD COLUMN     "requester_account_id" UUID;

-- CreateIndex: „Moje zgłoszenia” i sprawdzanie wyjątku odczytu
CREATE INDEX "issues_organization_id_requester_account_id_deleted_at_idx" ON "public"."issues"("organization_id", "requester_account_id", "deleted_at");

-- CreateIndex: co najwyżej jeden aktywny status kategorii TRIAGE w zespole (zarchiwizowany wraca przy ponownym włączeniu)
CREATE UNIQUE INDEX "workflow_states_team_id_triage_key" ON "public"."workflow_states"("team_id") WHERE "category" = 'TRIAGE' AND "archived_at" IS NULL;
