-- Usunięcie danych firmy po końcu umowy (K-26, ADR-0120).
--
-- Core zleca usunięcie, a KivoTasks usuwa wszystkie wiersze i pliki firmy. Baza pilnuje, że:
--   1. usuwać może tylko transakcja w trybie usuwania jednej firmy, dla której jest wpis w "company_removals",
--   2. ten tryb pozwala wyłącznie czytać i usuwać, niczego nie zmienia.

-- Znacznik usuniętej firmy: tylko identyfikatory i data, bez RLS, jak "person_removals". Zostaje na stałe, żeby spóźnione
-- zdarzenie z innej aplikacji nie odtworzyło danych.
CREATE TABLE "public"."company_removals" (
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_removals_pkey" PRIMARY KEY ("organization_id")
);

REVOKE ALL ON "public"."company_removals" FROM kivo_tasks_app;
GRANT SELECT, INSERT ON "public"."company_removals" TO kivo_tasks_app;

-- ── Kontekst transakcji (withCompanyRemoval w @kivotasks/db) ──────────────────────────────────────
-- Polityka `organization_isolation` w KivoTasks sprawdza tylko `app.organization_id` i jest FOR ALL, dlatego tryb
-- usuwania czyści `app.organization_id` i przekazuje firmę w osobnej zmiennej `app.company_removal_organization_id`.
CREATE FUNCTION "public"."is_company_removal"("target_organization_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE(
      current_setting('app.company_removal', true) = 'on'
      AND "target_organization_id" = NULLIF(current_setting('app.company_removal_organization_id', true), '')::uuid
      AND EXISTS (
        SELECT 1 FROM "public"."company_removals" r WHERE r."organization_id" = "target_organization_id"
      ), false) $$;

-- Ustawienie transakcji jest sprawdzane pierwsze, bo jest tanie: w zwykłych zapytaniach funkcja się nie wykonuje.
DO $$
DECLARE
  "name" text;
BEGIN
  FOREACH "name" IN ARRAY ARRAY[
    'teams', 'workflow_states', 'labels', 'issues', 'issue_labels', 'issue_relations',
    'issue_comments', 'comment_mentions', 'comment_reactions', 'issue_events', 'issue_subscribers', 'inbox_items',
    'inbox_email_outbox', 'issue_attachments', 'employee_absences',
    'projects', 'project_teams', 'project_members', 'project_milestones', 'project_updates',
    'cycles', 'saved_views', 'issue_templates', 'issue_template_labels', 'issue_template_subtasks',
    'initiatives', 'initiative_projects', 'team_sla_rules', 'import_batches',
    'github_installations', 'github_repositories', 'github_pull_requests', 'issue_pull_requests',
    'team_github_automations',
    'slack_installations', 'slack_user_links', 'team_slack_channels', 'slack_outbox',
    'issue_time_entries', 'issue_timers', 'outbox_events',
    'person_list_rules', 'person_employments', 'person_lists', 'person_list_items'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY company_removal_select ON "public".%I FOR SELECT
         USING (current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_delete ON "public".%I FOR DELETE
         USING (current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
  END LOOP;
END;
$$;

-- Do tej pory rola aplikacji nie mogła usuwać zdarzeń. Zastępujemy politykę FOR ALL politykami dla SELECT, INSERT
-- i UPDATE, więc zwykły kontekst firmy i proces wysyłający nadal nie mogą usuwać z `outbox_events`: pozwala na to
-- wyłącznie polityka `company_removal_delete`.
DROP POLICY organization_isolation ON "public"."outbox_events";
CREATE POLICY organization_isolation_select ON "public"."outbox_events"
    FOR SELECT
    USING ("organization_id" = "public"."current_organization_id"());
CREATE POLICY organization_isolation_insert ON "public"."outbox_events"
    FOR INSERT
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
CREATE POLICY organization_isolation_update ON "public"."outbox_events"
    FOR UPDATE
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
GRANT DELETE ON "public"."outbox_events" TO kivo_tasks_app;

-- Zlecenia usunięcia danych osób nie mają RLS, więc pilnuje ich wyzwalacz.
GRANT DELETE ON "public"."person_removals" TO kivo_tasks_app;
CREATE FUNCTION "public"."guard_person_removal_delete"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT "public"."is_company_removal"(OLD."organization_id") THEN
    RAISE EXCEPTION 'Zlecenie usunięcia danych osoby znika tylko razem z firmą';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER "person_removals_delete_guard"
  BEFORE DELETE ON "public"."person_removals"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_person_removal_delete"();
