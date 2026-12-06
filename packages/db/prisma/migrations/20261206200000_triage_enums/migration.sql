-- Migracja etapu 3c-3a KivoTasks (KivoTasks#59, ADR-0108), część 1: nowe wartości typów wyliczeniowych.
-- Osobno od części 2, bo PostgreSQL nie pozwala użyć nowej wartości typu w tej samej transakcji,
-- w której ją dodano (częściowy indeks unikalny statusu TRIAGE w części 2).

-- AlterEnum: kolejka zgłoszeń zespołu przed backlogiem
ALTER TYPE "public"."WorkflowStateCategory" ADD VALUE 'TRIAGE' BEFORE 'BACKLOG';

-- AlterEnum: wpisy historii o przyjęciu i odrzuceniu zgłoszenia
ALTER TYPE "public"."IssueEventType" ADD VALUE 'TRIAGE_ACCEPTED';
ALTER TYPE "public"."IssueEventType" ADD VALUE 'TRIAGE_DECLINED';

-- AlterEnum: powiadomienia zgłaszającego o przyjęciu i odrzuceniu zgłoszenia
ALTER TYPE "public"."InboxItemKind" ADD VALUE 'TRIAGE_ACCEPTED';
ALTER TYPE "public"."InboxItemKind" ADD VALUE 'TRIAGE_DECLINED';
