# Baza danych KivoTasks

KivoTasks korzysta z bazy PostgreSQL 17 i Prisma 7 w paczce `packages/db` (`@kivotasks/db`, ADR-0096). Lokalnie baza działa w Dockerze na porcie `5436` (kontener `kivo-tasks-database`), żeby nie kolidować z Core (`5433`), AvenMail (`5434`) i TimoTime (`5435`).

## Role i bazy (`docker/postgres-init.sql`)

- **`kivo_tasks_owner`**: właściciel baz `kivo_tasks` oraz `kivo_tasks_test`, uruchamia migracje (`packages/db/.env`, `pnpm db:migrate`).
- **`kivo_tasks_app`**: rola aplikacji (`apps/web/.env.local`), nie jest właścicielem tabel, nie ma `SUPERUSER` ani `BYPASSRLS`. Ma `USAGE` na schematach `public` i `auth` oraz `SELECT, INSERT, UPDATE, DELETE` na tabelach (z wyłączeniem `public._prisma_migrations`, na której uprawnienia są cofnięte).

## Tabele i migracje (`packages/db/prisma/schema.prisma`)

### Migracja początkowa (`20261126200000_init`)

| Tabela               | Schemat  | RLS | Przeznaczenie                                                                                                                                |
| -------------------- | -------- | --- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions`           | `auth`   | Nie | Zaszyfrowane sesje przeglądarki (BFF, `@monorise-team/auth`). Serwer szuka ich po skrócie identyfikatora z ciasteczka przed poznaniem firmy. |
| `event_feed_cursors` | `public` | Nie | Ostatni przetworzony numer `sequence` dla kanału zdarzeń Core (`id = "core"`). Bez danych firmowych.                                         |
| `processed_events`   | `public` | Nie | Deduplikacja zdarzeń `(consumer, event_id)` dla odbiorcy `@monorise-team/events`. Bez danych firmowych.                                      |

### Migracja domeny zadań etapu 1a (`20261126210000_issues_domain`)

Definiuje typy wyliczeniowe `WorkflowStateCategory` (`BACKLOG`, `UNSTARTED`, `STARTED`, `COMPLETED`, `CANCELED`) i `IssueRelationType` (`BLOCKS`, `RELATED`, `DUPLICATE`) oraz sześć tabel domenowych z wymuszonym RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`):

| Tabela            | Schemat  | RLS | Przeznaczenie i najważniejsze ograniczenia                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | -------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `teams`           | `public` | Tak | Zespół oparty na jednostce Core (`id` = UUID jednostki Core), unikalny klucz `key` (`^[A-Z]{2,5}$`) w firmie, buforowana `name`, licznik `next_issue_number` (domyślnie `1`) inkrementowany atomowo.                                                                                                                                                                                                                                                                                                                              |
| `workflow_states` | `public` | Tak | Statusy obiegu zespołu (`name` 1–40, `category`, `color`, `position`, `archived_at`). Nowy zespół otrzymuje 6 domyślnych statusów.                                                                                                                                                                                                                                                                                                                                                                                                |
| `labels`          | `public` | Tak | Etykiety zespołu (`name` 1–40, `color`, `archived_at`). Częściowy indeks unikalny `(team_id, lower(name)) WHERE archived_at IS NULL` pilnuje unikalności bez rozróżniania wielkości liter.                                                                                                                                                                                                                                                                                                                                        |
| `issues`          | `public` | Tak | Zadania zespołu (`id` UUID v7, unikalny `(team_id, number)`, `title` 1–255, `description` do 50 000, `priority` 0–4, `due_date`, `estimate` 0–100, `parent_id`, `sort_order`, `started_at`/`completed_at`/`canceled_at`, miękkie usuwanie `deleted_at`). Zawiera generowaną kolumnę `search_vector` (`tsvector`, konfiguracja `'simple'`, tytuł waga `A`, opis waga `B`, interpunkcja ASCII zamieniona na spacje, żeby „MAG-2” dało słowa `mag` i `2` jak w zapytaniu) z indeksem GIN oraz indeksy pod filtry i sortowanie listy. |
| `issue_labels`    | `public` | Tak | Powiązania M:N zadań z etykietami tego samego zespołu (`PRIMARY KEY (issue_id, label_id)`, kolumna `team_id`, żeby klucz obcy wymuszał ten sam zespół).                                                                                                                                                                                                                                                                                                                                                                           |
| `issue_relations` | `public` | Tak | Relacje między zadaniami w obrębie firmy (`BLOCKS`, `RELATED`, `DUPLICATE`), zakaz autorelacji (`issue_id <> related_issue_id`) i unikalność `(issue_id, related_issue_id, type)`; `RELATED` jest symetryczne, więc osobny indeks unikalny na parze `(LEAST, GREATEST)` blokuje odwrotny duplikat.                                                                                                                                                                                                                                |

Atomowe przydzielanie numeru zadania odbywa się w tej samej transakcji `withUser` przez `UPDATE "public"."teams" SET "next_issue_number" = "next_issue_number" + 1 ... RETURNING ("next_issue_number" - 1) AS "number"`, co eliminuje kolizje i luki przy równoległych żądaniach.

Klucze obce są złożone i zawsze zawierają `organization_id` (sprawdzanie klucza obcego omija RLS, więc jednokolumnowy klucz pozwoliłby wierszowi jednej firmy wskazać wiersz innej). Status, rodzic i etykiety zadania mają też `team_id`, więc baza sama pilnuje, że należą do zespołu zadania. Rodzic ma `ON DELETE RESTRICT`, bo zadania usuwamy tylko miękko.

Blokady przeciw wyścigom (READ COMMITTED):

- Aktualizacja zadania (`updateIssue`) bierze blokadę wiersza `FOR UPDATE OF i` na aktywnym zadaniu przed odczytem stanu „przed” (przy zmianie rodzica poprzedzoną blokadą `issue_hierarchy:<teamId>` w tej samej kolejności co `softDeleteIssue`), dzięki czemu równoległe aktualizacje nie tworzą duplikatów zdarzeń historii, wpisów `ASSIGNED`, e-maili ani konfliktów `issue_labels`, a równolegle usunięte zadanie zwraca `404`.
- Przypisanie statusu lub etykiet (`createIssue`, `updateIssue`) czyta ich wiersze `FOR SHARE` z `archived_at IS NULL`; archiwizacja (`deleteWorkflowState`, `deleteLabel`) bierze `FOR UPDATE` i dopiero potem liczy zadania. Sam klucz obcy bierze tylko `FOR KEY SHARE`, które nie koliduje ze zmianą `archived_at`.
- Zmiany hierarchii (nowe podzadanie, zmiana rodzica, miękkie usunięcie) biorą blokadę doradczą zespołu `issue_hierarchy:<teamId>`; usunięcie zadania odpina jego podzadania (`parent_id = NULL`).
- Nowa relacja blokuje oba zadania `FOR SHARE` w swojej transakcji i zwraca `404`, gdy któreś usunięto w międzyczasie.
- Kolumna `search_vector` zamienia interpunkcję ASCII na spacje, więc dzieli tekst tak samo jak zapytanie (tylko litery i cyfry).

### Migracja współpracy etapu 2a (`20261127050000_collaboration`)

Definiuje typy wyliczeniowe `IssueEventType` (`CREATED`, `TITLE_CHANGED`, `DESCRIPTION_CHANGED`, `STATE_CHANGED`, `PRIORITY_CHANGED`, `ASSIGNEE_CHANGED`, `LABELS_CHANGED`, `DUE_DATE_CHANGED`, `ESTIMATE_CHANGED`, `PARENT_CHANGED`, `RELATION_ADDED`, `RELATION_REMOVED`, `DELETED`) i `InboxItemKind` (`ASSIGNED`, `MENTIONED`, `COMMENTED`) oraz sześć tabel domenowych z wymuszonym RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`), uprawnieniami dla `kivo_tasks_app` i złożonymi kluczami obcymi. Na końcu migracji znajduje się idempotentny backfill `issue_subscribers` dla istniejących aktywnych zadań (twórca i bieżąca osoba przypisana, z pominięciem `deleted_at IS NOT NULL`), osłonięty tymczasowym `NO FORCE ROW LEVEL SECURITY` / `FORCE ROW LEVEL SECURITY` na `issues` i `issue_subscribers`:

| Tabela              | Schemat  | RLS | Przeznaczenie i najważniejsze ograniczenia                                                                                                                                                                                                                                                                      |
| ------------------- | -------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issue_comments`    | `public` | Tak | Komentarze Markdown (`id` UUID v7, `body` 1–10 000 znaków, `edited_at`, miękkie usuwanie `deleted_at`). Złożony FK `(organization_id, team_id, issue_id) -> issues(organization_id, team_id, id)` blokuje odwołania między firmami i między zespołami.                                                          |
| `comment_mentions`  | `public` | Tak | Zweryfikowane wzmianki członków zespołu w komentarzach (`PRIMARY KEY (comment_id, account_id)`). Złożony FK `(organization_id, comment_id) -> issue_comments(organization_id, id)`.                                                                                                                             |
| `comment_reactions` | `public` | Tak | Reakcje emoji na komentarzach (`id` UUID v7, `CHECK (emoji IN ('👍', '❤️', '🎉', '😄', '👀', '🚀'))`, unikalne `(comment_id, account_id, emoji)`). Złożony FK `(organization_id, comment_id) -> issue_comments(organization_id, id)`.                                                                           |
| `issue_events`      | `public` | Tak | Historia zmian zadania (`id` UUID v7, `type`, małe obiekty JSONB `before`/`after` — nigdy pełne treści opisu, jedynie flaga `hasDescription`). Złożony FK `(organization_id, team_id, issue_id) -> issues(organization_id, team_id, id)`. Zapisywane w tej samej transakcji.                                    |
| `issue_subscribers` | `public` | Tak | Obserwujący zadanie (`PRIMARY KEY (issue_id, account_id)`). Złożony FK `(organization_id, issue_id) -> issues(organization_id, id)`. Automatycznie dodawani: twórca, osoba przypisana, komentujący i wspomniani.                                                                                                |
| `inbox_items`       | `public` | Tak | Wpisy skrzynki powiadomień (`id` UUID v7, `kind`, `recipient_account_id <> actor_account_id`, `comment_id` opcjonalny, `read_at`, `archived_at`). Złożone FK `(organization_id, issue_id)` i `(organization_id, issue_id, comment_id)` oraz indeksy częściowe dla nieprzeczytanych i aktywnych wpisów odbiorcy. |

### Migracja załączników etapu 2b (`20261127130000_attachments`)

Rozszerza `IssueEventType` o `ATTACHMENT_ADDED` i `ATTACHMENT_REMOVED` oraz dodaje tabelę `issue_attachments` z wymuszonym RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) i uprawnieniami dla roli `kivo_tasks_app`:

| Tabela              | Schemat  | RLS | Przeznaczenie i najważniejsze ograniczenia                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | -------- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issue_attachments` | `public` | Tak | Metadane załączników do zadań (`id` UUID v7, `file_name` 1–255 znaków, `content_type` ograniczony CHECK do `image/png`, `image/jpeg`, `image/gif`, `image/webp` lub `application/octet-stream`, `size_bytes > 0`, `sha256` 64 małe znaki hex, unikalny `storage_key`, miękkie usuwanie `deleted_at`). Złożony FK `(organization_id, team_id, issue_id) -> issues(organization_id, team_id, id)` i indeks częściowy `issue_attachments_active_usage_idx` na `(organization_id) INCLUDE (size_bytes) WHERE deleted_at IS NULL`. |

Limit miejsca firmy pilnowany jest atomowo w transakcji `withUser` przez:

1. blokadę wiersza zadania `FOR UPDATE OF i` (gwarantuje, że zadanie nadal istnieje i nie jest usunięte),
2. transakcyjną blokadę doradczą firmy `pg_advisory_xact_lock(hashtextextended('kivotasks:storage:' || organization_id, 0))`,
3. sumę `SUM(size_bytes) WHERE deleted_at IS NULL` dla firmy (korzystającą z indeksu częściowego `issue_attachments_active_usage_idx`); przekroczenie przydziału z Core (limit firmy minus pliki innych aplikacji, ADR-0121; bez odpowiedzi Core nie ma sprawdzenia) przerywa transakcję błędem `409 STORAGE_QUOTA_EXCEEDED`, a serwer usuwa zapisany obiekt z S3 best-effort.

Kolejność blokad dla załączników to wszędzie **`issues` → `issue_attachments`**:

- `softDeleteIssue`: po blokadzie hierarchii `issue_hierarchy:<teamId>` i miękkim usunięciu wiersza w `issues` miękko usuwa aktywne załączniki tego zadania (`UPDATE "public"."issue_attachments" SET "deleted_at" = ... WHERE "issue_id" = ... AND "deleted_at" IS NULL RETURNING "storage_key"`), zwalniając miejsce firmy w tej samej transakcji i zwracając klucze S3 do usunięcia best-effort po zatwierdzeniu (odpięte podzadania nie są usuwane, więc ich załączniki pozostają aktywne).
- `softDeleteIssueAttachment`: najpierw blokuje wiersz zadania nadrzędnego `FOR UPDATE OF i` (jak `createIssueAttachment`), a dopiero potem aktualizuje wiersz w `issue_attachments` i zapisuje `ATTACHMENT_REMOVED` w `issue_events`, dzięki czemu nie dochodzi do zakleszczeń z `softDeleteIssue` ani blokadą `FOR KEY SHARE` klucza obcego.

### Migracja nieobecności integracji K-05 (`20261203090000_employee_absences`)

Dodaje tabelę `employee_absences` z wymuszonym RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) i uprawnieniami dla roli `kivo_tasks_app`:

| Tabela              | Schemat  | RLS | Przeznaczenie i najważniejsze ograniczenia                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | -------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `employee_absences` | `public` | Tak | Nieobecności pracowników zsynchronizowane z HiraHR (`PRIMARY KEY (organization_id, resource_id)`, `employee_id` z Core, `start_date` i `end_date` włącznie z `CHECK (end_date >= start_date)`, `resource_version >= 0`, `cancelled_at` jako tombstone anulowania). Nigdy nie przechowuje rodzaju nieobecności. Indeks częściowy `employee_absences_active_employee_idx` przyspiesza odczyt aktywnych wpisów. |

Odbiorca kanału zdarzeń Core ustawia lokalny kontekst firmy transakcji przez `setTransactionOrganization(tx, organizationId)` z `@kivotasks/db` (ta sama transakcja co `processed_events`) i zapisuje zdarzenia `hirahr.absence.approved` / `hirahr.absence.cancelled` atomowym `INSERT ... ON CONFLICT (organization_id, resource_id) DO UPDATE ... WHERE employee_absences.resource_version < EXCLUDED.resource_version`, dzięki czemu opóźnione starsze zdarzenie nigdy nie przywraca anulowanej nieobecności.

### Migracja projektów etapu 3a (`20261206120000_projects`)

Definiuje typy wyliczeniowe `ProjectStatus` (`BACKLOG`, `PLANNED`, `STARTED`, `PAUSED`, `COMPLETED`, `CANCELED`) i `ProjectHealth` (`ON_TRACK`, `AT_RISK`, `OFF_TRACK`), rozszerza `IssueEventType` o `PROJECT_CHANGED` i `MILESTONE_CHANGED`, dodaje kolumny `issues.project_id` i `issues.project_milestone_id` (z ograniczeniem `issues_milestone_requires_project_check` wymagającym `project_id`, gdy ustawiony jest kamień milowy) oraz pięć tabel domenowych z wymuszonym RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) i uprawnieniami dla roli `kivo_tasks_app`:

| Tabela               | Schemat  | RLS | Przeznaczenie i najważniejsze ograniczenia                                                                                                                                                                                                   |
| -------------------- | -------- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects`           | `public` | Tak | Projekty ponad zespołami (`id` UUID v7, `name` 1–80, `description` do 10 000, `color` 1–20, `status`, `lead_account_id`, `start_date`/`target_date` z `projects_dates_order_check`, `sort_order`, znaczniki statusów i `archived_at`).       |
| `project_teams`      | `public` | Tak | Zespoły należące do projektu (`PRIMARY KEY (project_id, team_id)`). Złożone FK `(organization_id, project_id)` (`ON DELETE CASCADE`) oraz `(organization_id, team_id)` (`ON DELETE RESTRICT`).                                               |
| `project_members`    | `public` | Tak | Członkowie projektu (`PRIMARY KEY (project_id, account_id)`), w tym automatycznie dopisywana osoba prowadząca. Złożony FK `(organization_id, project_id)` (`ON DELETE CASCADE`).                                                             |
| `project_milestones` | `public` | Tak | Kamienie milowe projektu (`id` UUID v7, `name` 1–80, `description` do 2 000, `target_date`, `sort_order`). Unikalny indeks `(organization_id, project_id, id)` pod złożony klucz obcy z tabeli `issues`.                                     |
| `project_updates`    | `public` | Tak | Aktualizacje statusu projektu (`id` UUID v7, `author_account_id`, `health`, `body` 1–10 000, `edited_at`, miękkie usuwanie `deleted_at`). Indeks `(organization_id, project_id, created_at, id)` pod stronicowanie kursorowe od najnowszych. |

Złożony klucz obcy w `issues` (`(organization_id, project_id, project_milestone_id) -> project_milestones(organization_id, project_id, id)` z `ON DELETE RESTRICT`) pilnuje na poziomie bazy, że kamień milowy należy do tego samego projektu i tej samej firmy co zadanie. Usunięcie kamienia (`deleteProjectMilestone`) najpierw blokuje objęte zadania w stałej kolejności po `id` (`FOR NO KEY UPDATE`), zeruje `project_milestone_id` zarówno w aktywnych, jak i miękko usuniętych zadaniach (zapisując `MILESTONE_CHANGED` z `{ id, name, projectId }` dla aktywnych), a dopiero potem usuwa wiersz kamienia.

Blokady przeciw wyścigom dla projektów (`project_issues:<projectId>`):

- `createIssue` i `updateIssue` (przy faktycznej zmianie projektu lub kamienia milowego) biorą współdzieloną blokadę doradczą `lockProjectIssues(tx, projectId, "SHARE")` przed `FOR UPDATE OF i` (w kolejności `issue_hierarchy` → `project_issues` → `issues`). Jeśli równoległa transakcja zmieni `project_id` albo pozbawi żądanie wymaganej blokady między odczytem wstępnym a `FOR UPDATE OF i`, `updateIssue` przerywa z `409 CONFLICT`.
- Archiwizacja projektu, zmiana zespołów projektu (`updateProject`) oraz usuwanie kamienia milowego (`deleteProjectMilestone`) biorą wyłączną blokadę `lockProjectIssues(tx, projectId, "EXCLUSIVE")` przed blokadą wiersza projektu, co serializuje je z przypisywaniem zadań.
- Każda mutacja projektu, członków, kamieni i aktualizacji w `projects-store-prisma.ts` weryfikuje widoczność, uprawnienia, stan archiwizacji (i spójność zbioru zespołów z katalogiem Core) wewnątrz transakcji `withUser` po zablokowaniu wiersza projektu (`FOR UPDATE` lub `FOR SHARE`).

### Migracja archiwum zadań etapu 4b-1 (`20261208160000_issue_archive`)

Rozszerza `IssueEventType` o `ARCHIVED` i `UNARCHIVED`, dodaje w `teams` kolumny `auto_archive_months` (`SMALLINT NOT NULL DEFAULT 6`, CHECK `IN (1, 3, 6, 9, 12)`) i `auto_close_months` (`SMALLINT`, `NULL` albo te same wartości), w `issues` kolumnę `archived_at` z indeksem `(organization_id, team_id, archived_at)` oraz indeks częściowy `issues_auto_archive_candidates_idx` na `(team_id, COALESCE(completed_at, canceled_at))` dla zadań zamkniętych albo anulowanych spoza archiwum (spoza schematu Prisma).

| Tabela               | Schemat  | RLS | Przeznaczenie                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | -------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `team_organizations` | `public` | Nie | Identyfikatory firm, które mają zespoły (jak `cycle_organizations`, bez danych firmowych). Wpis dodaje `createTeamWithDefaultStates`; migracja uzupełnia ją z istniejących zespołów (z chwilowym `NO FORCE RLS`). Zadanie w tle archiwum bierze z niej listę firm, a pracę wykonuje pod RLS danej firmy. `hirahr_resend_before` i `fynrafinance_resend_before` zlecają ponowną wysyłkę [projektów i czasu na projektach](project-events.md) (K-19). |

### Migracja terminów SLA etapu 4e-1 (`20261210120000_issue_sla`)

Dodaje enum `SlaDurationUnit` (`HOURS`, `BUSINESS_DAYS`), rozszerza `InboxItemKind` o `SLA_WARNING` i `SLA_BREACHED`, zdejmuje `NOT NULL` z `inbox_items.actor_account_id` (wpisy systemowe SLA nie mają osoby wykonującej; CHECK `recipient_account_id <> actor_account_id` przepuszcza `NULL`) i dodaje w `issues` kolumny `sla_started_at`, `sla_due_at`, `sla_warned_at`, `sla_breached_at` (CHECK: start i termin razem, termin po starcie, znaczniki tylko przy terminie) z indeksem częściowym `issues_sla_open_idx` na `(organization_id, sla_due_at)` dla zadań z terminem bez przekroczenia, spoza archiwum i kosza.

| Tabela           | Schemat  | RLS | Przeznaczenie                                                                                                                                                                                                                                                                    |
| ---------------- | -------- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `team_sla_rules` | `public` | Tak | Reguły SLA zespołu: klucz `(team_id, priority)`, `priority` 1-4, `unit`, `amount` (CHECK: 1-720 godzin albo 1-60 dni roboczych); klucz obcy `(organization_id, team_id)` do `teams` z `ON DELETE CASCADE`. Zapis zastępuje wszystkie reguły zespołu pod blokadą wiersza zespołu. |

### Migracja integracji z GitHubem etapu 4g-1 (`20261214090000_github_integration`)

Rozszerza `IssueEventType` o `PULL_REQUEST_LINKED` i `PULL_REQUEST_UNLINKED`, dodaje typy wyliczeniowe `GithubAccountType`, `GithubRepositorySelection`, `GithubPullRequestState`, `GithubLinkKind`, `GithubLinkSource`, `GithubAutomationEvent`, `GithubDeliveryResult` oraz siedem tabel (pięć z wymuszonym RLS i dwie bez RLS czytane przez webhook przed poznaniem firmy):

| Tabela                       | Schemat  | RLS | Przeznaczenie                                                                                                                                                                  |
| ---------------------------- | -------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `github_installations`       | `public` | Tak | Instalacje aplikacji GitHub połączone z firmą (`github_installation_id` unikalne, `account_login`, `account_type`, `repository_selection`, `suspended_at`).                    |
| `github_installation_routes` | `public` | Nie | Mapa `github_installation_id -> organization_id` czytana przez webhook przed ustawieniem kontekstu RLS firmy (z `ON DELETE CASCADE` do `github_installations`).                |
| `github_repositories`        | `public` | Tak | Repozytoria dostępne w instalacji (`(installation_id, github_repository_id)` unikalne, odświeżana pełna nazwa `full_name`).                                                    |
| `github_pull_requests`       | `public` | Tak | Pull requesty z połączonych repozytoriów bez treści opisu, kodu i komentarzy (`github_updated_at` chroni przed starszymi zdarzeniami; CHECK `state = 'MERGED'` ⇔ `merged_at`). |
| `issue_pull_requests`        | `public` | Tak | Powiązania zadań z pull requestami (`PRIMARY KEY (issue_id, pull_request_id)`, `kind`, `source`; CHECK `source = 'MANUAL'` ⇔ `created_by_account_id`).                         |
| `team_github_automations`    | `public` | Tak | Reguły automatycznych statusów zespołu (`PRIMARY KEY (team_id, event)`, `state_id` `NULL` oznacza brak zmiany, brak wiersza oznacza regułę domyślną).                          |
| `github_webhook_deliveries`  | `public` | Nie | Dziennik dostarczeń `X-GitHub-Delivery` bez treści żądania (`PROCESSED`, `IGNORED`, `FAILED`); chroni przed powtórnym przetwarzaniem i pozwala ponowić dostarczenie `FAILED`.  |

### Migracja integracji ze Slackiem etapu 4h-1 (`20261215120000_slack_integration`)

Dodaje kolumnę `issues.slack_message_url` (źródło zadania utworzonego ze Slacka; CHECK: adres `https://….slack.com/`, najwyżej 500 znaków), typy wyliczeniowe `SlackNotificationEvent`, `SlackChannelPauseReason`, `SlackOutboxKind`, `SlackOutboxState`, `SlackEventResult` oraz sześć tabel (cztery z wymuszonym RLS i dwie bez RLS czytane przez żądania Slacka przed poznaniem firmy, ADR-0114). Identyfikatory Slacka mają CHECK `^[A-Z0-9]{2,32}$`, a tokeny są wyłącznie szyfrogramami AES-256-GCM (`apps/web/src/server/slack-tokens.ts`).

| Tabela                      | Schemat  | RLS | Przeznaczenie                                                                                                                                                                                                |
| --------------------------- | -------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `slack_installations`       | `public` | Tak | Przestrzenie Slacka połączone z firmą (`slack_team_id` unikalne, nazwa, bot, zakresy, szyfrogram tokenu bota i opcjonalnie tokenu odświeżania z datą wygaśnięcia, przełącznik podglądów linków).             |
| `slack_installation_routes` | `public` | Nie | Mapa `slack_team_id -> organization_id` czytana przez żądania Slacka przed ustawieniem kontekstu RLS firmy (z `ON DELETE CASCADE` do `slack_installations`).                                                 |
| `slack_user_links`          | `public` | Tak | Połączenia osoby w Slacku z kontem KivoTasks (`PRIMARY KEY (installation_id, slack_user_id)`, jedno połączenie konta na przestrzeń), potwierdzane przez osobę po zalogowaniu.                                |
| `team_slack_channels`       | `public` | Tak | Kanał powiadomień zespołu (jeden na zespół) z wybranymi zdarzeniami (1–4, bez powtórzeń) i wstrzymaniem (`EXTERNALLY_SHARED`, `CHANNEL_UNAVAILABLE`; CHECK: powód ⇔ data).                                   |
| `slack_outbox`              | `public` | Tak | Kolejka wiadomości do Slacka bez treści (powiadomienie kanału, odpowiedź w wątku, podgląd linku) z próbami, terminem następnej próby i kodem błędu; CHECK spójności pól dla rodzaju oraz `SENT` ⇔ `sent_at`. |
| `slack_event_deliveries`    | `public` | Nie | Dziennik `event_id` zdarzeń Slacka bez treści (wynik, typ, przestrzeń); chroni przed powtórnym przetwarzaniem ponowionych zdarzeń.                                                                           |

Powiadomienia trafiają do `slack_outbox` w tej samej transakcji co zmiana zadania (`insertIssueEvents` i zadanie SLA w tle, `apps/web/src/server/slack-outbox-store.ts`); zadania z importu ich nie dają.

### Czas pracy na zadaniach (K-09, ADR-0115, migracja `20261216120000_task_time`)

| Tabela               | Schemat  | RLS | Przeznaczenie                                                                                                                                                                                                      |
| -------------------- | -------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `issue_time_entries` | `public` | Tak | Wpisy czasu osoby przy zadaniu: konto i pracownik Core z sesji, dzień w strefie firmy, minuty 1–1440, notatka do 500 znaków, źródło `MANUAL` albo `TIMER` (odcinek licznika z początkiem i końcem, najwyżej 24 h). |
| `issue_timers`       | `public` | Tak | Włączony licznik osoby (`PRIMARY KEY (organization_id, account_id)`, najwyżej jeden na osobę) z zadaniem i chwilą włączenia.                                                                                       |
| `outbox_events`      | `public` | Tak | Transakcyjny outbox zdarzeń KivoTasks dla kanału Core (wzór HiraHR): typ z prefiksem `kivotasks.`, niezmienna koperta (wyzwalacz), unikalna wersja zasobu, bez prawa DELETE dla `kivo_tasks_app`.                  |

Wpisy i liczniki mają klucz obcy do zadania z `ON DELETE CASCADE`, ale zadania usuwamy miękko (`deleted_at`), więc usunięcie zadania i cofnięcie importu kasują wpisy i liczniki w serwisie i wysyłają nowe dzienne sumy. Zdarzenie `kivotasks.time_log.daily_total_changed` trafia do `outbox_events` w tej samej transakcji `withUser` co zmiana wpisów. Proces wysyłający działa w `withOutboxWorker(db, fn)`: czyści firmę i osobę, ustawia `app.outbox_worker = 'true'`, a polityki `outbox_worker_select` i `outbox_worker_update` (funkcja `public.is_outbox_worker()`) pozwalają mu tylko odczytać oczekujące zdarzenia wszystkich firm i zapisać wynik wysyłki. Innych tabel domenowych wtedy nie widzi.

### E-maile o wpisach w skrzynce i przypomnienia o terminach (K-14, migracja `20261217120000_inbox_email_notifications`)

| Tabela               | Schemat  | RLS | Przeznaczenie                                                                                                                                                                                                                                     |
| -------------------- | -------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inbox_email_outbox` | `public` | Tak | Kolejka e-maili do powiadomień Core: jeden wiersz na wpis w skrzynce (`inbox_item_id`, klucz obcy z `organization_id` i `ON DELETE CASCADE`), stan `PENDING`/`SENT`/`FAILED`, próby, termin następnej próby, kod błędu; CHECK `SENT` ⇔ `sent_at`. |

Wiersz kolejki dodaje wyzwalacz `inbox_items_enqueue_email` (funkcja `public.enqueue_inbox_email()`, prawa wywołującego, więc pod RLS tej samej firmy) w tej samej transakcji co wpis w skrzynce, dla rodzajów z kategorią e-mail w Core: `ASSIGNED`, `MENTIONED`, `COMMENTED`, `SLA_WARNING`, `SLA_BREACHED`, `DUE_SOON` i `OVERDUE`. Dzięki temu żadna ścieżka zapisu wpisu nie gubi e-maila. Usunięcie wpisu (np. razem z komentarzem) usuwa niewysłany e-mail.

Wpisy `DUE_SOON` i `OVERDUE` mają `inbox_items.due_date` (termin, którego dotyczy przypomnienie; CHECK: termin jest wtedy i tylko wtedy przy tych rodzajach). Unikalny indeks częściowy `inbox_items_due_reminder_key` (firma, zadanie, odbiorca, rodzaj, termin), zapisany tylko w migracji, daje jedno przypomnienie na termin: zmiana terminu daje nowe, a ponowny przebieg zadania w tle nie tworzy duplikatu.

### Podzadania szablonów zadań (etap 4a, K-07, ADR-0123, migracja `20261222180000_issue_template_subtasks`)

Definiuje typ wyliczeniowy `TemplateSubtaskAssignee` (`NONE`, `ACCOUNT`, `PERSON`, `PERSON_MANAGER`) oraz tabelę `issue_template_subtasks` z wymuszonym RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) i uprawnieniami dla `kivo_tasks_app`:

| Tabela                    | Schemat  | RLS | Przeznaczenie i najważniejsze ograniczenia                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------- | -------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issue_template_subtasks` | `public` | Tak | Podzadania szablonu zadania zespołu (`position` `0..49`, unikalne `(template_id, position)`, `title` `1..255`, `description` do `10 000`, `assignee_kind` i `assignee_account_id` z CHECK `(assignee_kind = 'ACCOUNT') = (assignee_account_id IS NOT NULL)`, `due_offset_days` `-60..60` albo `NULL`). Złożony FK `(organization_id, team_id, template_id)` do `issue_templates` z `ON DELETE CASCADE`. |

`PERSON` oznacza osobę, której dotyczy lista (nowy albo odchodzący pracownik), a `PERSON_MANAGER` kierownika działu, do którego trafia osoba; obie wartości działają dopiero przy listach automatycznych (kolejny etap), a przy ręcznym użyciu szablonu oznaczają brak przypisania. `due_offset_days` liczy dni robocze firmy od daty odniesienia (`0` oznacza dokładnie tę datę, nawet w dzień wolny).

Przy tworzeniu zadania z `subtasksTemplateId` (`createIssue`) transakcja bierze blokadę `issue_hierarchy:<teamId>` przed blokadami projektu i cykli, rezerwuje kolejne numery rodzica i podzadań jednym `UPDATE teams.next_issue_number` oraz zapisuje podzadania przez współdzieloną funkcję `insertPlannedSubtasks(tx, ...)` (domyślny status zespołu z ponownym użyciem blokady rodzica, priorytet `0`, ten sam `project_id`, bez etykiet, cyklu, kamienia i SLA, zdarzenia `CREATED`, obserwujący i wpisy `ASSIGNED` w skrzynce).

### Reguły i listy przyjęć i odejść (etap 5a-1, K-07, ADR-0123, migracja `20261223090000_person_lists`)

Definiuje typy wyliczeniowe `PersonListKind` (`COMPANY_JOIN`, `TEAM_JOIN`, `COMPANY_LEAVE`), `PersonListSource` (`CORE`, `HIRAHR`) i `PersonListStatus` (`PENDING`, `CREATED`, `CANCELLED`, `FAILED`) oraz cztery tabele z wymuszonym RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`), uprawnieniami dla `kivo_tasks_app` i złożonymi kluczami obcymi:

| Tabela               | Schemat  | RLS | Przeznaczenie i najważniejsze ograniczenia                                                                                                                                                                                                                                                                                               |
| -------------------- | -------- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `person_list_rules`  | `public` | Tak | Reguła zespołu (`PRIMARY KEY (team_id, kind)`): wskazuje szablon (`(organization_id, team_id, template_id)` do `issue_templates`, `ON DELETE NO ACTION`) oraz `updated_by_account_id`. Brak wiersza oznacza wyłączoną regułę.                                                                                                            |
| `person_employments` | `public` | Tak | Minimalna kopia zatrudnień ogłaszanych przez HiraHR (`PRIMARY KEY (organization_id, resource_id)`, `employee_id`, `start_date`, `last_day`, `start_version`, `end_version`, CHECK `>= 0`). Tylko identyfikatory i daty.                                                                                                                  |
| `person_lists`       | `public` | Tak | Lista przyjęć albo odejść (`template_id` bez klucza obcego jako migawka, `creator_account_id`, `source`, `employment_resource_id`, `occurred_at`, `reference_date`, `status`, `cancel_requested_at`, `issue_id` z `ON DELETE CASCADE`, `planned_title`, `applied_reference_date`, pola pracy w tle `sync_at`, `attempts`, `last_error`). |
| `person_list_items`  | `public` | Tak | Pozycje listy (`PRIMARY KEY (list_id, issue_id)`, `is_parent`, `assignee_kind`, `due_offset_days` `-60..60`, `planned_due_date`, `planned_assignee_account_id`). Złożone FK do `person_lists` i `issues`, oba z `ON DELETE CASCADE`.                                                                                                     |

Częściowe indeksy na `person_lists` (wyłącznie w migracji SQL): unikalny `person_lists_active_employment_key` na `(team_id, kind, employee_id, employment_resource_id)` dla wierszy aktywnych (`status <> 'CANCELLED' AND cancel_requested_at IS NULL AND employment_resource_id IS NOT NULL`) oraz `person_lists_org_sync_at_idx` na `(organization_id, sync_at)` dla `sync_at IS NOT NULL`. Tabele `person_employments`, `person_lists` i `person_list_items` wypełniają handlery kanału zdarzeń (`apps/web/src/server/person-lists-store.ts`, etap 5a-2, bez HTTP w transakcji) oraz zadanie w tle (`apps/web/src/server/person-lists-job.ts`).

W `setTeamPersonListRule` i `deleteIssueTemplate` obowiązuje wspólna kolejność blokad `teams (FOR SHARE)` → `issue_templates` (`FOR SHARE` w zapisie reguły, `FOR UPDATE` przy usuwaniu szablonu), więc równoległe usunięcie szablonu i ustawienie reguły nie mogą się minąć ani zakleszczyć; błąd klucza obcego (`23503` / `P2003`) również mapowany jest na `409 CONFLICT`.

Kolejność blokad dla automatycznych list przyjęć i odejść (etap 5a-2):

- Tworzenie listy (`processPendingList`): `person_lists (FOR UPDATE)` → zwykłe `SELECT` na `teams` i `person_list_rules` (bez `FOR SHARE`, żeby uniknąć zakleszczenia z `UPDATE teams` i usuwaniem szablonu) → kolejność `createIssueInTx` (`workflow_states` → `labels` → `issue_hierarchy` → `project_issues` → `projects` → `kivotasks:cycles` → `cycles` → `teams` → `issues`).
- Aktualizacja daty i późne przypisanie (`processCreatedListSync`): `person_lists (FOR UPDATE)` → `issues (ORDER BY id ASC, FOR UPDATE OF i)`.
- Anulowanie listy (`processCreatedListCancellation`): `person_lists (FOR UPDATE)` → `kivotasks.timer` (posortowane `accountId`) → `workflow_states (FOR SHARE)` → `issues (ORDER BY id ASC, FOR UPDATE OF i)` → `kivotasks.time_day` (wewnątrz `stopTimerInTx`).
- Anonimizacja osoby (`anonymizeEmployeePersonListsInTx`): `person_lists (ORDER BY id ASC, FOR UPDATE)` → `issues (ORDER BY id ASC, FOR UPDATE)`.

## Funkcje pomocnicze RLS i `withUser`

Migracja początkowa definiuje dwie stabilne funkcje SQL odczytujące zmienne lokalne transakcji:

- `public.current_organization_id() RETURNS uuid` (czyta `app.organization_id`),
- `public.current_account_id() RETURNS uuid` (czyta `app.account_id`).

Każda tabela domenowa ma politykę `organization_isolation` z warunkami `USING ("organization_id" = "public"."current_organization_id"())` oraz `WITH CHECK ("organization_id" = "public"."current_organization_id"())`.

Po stronie TypeScript zmienne ustawia wyłącznie `withUser(db, actor, fn)` w `packages/db/src/index.ts`:

- waliduje format UUID w `actor.organizationId` i `actor.accountId` przed otwarciem transakcji,
- uruchamia `SELECT set_config('app.organization_id', ..., true), set_config('app.account_id', ..., true)` wewnątrz `db.$transaction`,
- po zakończeniu transakcji zmienne znikają i nie przeciekają na inne połączenia z puli.

## Zasady dla kolejnych migracji

1. Edytuj `packages/db/prisma/schema.prisma` i wygeneruj nową migrację (`pnpm --filter @kivotasks/db exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`) do nowego katalogu w `packages/db/prisma/migrations/`.
2. Każda tabela z danymi osób albo firm musi dostać w tej samej migracji `ENABLE` + `FORCE ROW LEVEL SECURITY`, polityki `USING` i `WITH CHECK` korzystające z `public.current_organization_id()` oraz uprawnienia dla roli `kivo_tasks_app`.
3. Dodaj testy izolacji w `packages/db/test/rls.test.ts` i `apps/web/test/tenant-isolation.test.ts` (`checkTenantIsolation` z `@monorise-team/testing`).
4. Zmiany w strukturze bazy scalamy dopiero po zgodzie właściciela projektu.

## Testy bazy

- `packages/db/test/rls.test.ts`: sprawdza uprawnienia roli `kivo_tasks_app`, wymuszone RLS (`relrowsecurity` i `relforcerowsecurity`) oraz izolację odczytu i zapisu na wszystkich 19 tabelach domenowych (etap 1a, 2a, 2b, integracja K-05 `employee_absences` oraz etap 3a `projects`, `project_teams`, `project_members`, `project_milestones`, `project_updates`), równoległe atomowe przydzielanie numerów zadań bez kolizji i luk (także po wycofaniu transakcji), złożone klucze obce (w tym odwołania między firmami, między zespołami, między zadaniami oraz przypisanie kamienia innego projektu do zadania), ograniczenia `CHECK` (zestaw emoji, zakaz powiadomienia dla sprawcy, `size_bytes > 0`, `content_type`, `sha256` załączników, zakres dat i `resource_version` w `employee_absences`, `issues_milestone_requires_project_check` oraz `projects_dates_order_check`), indeks pary `RELATED`, tabele techniczne oraz odmowę dostępu do `public._prisma_migrations`.
- `apps/web/test/tenant-isolation.test.ts`: sprawdza separację między firmami na wszystkich 19 tabelach domenowych (etapy 1a, 2a, 2b, K-05 `employee_absences` i etap 3a projektów) przez `checkTenantIsolation` z `@monorise-team/testing` oraz równoległą numerację i blokady archiwizacji statusu przez `prismaIssuesStore`. Testy tras (`issues-api`, `teams-api`, `collaboration-api`, `attachments-api`, `absences-api`, `projects-api`) też działają na tej bazie, bez magazynu w pamięci.
- Oba pliki wymagają działającego PostgreSQL (`pnpm db:up && pnpm db:migrate`); `attachments-api.test.ts` wymaga dodatkowo lokalnego MinIO (`pnpm storage:up`).
