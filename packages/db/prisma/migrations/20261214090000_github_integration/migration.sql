-- Migracja etapu 4g-1 KivoTasks (KivoTasks#116, ADR-0112): integracja z GitHubem. Firma łączy instalację aplikacji
-- GitHub „KivoTasks” (github_installations, RLS); webhook przychodzi bez sesji, więc firmę znajdujemy po numerze
-- instalacji w trasie bez RLS (github_installation_routes, jak team_organizations). Repozytoria i pull requesty
-- (bez opisu, kodu i komentarzy) są powiązane z zadaniami w issue_pull_requests, a zespół ustawia automatyczne statusy
-- w team_github_automations (brak wiersza = ustawienie domyślne). Dziennik dostarczeń webhooków jest bez RLS i bez
-- treści; numer dostarczenia chroni przed powtórzeniem.
-- CreateEnum
CREATE TYPE "public"."GithubAccountType" AS ENUM ('ORGANIZATION', 'USER');

-- CreateEnum
CREATE TYPE "public"."GithubRepositorySelection" AS ENUM ('ALL', 'SELECTED');

-- CreateEnum
CREATE TYPE "public"."GithubPullRequestState" AS ENUM ('DRAFT', 'OPEN', 'MERGED', 'CLOSED');

-- CreateEnum
CREATE TYPE "public"."GithubLinkKind" AS ENUM ('CLOSES', 'REFERENCES');

-- CreateEnum
CREATE TYPE "public"."GithubLinkSource" AS ENUM ('BRANCH', 'TITLE', 'DESCRIPTION', 'MANUAL');

-- CreateEnum
CREATE TYPE "public"."GithubAutomationEvent" AS ENUM ('DRAFT', 'READY', 'MERGED');

-- CreateEnum
CREATE TYPE "public"."GithubDeliveryResult" AS ENUM ('PROCESSED', 'IGNORED', 'FAILED');

-- AlterEnum
ALTER TYPE "public"."IssueEventType" ADD VALUE 'PULL_REQUEST_LINKED';
ALTER TYPE "public"."IssueEventType" ADD VALUE 'PULL_REQUEST_UNLINKED';

-- CreateTable
CREATE TABLE "public"."github_installations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "github_installation_id" BIGINT NOT NULL,
    "account_login" TEXT NOT NULL,
    "account_type" "public"."GithubAccountType" NOT NULL,
    "repository_selection" "public"."GithubRepositorySelection" NOT NULL,
    "connected_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "suspended_at" TIMESTAMPTZ(3),

    CONSTRAINT "github_installations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."github_installation_routes" (
    "github_installation_id" BIGINT NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_installation_routes_pkey" PRIMARY KEY ("github_installation_id")
);

-- CreateTable
CREATE TABLE "public"."github_repositories" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "installation_id" UUID NOT NULL,
    "github_repository_id" BIGINT NOT NULL,
    "full_name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "github_repositories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."github_pull_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "github_pull_request_id" BIGINT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "state" "public"."GithubPullRequestState" NOT NULL,
    "head_branch" TEXT NOT NULL,
    "author_login" TEXT,
    "github_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "merged_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "github_pull_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."issue_pull_requests" (
    "organization_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "pull_request_id" UUID NOT NULL,
    "kind" "public"."GithubLinkKind" NOT NULL,
    "source" "public"."GithubLinkSource" NOT NULL,
    "created_by_account_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_pull_requests_pkey" PRIMARY KEY ("issue_id","pull_request_id")
);

-- CreateTable
CREATE TABLE "public"."team_github_automations" (
    "organization_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "event" "public"."GithubAutomationEvent" NOT NULL,
    "state_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "team_github_automations_pkey" PRIMARY KEY ("team_id","event")
);

-- CreateTable
CREATE TABLE "public"."github_webhook_deliveries" (
    "delivery_id" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "action" TEXT,
    "github_installation_id" BIGINT,
    "organization_id" UUID,
    "result" "public"."GithubDeliveryResult" NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_webhook_deliveries_pkey" PRIMARY KEY ("delivery_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "github_installations_github_installation_id_key" ON "public"."github_installations"("github_installation_id");

-- CreateIndex
CREATE INDEX "github_installations_organization_id_created_at_idx" ON "public"."github_installations"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "github_installations_organization_id_id_key" ON "public"."github_installations"("organization_id", "id");

-- CreateIndex
CREATE INDEX "github_repositories_organization_id_full_name_idx" ON "public"."github_repositories"("organization_id", "full_name");

-- CreateIndex
CREATE UNIQUE INDEX "github_repositories_organization_id_id_key" ON "public"."github_repositories"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "github_repositories_installation_id_github_repository_id_key" ON "public"."github_repositories"("installation_id", "github_repository_id");

-- CreateIndex
CREATE UNIQUE INDEX "github_pull_requests_organization_id_id_key" ON "public"."github_pull_requests"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "github_pull_requests_repository_id_number_key" ON "public"."github_pull_requests"("repository_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "github_pull_requests_organization_id_github_pull_request_id_key" ON "public"."github_pull_requests"("organization_id", "github_pull_request_id");

-- CreateIndex
CREATE INDEX "issue_pull_requests_organization_id_pull_request_id_idx" ON "public"."issue_pull_requests"("organization_id", "pull_request_id");

-- CreateIndex
CREATE INDEX "team_github_automations_organization_id_team_id_idx" ON "public"."team_github_automations"("organization_id", "team_id");

-- CreateIndex
CREATE INDEX "github_webhook_deliveries_received_at_idx" ON "public"."github_webhook_deliveries"("received_at");

-- AddForeignKey
ALTER TABLE "public"."github_installation_routes" ADD CONSTRAINT "github_installation_routes_github_installation_id_fkey" FOREIGN KEY ("github_installation_id") REFERENCES "public"."github_installations"("github_installation_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."github_repositories" ADD CONSTRAINT "github_repositories_organization_id_installation_id_fkey" FOREIGN KEY ("organization_id", "installation_id") REFERENCES "public"."github_installations"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."github_pull_requests" ADD CONSTRAINT "github_pull_requests_organization_id_repository_id_fkey" FOREIGN KEY ("organization_id", "repository_id") REFERENCES "public"."github_repositories"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."issue_pull_requests" ADD CONSTRAINT "issue_pull_requests_organization_id_issue_id_fkey" FOREIGN KEY ("organization_id", "issue_id") REFERENCES "public"."issues"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."issue_pull_requests" ADD CONSTRAINT "issue_pull_requests_organization_id_pull_request_id_fkey" FOREIGN KEY ("organization_id", "pull_request_id") REFERENCES "public"."github_pull_requests"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."team_github_automations" ADD CONSTRAINT "team_github_automations_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "public"."teams"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."team_github_automations" ADD CONSTRAINT "team_github_automations_organization_id_team_id_state_id_fkey" FOREIGN KEY ("organization_id", "team_id", "state_id") REFERENCES "public"."workflow_states"("organization_id", "team_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Ograniczenia danych z GitHuba (dane z zewnątrz, więc limity także w bazie).
ALTER TABLE "public"."github_installations"
    ADD CONSTRAINT "github_installations_github_installation_id_check" CHECK ("github_installation_id" > 0),
    ADD CONSTRAINT "github_installations_account_login_check" CHECK (char_length("account_login") BETWEEN 1 AND 100);

ALTER TABLE "public"."github_installation_routes"
    ADD CONSTRAINT "github_installation_routes_github_installation_id_check" CHECK ("github_installation_id" > 0);

ALTER TABLE "public"."github_repositories"
    ADD CONSTRAINT "github_repositories_github_repository_id_check" CHECK ("github_repository_id" > 0),
    ADD CONSTRAINT "github_repositories_full_name_check" CHECK (
        char_length("full_name") BETWEEN 3 AND 200 AND position('/' IN "full_name") > 1
    );

ALTER TABLE "public"."github_pull_requests"
    ADD CONSTRAINT "github_pull_requests_github_pull_request_id_check" CHECK ("github_pull_request_id" > 0),
    ADD CONSTRAINT "github_pull_requests_number_check" CHECK ("number" > 0),
    ADD CONSTRAINT "github_pull_requests_title_check" CHECK (char_length("title") BETWEEN 1 AND 1000),
    ADD CONSTRAINT "github_pull_requests_url_check" CHECK (char_length("url") BETWEEN 1 AND 500 AND "url" LIKE 'https://%'),
    ADD CONSTRAINT "github_pull_requests_head_branch_check" CHECK (char_length("head_branch") BETWEEN 1 AND 255),
    ADD CONSTRAINT "github_pull_requests_author_login_check" CHECK ("author_login" IS NULL OR char_length("author_login") BETWEEN 1 AND 100),
    ADD CONSTRAINT "github_pull_requests_merged_check" CHECK (("state" = 'MERGED') = ("merged_at" IS NOT NULL));

ALTER TABLE "public"."issue_pull_requests"
    ADD CONSTRAINT "issue_pull_requests_manual_check" CHECK (("source" = 'MANUAL') = ("created_by_account_id" IS NOT NULL));

ALTER TABLE "public"."github_webhook_deliveries"
    ADD CONSTRAINT "github_webhook_deliveries_delivery_id_check" CHECK (char_length("delivery_id") BETWEEN 1 AND 100),
    ADD CONSTRAINT "github_webhook_deliveries_event_check" CHECK (char_length("event") BETWEEN 1 AND 100),
    ADD CONSTRAINT "github_webhook_deliveries_action_check" CHECK ("action" IS NULL OR char_length("action") BETWEEN 1 AND 100);

-- Uprawnienia roli aplikacji.
GRANT SELECT, INSERT, UPDATE, DELETE ON
    "public"."github_installations",
    "public"."github_installation_routes",
    "public"."github_repositories",
    "public"."github_pull_requests",
    "public"."issue_pull_requests",
    "public"."team_github_automations",
    "public"."github_webhook_deliveries"
TO kivo_tasks_app;

-- Izolacja firm (RLS). Trasa instalacji i dziennik dostarczeń są bez RLS: czyta je webhook przed ustaleniem firmy.
ALTER TABLE "public"."github_installations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."github_installations" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."github_installations"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."github_repositories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."github_repositories" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."github_repositories"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."github_pull_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."github_pull_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."github_pull_requests"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."issue_pull_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."issue_pull_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."issue_pull_requests"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."team_github_automations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."team_github_automations" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."team_github_automations"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
