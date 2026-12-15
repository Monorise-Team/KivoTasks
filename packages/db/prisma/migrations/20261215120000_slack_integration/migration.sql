-- Migracja etapu 4h-1 KivoTasks (KivoTasks#130, ADR-0114): integracja ze Slackiem. Firma łączy przestrzeń Slack
-- (slack_installations, RLS; token bota i token odświeżania tylko zaszyfrowane AES-256-GCM w aplikacji). Żądania
-- Slacka przychodzą bez sesji, więc firmę znajdujemy po `team_id` w trasie bez RLS (slack_installation_routes, jak
-- trasa instalacji GitHub). Osoba łączy swoje konto Slack z kontem Monorise (slack_user_links), zespół wybiera kanał
-- i zdarzenia (team_slack_channels), a wiadomości czekają w kolejce w bazie (slack_outbox) bez kopii treści zadań.
-- Dziennik zdarzeń Slacka jest bez RLS i bez treści; `event_id` chroni przed powtórzeniem. Zadanie pamięta odnośnik
-- do wiadomości w Slacku, z której powstało (issues.slack_message_url).
-- CreateEnum
CREATE TYPE "public"."SlackNotificationEvent" AS ENUM ('ISSUE_CREATED', 'TRIAGE_CREATED', 'ISSUE_COMPLETED', 'SLA_BREACHED');

-- CreateEnum
CREATE TYPE "public"."SlackChannelPauseReason" AS ENUM ('EXTERNALLY_SHARED', 'CHANNEL_UNAVAILABLE');

-- CreateEnum
CREATE TYPE "public"."SlackOutboxKind" AS ENUM ('CHANNEL_NOTIFICATION', 'THREAD_REPLY', 'LINK_UNFURL');

-- CreateEnum
CREATE TYPE "public"."SlackOutboxState" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "public"."SlackEventResult" AS ENUM ('PROCESSED', 'IGNORED', 'FAILED');

-- AlterTable
ALTER TABLE "public"."issues" ADD COLUMN     "slack_message_url" TEXT;

-- CreateTable
CREATE TABLE "public"."slack_installations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "slack_team_id" TEXT NOT NULL,
    "team_name" TEXT NOT NULL,
    "bot_user_id" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "bot_token_encrypted" TEXT NOT NULL,
    "refresh_token_encrypted" TEXT,
    "bot_token_expires_at" TIMESTAMPTZ(3),
    "link_previews_enabled" BOOLEAN NOT NULL DEFAULT true,
    "connected_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "slack_installations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."slack_installation_routes" (
    "slack_team_id" TEXT NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slack_installation_routes_pkey" PRIMARY KEY ("slack_team_id")
);

-- CreateTable
CREATE TABLE "public"."slack_user_links" (
    "organization_id" UUID NOT NULL,
    "installation_id" UUID NOT NULL,
    "slack_user_id" TEXT NOT NULL,
    "slack_user_name" TEXT NOT NULL,
    "account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slack_user_links_pkey" PRIMARY KEY ("installation_id","slack_user_id")
);

-- CreateTable
CREATE TABLE "public"."team_slack_channels" (
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "installation_id" UUID NOT NULL,
    "channel_id" TEXT NOT NULL,
    "channel_name" TEXT NOT NULL,
    "is_private" BOOLEAN NOT NULL,
    "events" "public"."SlackNotificationEvent"[] NOT NULL,
    "paused_reason" "public"."SlackChannelPauseReason",
    "paused_at" TIMESTAMPTZ(3),
    "updated_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "team_slack_channels_pkey" PRIMARY KEY ("team_id")
);

-- CreateTable
CREATE TABLE "public"."slack_outbox" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "installation_id" UUID NOT NULL,
    "kind" "public"."SlackOutboxKind" NOT NULL,
    "issue_id" UUID NOT NULL,
    "team_id" UUID,
    "event" "public"."SlackNotificationEvent",
    "channel_id" TEXT NOT NULL,
    "message_ts" TEXT,
    "unfurl_id" TEXT,
    "unfurl_source" TEXT,
    "url" TEXT,
    "state" "public"."SlackOutboxState" NOT NULL DEFAULT 'PENDING',
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "slack_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."slack_event_deliveries" (
    "event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "slack_team_id" TEXT,
    "organization_id" UUID,
    "result" "public"."SlackEventResult" NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slack_event_deliveries_pkey" PRIMARY KEY ("event_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "slack_installations_slack_team_id_key" ON "public"."slack_installations"("slack_team_id");

-- CreateIndex
CREATE INDEX "slack_installations_organization_id_created_at_idx" ON "public"."slack_installations"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "slack_installations_organization_id_id_key" ON "public"."slack_installations"("organization_id", "id");

-- CreateIndex
CREATE INDEX "slack_user_links_organization_id_account_id_idx" ON "public"."slack_user_links"("organization_id", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "slack_user_links_installation_id_account_id_key" ON "public"."slack_user_links"("installation_id", "account_id");

-- CreateIndex
CREATE INDEX "team_slack_channels_organization_id_installation_id_idx" ON "public"."team_slack_channels"("organization_id", "installation_id");

-- CreateIndex
CREATE UNIQUE INDEX "team_slack_channels_organization_id_team_id_key" ON "public"."team_slack_channels"("organization_id", "team_id");

-- CreateIndex
CREATE INDEX "slack_outbox_organization_id_state_next_attempt_at_idx" ON "public"."slack_outbox"("organization_id", "state", "next_attempt_at");

-- CreateIndex
CREATE INDEX "slack_outbox_organization_id_installation_id_idx" ON "public"."slack_outbox"("organization_id", "installation_id");

-- CreateIndex
CREATE INDEX "slack_event_deliveries_received_at_idx" ON "public"."slack_event_deliveries"("received_at");

-- AddForeignKey
ALTER TABLE "public"."slack_installation_routes" ADD CONSTRAINT "slack_installation_routes_slack_team_id_fkey" FOREIGN KEY ("slack_team_id") REFERENCES "public"."slack_installations"("slack_team_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."slack_user_links" ADD CONSTRAINT "slack_user_links_organization_id_installation_id_fkey" FOREIGN KEY ("organization_id", "installation_id") REFERENCES "public"."slack_installations"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."team_slack_channels" ADD CONSTRAINT "team_slack_channels_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."team_slack_channels" ADD CONSTRAINT "team_slack_channels_organization_id_installation_id_fkey" FOREIGN KEY ("organization_id", "installation_id") REFERENCES "public"."slack_installations"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."slack_outbox" ADD CONSTRAINT "slack_outbox_organization_id_installation_id_fkey" FOREIGN KEY ("organization_id", "installation_id") REFERENCES "public"."slack_installations"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."slack_outbox" ADD CONSTRAINT "slack_outbox_organization_id_issue_id_fkey" FOREIGN KEY ("organization_id", "issue_id") REFERENCES "public"."issues"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."slack_outbox" ADD CONSTRAINT "slack_outbox_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Ograniczenia danych ze Slacka (dane z zewnątrz, więc limity także w bazie). Identyfikatory Slacka to wielkie
-- litery i cyfry (np. `T0123ABCD`, `U0123ABCD`, `C0123ABCD`).
ALTER TABLE "public"."issues"
    ADD CONSTRAINT "issues_slack_message_url_check" CHECK (
        "slack_message_url" IS NULL OR (
            char_length("slack_message_url") <= 500 AND "slack_message_url" ~ '^https://[A-Za-z0-9.-]+\.slack\.com/'
        )
    );

ALTER TABLE "public"."slack_installations"
    ADD CONSTRAINT "slack_installations_slack_team_id_check" CHECK ("slack_team_id" ~ '^[A-Z0-9]{2,32}$'),
    ADD CONSTRAINT "slack_installations_team_name_check" CHECK (char_length("team_name") BETWEEN 1 AND 200),
    ADD CONSTRAINT "slack_installations_bot_user_id_check" CHECK ("bot_user_id" ~ '^[A-Z0-9]{2,32}$'),
    ADD CONSTRAINT "slack_installations_scopes_check" CHECK (char_length("scopes") BETWEEN 1 AND 2000),
    ADD CONSTRAINT "slack_installations_bot_token_check" CHECK (char_length("bot_token_encrypted") BETWEEN 1 AND 4000),
    ADD CONSTRAINT "slack_installations_refresh_token_check" CHECK (
        "refresh_token_encrypted" IS NULL OR char_length("refresh_token_encrypted") BETWEEN 1 AND 4000
    ),
    ADD CONSTRAINT "slack_installations_rotation_check" CHECK (
        ("refresh_token_encrypted" IS NULL) = ("bot_token_expires_at" IS NULL)
    );

ALTER TABLE "public"."slack_installation_routes"
    ADD CONSTRAINT "slack_installation_routes_slack_team_id_check" CHECK ("slack_team_id" ~ '^[A-Z0-9]{2,32}$');

ALTER TABLE "public"."slack_user_links"
    ADD CONSTRAINT "slack_user_links_slack_user_id_check" CHECK ("slack_user_id" ~ '^[A-Z0-9]{2,32}$'),
    ADD CONSTRAINT "slack_user_links_slack_user_name_check" CHECK (char_length("slack_user_name") BETWEEN 1 AND 100);

ALTER TABLE "public"."team_slack_channels"
    ADD CONSTRAINT "team_slack_channels_channel_id_check" CHECK ("channel_id" ~ '^[A-Z0-9]{2,32}$'),
    ADD CONSTRAINT "team_slack_channels_channel_name_check" CHECK (char_length("channel_name") BETWEEN 1 AND 100),
    ADD CONSTRAINT "team_slack_channels_events_check" CHECK (cardinality("events") BETWEEN 1 AND 4),
    ADD CONSTRAINT "team_slack_channels_paused_check" CHECK (("paused_reason" IS NULL) = ("paused_at" IS NULL));

ALTER TABLE "public"."slack_outbox"
    ADD CONSTRAINT "slack_outbox_channel_id_check" CHECK ("channel_id" ~ '^[A-Z0-9]{2,32}$'),
    ADD CONSTRAINT "slack_outbox_message_ts_check" CHECK ("message_ts" IS NULL OR "message_ts" ~ '^[0-9]{1,20}\.[0-9]{1,10}$'),
    ADD CONSTRAINT "slack_outbox_unfurl_id_check" CHECK ("unfurl_id" IS NULL OR char_length("unfurl_id") BETWEEN 1 AND 200),
    ADD CONSTRAINT "slack_outbox_unfurl_source_check" CHECK (
        "unfurl_source" IS NULL OR "unfurl_source" IN ('composer', 'conversations_history')
    ),
    ADD CONSTRAINT "slack_outbox_url_check" CHECK ("url" IS NULL OR (char_length("url") BETWEEN 1 AND 500 AND "url" ~ '^https?://')),
    ADD CONSTRAINT "slack_outbox_last_error_check" CHECK ("last_error" IS NULL OR char_length("last_error") BETWEEN 1 AND 100),
    ADD CONSTRAINT "slack_outbox_attempts_check" CHECK ("attempts" BETWEEN 0 AND 100),
    ADD CONSTRAINT "slack_outbox_notification_check" CHECK (
        ("kind" = 'CHANNEL_NOTIFICATION') = ("team_id" IS NOT NULL AND "event" IS NOT NULL)
    ),
    ADD CONSTRAINT "slack_outbox_thread_reply_check" CHECK ("kind" <> 'THREAD_REPLY' OR "message_ts" IS NOT NULL),
    ADD CONSTRAINT "slack_outbox_unfurl_check" CHECK ("kind" <> 'LINK_UNFURL' OR ("url" IS NOT NULL AND "message_ts" IS NOT NULL)),
    ADD CONSTRAINT "slack_outbox_sent_check" CHECK (("state" = 'SENT') = ("sent_at" IS NOT NULL));

ALTER TABLE "public"."slack_event_deliveries"
    ADD CONSTRAINT "slack_event_deliveries_event_id_check" CHECK (char_length("event_id") BETWEEN 1 AND 100),
    ADD CONSTRAINT "slack_event_deliveries_event_type_check" CHECK (char_length("event_type") BETWEEN 1 AND 100),
    ADD CONSTRAINT "slack_event_deliveries_slack_team_id_check" CHECK (
        "slack_team_id" IS NULL OR "slack_team_id" ~ '^[A-Z0-9]{2,32}$'
    );

-- Uprawnienia roli aplikacji.
GRANT SELECT, INSERT, UPDATE, DELETE ON
    "public"."slack_installations",
    "public"."slack_installation_routes",
    "public"."slack_user_links",
    "public"."team_slack_channels",
    "public"."slack_outbox",
    "public"."slack_event_deliveries"
TO kivo_tasks_app;

-- Izolacja firm (RLS). Trasa przestrzeni i dziennik zdarzeń są bez RLS: czytają je adresy Slacka przed ustaleniem firmy.
ALTER TABLE "public"."slack_installations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."slack_installations" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."slack_installations"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."slack_user_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."slack_user_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."slack_user_links"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."team_slack_channels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."team_slack_channels" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."team_slack_channels"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."slack_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."slack_outbox" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."slack_outbox"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
