-- K-14: e-maile o wpisach w skrzynce przez powiadomienia Core (ADR-0048) i przypomnienia o terminach zadań.
-- Każdy nowy wpis w skrzynce, który ma pójść e-mailem, trafia w tej samej transakcji do kolejki
-- inbox_email_outbox (wyzwalacz poniżej), więc żadna ścieżka zapisu nie gubi e-maila. Wysyłkę do Core
-- robi serwer aplikacji poza transakcją, z ponowieniami.

-- AlterEnum: nowe wartości nie są używane w tej migracji jako stałe typu (PostgreSQL pozwala na to dopiero
-- po zatwierdzeniu), dlatego warunki poniżej porównują "kind"::text.
ALTER TYPE "public"."InboxItemKind" ADD VALUE 'DUE_SOON';
ALTER TYPE "public"."InboxItemKind" ADD VALUE 'OVERDUE';

-- CreateEnum
CREATE TYPE "public"."InboxEmailState" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- AlterTable: termin zadania, którego dotyczy przypomnienie (tylko DUE_SOON i OVERDUE).
ALTER TABLE "public"."inbox_items" ADD COLUMN "due_date" DATE;

ALTER TABLE "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_due_date_check" CHECK (
        ("due_date" IS NOT NULL) = ("kind"::text IN ('DUE_SOON', 'OVERDUE'))
    );

-- Jedno przypomnienie danego rodzaju na zadanie, osobę i termin: zmiana terminu daje nowe przypomnienie,
-- a ponowny przebieg zadania w tle nie tworzy duplikatu.
CREATE UNIQUE INDEX "inbox_items_due_reminder_key" ON "public"."inbox_items"(
    "organization_id", "issue_id", "recipient_account_id", "kind", "due_date"
) WHERE "due_date" IS NOT NULL;

-- Klucz złożony dla klucza obcego kolejki (sprawdzanie kluczy obcych omija RLS).
CREATE UNIQUE INDEX "inbox_items_organization_id_id_key" ON "public"."inbox_items"("organization_id", "id");

-- CreateTable
CREATE TABLE "public"."inbox_email_outbox" (
    "inbox_item_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "state" "public"."InboxEmailState" NOT NULL DEFAULT 'PENDING',
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "inbox_email_outbox_pkey" PRIMARY KEY ("inbox_item_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "inbox_email_outbox_organization_id_inbox_item_id_key" ON "public"."inbox_email_outbox"(
    "organization_id", "inbox_item_id"
);
CREATE INDEX "inbox_email_outbox_organization_id_state_next_attempt_at_idx" ON "public"."inbox_email_outbox"(
    "organization_id", "state", "next_attempt_at"
);

-- AddForeignKey
ALTER TABLE "public"."inbox_email_outbox" ADD CONSTRAINT "inbox_email_outbox_organization_id_inbox_item_id_fkey"
    FOREIGN KEY ("organization_id", "inbox_item_id") REFERENCES "public"."inbox_items"("organization_id", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."inbox_email_outbox"
    ADD CONSTRAINT "inbox_email_outbox_attempts_check" CHECK ("attempts" BETWEEN 0 AND 100),
    ADD CONSTRAINT "inbox_email_outbox_last_error_check" CHECK (
        "last_error" IS NULL OR char_length("last_error") BETWEEN 1 AND 100
    ),
    ADD CONSTRAINT "inbox_email_outbox_sent_check" CHECK (("state" = 'SENT') = ("sent_at" IS NOT NULL));

-- Kolejka e-maili: wiersz dla każdego nowego wpisu w skrzynce o rodzaju z kategorią e-mail w Core
-- (przypisanie, wzmianka, komentarz, SLA, terminy). Funkcja działa z prawami wywołującego, więc RLS
-- kolejki pilnuje tej samej firmy co wpis.
CREATE FUNCTION "public"."enqueue_inbox_email"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW."kind"::text IN ('ASSIGNED', 'MENTIONED', 'COMMENTED', 'SLA_WARNING', 'SLA_BREACHED', 'DUE_SOON', 'OVERDUE') THEN
    INSERT INTO "public"."inbox_email_outbox" ("inbox_item_id", "organization_id")
    VALUES (NEW."id", NEW."organization_id")
    ON CONFLICT ("inbox_item_id") DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "inbox_items_enqueue_email"
  AFTER INSERT ON "public"."inbox_items"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."enqueue_inbox_email"();

-- Uprawnienia roli aplikacji.
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."inbox_email_outbox" TO kivo_tasks_app;

-- Izolacja firm (RLS).
ALTER TABLE "public"."inbox_email_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."inbox_email_outbox" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."inbox_email_outbox"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
