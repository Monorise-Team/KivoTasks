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

CREATE FUNCTION "public"."is_company_removal"("target_organization_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE(
      current_setting('app.company_removal', true) = 'on'
      AND "target_organization_id" = "public"."current_organization_id"()
      AND EXISTS (
        SELECT 1 FROM "public"."company_removals" r WHERE r."organization_id" = "target_organization_id"
      ), false) $$;

-- Każda polityka zaczyna się od warunku firmy, tak jak `organization_isolation`. Dzięki temu baza wyciąga go przed OR
-- i dalej używa indeksów po "organization_id". Bez tego zwykły odczyt przeglądałby wiersze wszystkich firm.
-- Ustawienie transakcji jest sprawdzane przed funkcją, bo jest tanie: w zwykłych zapytaniach funkcja się nie wykonuje.
-- `organization_isolation` działa FOR ALL, więc samo ustawienie firmy pozwalałoby w tym trybie czytać i usuwać bez
-- znacznika oraz dodawać i zmieniać wiersze. Przed tym chronią polityki restrykcyjne company_removal_guard_*.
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
         USING ("organization_id" = "public"."current_organization_id"()
           AND current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_delete ON "public".%I FOR DELETE
         USING ("organization_id" = "public"."current_organization_id"()
           AND current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_guard_select ON "public".%I AS RESTRICTIVE FOR SELECT
         USING (current_setting(''app.company_removal'', true) IS DISTINCT FROM ''on''
           OR "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_guard_delete ON "public".%I AS RESTRICTIVE FOR DELETE
         USING (current_setting(''app.company_removal'', true) IS DISTINCT FROM ''on''
           OR "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_guard_insert ON "public".%I AS RESTRICTIVE FOR INSERT
         WITH CHECK (current_setting(''app.company_removal'', true) IS DISTINCT FROM ''on'')', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_guard_update ON "public".%I AS RESTRICTIVE FOR UPDATE
         USING (current_setting(''app.company_removal'', true) IS DISTINCT FROM ''on'')
         WITH CHECK (current_setting(''app.company_removal'', true) IS DISTINCT FROM ''on'')', "name");
  END LOOP;
END;
$$;

-- Do tej pory rola aplikacji nie mogła usuwać zdarzeń. Teraz pozwala na to tylko tryb usuwania firmy.
GRANT DELETE ON "public"."outbox_events" TO kivo_tasks_app;
CREATE POLICY "company_removal_only_delete" ON "public"."outbox_events" AS RESTRICTIVE FOR DELETE
  USING ("public"."is_company_removal"("organization_id"));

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
