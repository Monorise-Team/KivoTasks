# KivoTasks

Zadania i projekty Monorise w przeglądarce, wzorowane zakresem funkcji na Linear (ADR-0103). KivoTasks działa wyłącznie w przeglądarce, bez aplikacji mobilnej i desktopowej. Logowanie, firmy, zespoły (jednostki organizacyjne w Core) oraz uprawnienia pochodzą z MonoriseCore (`@monorise-team/auth`, `@monorise-team/sdk`), a baza danych działa na PostgreSQL z Prismą i RLS (ADR-0096).

## Adresy i części

| Część                                      | Co                                                                                            | Adres                                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [`apps/web`](apps/web)                     | Next.js: strona produktu i API `/api/v1` oraz pod drugim adresem aplikacja w przeglądarce     | `kivo.monorise.studio` (`kivo.localhost:3500`), `kivotasks.monorise.studio` (`kivotasks.localhost:3500`) |
| [`packages/contracts`](packages/contracts) | typy i schematy API, manifest uprawnień (`definePermissions`) i gotowe role produktu          |                                                                                                          |
| [`packages/client`](packages/client)       | typowany klient API dla przeglądarki                                                          |                                                                                                          |
| [`packages/db`](packages/db)               | baza `kivo_tasks` (PostgreSQL, port 5436): schemat Prisma, migracje, funkcje RLS i `withUser` |                                                                                                          |

## Stan etapów

Pierwsza wersja KivoTasks powstaje w pięciu etapach opisanych w karcie produktu (ADR-0103):

- **Etap 0 (szkielet, gotowy):** układ repozytorium, logowanie przez MonoriseCore (BFF), `GET /api/v1/me` z `capabilities`, rejestracja uprawnień `kivotasks.*` i gotowych ról w Core, sprawdzanie dostępu (`Entitlement` i `AppAccess`), kanał zdarzeń Core (ADR-0100), powłoka aplikacji z paskiem bocznym, paletą `⌘K` i skrótami klawiszowymi z `@monorise-team/ui`, opis OpenAPI 3.1 oraz testy kontraktu i izolacji firm.
- **Etap 1 (zadania, gotowy):**
  - **Etap 1a (model danych i API, gotowy):** zespoły oparte na jednostkach Core z krótkimi kluczami, domyślne i edytowalne statusy obiegu, etykiety zespołów, zadania z atomową numeracją (`KEY-number`), priorytetami, przypisaniem członków zespołu, podzadaniami bez cykli, relacjami (`BLOCKS`/`BLOCKED_BY`, `RELATED`, `DUPLICATE`), stronicowaniem kursorowym, filtrami, sortowaniem i wyszukiwaniem pełnotekstowym (`tsvector` + GIN) z RLS na wszystkich tabelach.
  - **Etap 1b (interfejs, gotowy):** lista zadań zespołu (`/teams/[key]`) i „Moje zadania” (`/my-issues`) z filtrami w URL i stronicowaniem kursorowym, tablica Kanban (`/teams/[key]/board`) z przeciąganiem i menu klawiaturowym „Przenieś do…”, szczegóły zadania (`/issue/[identifier]`) z podzadaniami i relacjami, okno tworzenia zadania, lista i ustawienia zespołów (`/teams`, `/teams/[key]/settings`), paleta `⌘K` z wyszukiwaniem zadań oraz skróty klawiszowe (`c`, `/`, `g i`, `g t`, `g b`, `j`/`k`/`Enter`, `?`).
- **Etap 2 (współpraca):**
  - **Etap 2a (komentarze, historia i skrzynka, gotowy):** komentarze Markdown z `@wzmiankami` członków zespołu (autouzupełnianie klawiaturą, walidacja przez Core Directory) i reakcjami emoji (`👍 ❤️ 🎉 😄 👀 🚀`), automatyczna historia zmian zadania (`issue_events`) połączona chronologicznie z komentarzami, obserwowanie zadań (automatyczne i ręczne) oraz skrzynka powiadomień (`/inbox`, licznik nieprzeczytanych w pasku bocznym, skrót `g n`, wpis „Skrzynka” w `⌘K`).
  - **Etap 2b (załączniki, gotowy):** załączniki plików w zadaniach przechowywane w magazynie zgodnym z S3 (lokalnie MinIO, w produkcji Amazon S3), wysyłane i pobierane wyłącznie przez serwer KivoTasks z rozpoznawaniem typu po zawartości, nagłówkami bezpieczeństwa, limitem pojedynczego pliku (25 MB) i limitem miejsca firmy (1 GB), podglądem obrazów oraz wstawianiem w opisie zadania i komentarzach.
- **Integracja K-05 (nieobecności z HiraHR i dni wolne firmy z Core, ADR-0105, ADR-0107):** KivoTasks odbiera zdarzenia `hirahr.absence.approved` i `hirahr.absence.cancelled` z kanału zdarzeń Core (z zapisem wersji i tombstone w tabeli `employee_absences` z RLS) i wyświetla bieżące oraz nadchodzące (w ciągu 14 dni) nieobecności w neutralnej płciowo formie (bez rodzaju nieobecności) przy wyborze osoby przypisanej i na liście członków zespołu (`/teams/[key]/members`). Ponadto pobiera z Core kalendarz dni wolnych firmy (`GET /api/v1/calendar/days-off?year=RRRR`, buforowany per firma i rok przez 1 godzinę i unieważniany po `organization.calendar.updated`) i oznacza terminy zadań wypadające w polskie święto ustawowe albo dzień wolny firmy na liście, tablicy, karcie zadania oraz w formularzach wyboru terminu.
- **Etap 3 (planowanie):**
  - **Etap 3a (projekty w API, gotowy):** projekty ponad jednym lub wieloma zespołami z osobą prowadzącą, członkami, kamieniami milowymi i aktualizacjami kondycji (`ON_TRACK`, `AT_RISK`, `OFF_TRACK`), automatyczne znaczniki czasu statusów, archiwizacja w trybie tylko do odczytu, postęp projektu i kamieni liczony po wszystkich nieusuniętych zadaniach, przypisywanie projektu i kamienia do zadań z filtrami (`projectId`, `projectMilestoneId`, `none`) i zredagowaną historią (`PROJECT_CHANGED`, `MILESTONE_CHANGED`), 13 tras API w katalogu OpenAPI 3.1 oraz metody `client.projects.*` w `@kivotasks/client`.
  - **Etap 3b (projekty w interfejsie, gotowy):** pozycja „Projekty” w pasku bocznym, skrót `g p` i wpisy w palecie `⌘K` („Nowy projekt”, „Przejdź do projektów”), lista projektów (`/projects`) z filtrami statusu, zespołu i archiwum, okno tworzenia i edycji projektu, strona projektu z zakładkami „Przegląd” (`/projects/[projectId]`: opis Markdown, właściwości edytowane w miejscu, członkowie, kamienie milowe z postępem, aktualizacje kondycji ze stronicowaniem kursorowym, archiwizacja i przywracanie) oraz „Zadania” (`/projects/[projectId]/issues`: lista i tablica pogrupowane według kamieni milowych), pola „Projekt” i „Kamień milowy” w karcie zadania i oknie tworzenia zadania, odznaka projektu na wierszach listy i kartach tablicy oraz filtr projektu na liście zadań zespołu.
  - **Etap 3c (cykle, gotowy):** cykle zespołu o stałej długości (1–8 tygodni) z dniem startu i planem 1–6 cykli naprzód, włączane w ustawieniach zespołu (zakładka „Cykle”). Zadanie należy najwyżej do jednego otwartego cyklu; zadanie w tle (`KIVOTASKS_CYCLES_INTERVAL_MS`, domyślnie co 10 minut) zamyka zakończone cykle, przenosi nieukończone zadania do następnego i dopisuje nowe cykle. W interfejsie: zakładka „Cykle” zespołu (`/teams/[key]/cycles`: bieżący, przyszłe i zamknięte cykle z postępem), strona cyklu z listą i tablicą (`/teams/[key]/cycles/[cycleId]`, `…/board`) oraz zmianą nazwy, pole „Cykl” w karcie i oknie tworzenia zadania, filtr cyklu na liście zespołu, skrót `g c` i polecenie „Bieżący cykl zespołu” w palecie `⌘K`; klawisz `c` na stronie otwartego cyklu tworzy zadanie od razu w tym cyklu.
  - **Etap 3c-3a (triage w API, gotowy):** kolejka zgłoszeń zespołu (`ADR-0108`): ustawienia triage zespołu (`/api/v1/teams/{teamId}/triage-settings`, automatyczny status `TRIAGE` na pierwszej pozycji z blokadą wyłączenia przy oczekujących zgłoszeniach), lista zespołów przyjmujących zgłoszenia (`/api/v1/intake-teams`), zgłaszanie spraw spoza zespołu przez `POST /api/v1/issues` z limitem 30 zgłoszeń na godzinę, wyjątek odczytu i komentowania dla zgłaszającego (`viewerAccess: "REQUESTER"`, zredagowany widok i aktywność, skrzynka powiadomień oraz `GET /api/v1/issues?requester=me`), filtry `triage=true` (od najstarszego) i domyślne wykluczenie kolejki z list, przyjmowanie (`/triage/accept`) i odrzucanie lub oznaczanie duplikatu (`/triage/decline`) z powiadomieniami zgłaszającego oraz pomijanie statusu `TRIAGE` w postępie projektów i cykli.
  - **Etap 3d-1 (zapisane widoki w API, gotowy):** zapisane widoki listy zadań (`/api/v1/views`, `/api/v1/views/{viewId}`, `saved_views` z wymuszonym RLS) przechowujące nazwę, opis, filtry listy (`SavedViewFilters`), układ (`LIST` albo `BOARD`) i sortowanie. Widok osobisty widzi wyłącznie autor, a widok udostępniony zespołowi każda osoba z `issues.read` w zespole (wyniki zawsze liczy `GET /api/v1/issues` z uprawnieniami otwierającej osoby); tworzenie widoku zespołu wymaga `issues.write`, edycja i usunięcie wymagają `viewerCanEdit` (autor z `issues.write` albo `teams.manage`), a zmiana udostępnienia należy tylko do autora. Limity 50 widoków osobistych na osobę i 50 na zespół (`409 CONFLICT`), metody `client.views.*` w `@kivotasks/client` oraz 5 tras w katalogu OpenAPI 3.1.
  - **Etap 3d-2 (zapisane widoki w interfejsie, gotowy):** pozycja „Widoki” w pasku bocznym z listą widoków osobistych (do 10 i link „Wszystkie widoki”), skrót `g v` oraz wpis „Przejdź do widoków” w palecie `⌘K`, strona `/views` z podziałem na „Moje widoki” i „Widoki zespołów”, strona `/views/[viewId]` z układem listy lub tablicy, filtrami w URL, akcjami „Zapisz zmiany” / „Zapisz jako nowy widok”, zmianą nazwy, udostępnianiem zespołowi i cofaniem udostępnienia, przełączaniem układu i usuwaniem widoku, akcja „Zapisz jako widok” na liście zespołu, tablicy zespołu oraz w „Moich zadaniach”, a także pełny pasek filtrów w URL na tablicy zespołu (`/teams/[key]/board`).
  - **Etap 3d-3 (oś czasu projektów, gotowy):** zakładka „Oś czasu” projektów (`/projects/timeline`, przełączana z „Listy” z zachowaniem filtrów statusu, zespołu i archiwum w URL oraz poleceniem „Oś czasu projektów” w palecie `⌘K`), parametr `includeMilestones=true` w `GET /api/v1/projects`, paski projektów w kolorze projektu z ciemniejszym wypełnieniem postępu, romby kamieni milowych z podpowiedziami, skale „Tygodnie” / „Miesiące” / „Kwartały”, pionowa linia i przycisk „Dziś”, sekcja „Bez dat”, okno klawiaturowej edycji dat po kliknięciu paska oraz przeciąganie pasków, krawędzi i kamieni milowych z optymistycznym zapisem i wycofaniem przy błędzie dla osoby prowadzącej i osób z `projects.manage`.
  - **Dalsze kroki etapu 3:** wszystkie zaplanowane części etapu 3 są gotowe; kolejnym krokiem jest etap 4 (przegląd).
- **Etap 4 (przegląd):** mapy drogowe, inicjatywy, statystyki, szablony zadań, SLA, archiwum, import i integracje.
  - **Etap 4a-1 (szablony zadań w API, gotowy):** szablony zadań zespołu (`/api/v1/teams/{teamId}/templates`, `/api/v1/teams/{teamId}/templates/{templateId}`, `issue_templates` i `issue_template_labels` z wymuszonym RLS) z domyślnymi polami nowego zadania (w tym status, priorytet, wycena, osoba przypisana, projekt i etykiety), limit 50 szablonów i unikalność nazwy w zespole (`409 CONFLICT`), zarządzanie przez `teams.manage`, metody `client.issueTemplates.*` w `@kivotasks/client` oraz 5 tras w katalogu OpenAPI 3.1.
  - **Etap 4a-2 (szablony zadań w interfejsie, gotowy):** zakładka „Szablony” w ustawieniach zespołu (`/teams/[key]/settings?tab=templates` z tworzeniem, edycją, usuwaniem dla `teams.manage` i podglądem tylko do odczytu), wybór szablonu i pole szacunku w oknie „Nowe zadanie” z pomijaniem niedostępnych wartości oraz polecenie „Nowe zadanie z szablonu” w palecie `⌘K`.
  - **Etap 4b-1 (archiwum zadań w API, gotowe):** ręczna archiwizacja i przywracanie zadań (`/api/v1/issues/{issueId}/archive`, `…/unarchive`), zadania w archiwum tylko do odczytu (`409 CONFLICT` dla zmian, komentarzy, załączników i relacji), filtr `archived=include|only` na liście zadań, ustawienia archiwum zespołu (`/api/v1/teams/{teamId}/archive-settings`: archiwizacja po 1, 3, 6, 9 albo 12 miesiącach od zamknięcia, domyślnie 6, i opcjonalne anulowanie zadań z backlogu bez zmian) oraz zadanie w tle (`KIVOTASKS_ARCHIVE_INTERVAL_MS`, domyślnie co godzinę) z wpisami systemowymi w historii. Metody `client.issues.archive/unarchive` i `client.teams.getArchiveSettings/updateArchiveSettings` w `@kivotasks/client` oraz 4 nowe trasy w katalogu OpenAPI 3.1.
  - **Etap 4b-2 (archiwum zadań w interfejsie, gotowy):** strona archiwum zespołu (`/teams/[key]/archive`, wyszukiwanie, stronicowanie „Pokaż więcej”, przywracanie oraz wpisy w palecie `⌘K`), zakładka „Archiwum” w ustawieniach zespołu (`/teams/[key]/settings?tab=archive`), akcja „Archiwizuj” i baner z przywracaniem oraz trybem tylko do odczytu w karcie zadania, odznaka „W archiwum” w wierszach listy i wynikach `⌘K` oraz filtr „Pokaż archiwalne” na listach zadań.
  - **Etap 4d-1 (statystyki w API, gotowy):** statystyki zadań z filtrami listy i okresem 4, 12 albo 26 tygodni (`/api/v1/insights`: otwarte według statusu, osoby, priorytetu, etykiety i projektu, utworzone, zamknięte i anulowane tygodniowo w strefie czasowej firmy, czas realizacji i czas od zgłoszenia do zamknięcia jako mediana i 75. percentyl) oraz przebieg cyklu dzień po dniu i projektu tydzień po tygodniu z historii zmian (`/api/v1/cycles/{cycleId}/progress`, `/api/v1/projects/{projectId}/progress`), bez migracji.
  - **Etap 4d-2 (statystyki w interfejsie, gotowy):** zakładka „Statystyki” zespołu (`/teams/[key]/insights`: kafelki otwartych i zamkniętych zadań, czasu realizacji i czasu od zgłoszenia do zamknięcia, wykres utworzonych i zamkniętych tygodniowo, rozkład czasu realizacji, otwarte według statusu, osoby, priorytetu, etykiety i projektu; filtry okresu, osoby i priorytetu w adresie; kliknięcie słupka otwiera listę z tym filtrem) oraz przebieg cyklu dzień po dniu na stronie cyklu i przebieg projektu tydzień po tygodniu w przeglądzie projektu (oś do końca cyklu albo daty docelowej), z wykresami `BarList`, `LineChart` i `StatTile` z `@monorise-team/ui`.
  - **Etap 4e-1 (terminy reakcji SLA w API, gotowy):** reguły SLA zespołu dla priorytetów w godzinach albo dniach roboczych z kalendarzem dni wolnych firmy (`/api/v1/teams/{teamId}/sla-settings`, `team_sla_rules` z wymuszonym RLS), pole `sla` w zadaniach, filtr `sla` i sortowanie `sort=sla` na liście oraz zadanie w tle (`KIVOTASKS_SLA_INTERVAL_MS`, domyślnie co 5 minut) z ostrzeżeniem po 80% czasu i przekroczeniem w skrzynce osoby przypisanej.
  - **Etap 4e-2 (terminy reakcji SLA w interfejsie, gotowy):** zakładka „SLA” w ustawieniach zespołu (`/teams/[key]/settings?tab=sla`: reguła dla każdego priorytetu w godzinach albo dniach roboczych, podgląd tylko do odczytu bez `teams.manage`), czas do terminu SLA na liście, tablicy i karcie zadania (zagrożone na żółto, przekroczone na czerwono, dotrzymane po zamknięciu), filtr „Każde SLA” i sortowanie „Termin SLA” (także w zapisanych widokach) oraz wyróżnione wpisy SLA w skrzynce.
  - **Etap 4f-1 (import z CSV i Jiry w API, gotowy):** import zadań zespołu z plików CSV i eksportu CSV z Jiry (`/api/v1/teams/{teamId}/imports/preview`, `/api/v1/teams/{teamId}/imports`, `/api/v1/imports/{importId}/undo`, `teams.manage`): podgląd dopasowania kolumn, statusów, osób i etykiet, atomowe tworzenie zadań w jednej transakcji bez powiadomień i SLA oraz cofanie całego importu.
  - **Etap 4f-2 (ekrany importu z CSV i Jiry):** zakładka „Import” w ustawieniach zespołu (`/teams/[key]/settings?tab=import`: wczytanie pliku UTF-8 albo Windows-1250, podgląd z dopasowaniem kolumn, statusów, osób i nowych etykiet, tabela wierszy i problemów, uruchomienie importu oraz lista ostatnich importów z cofaniem dla `teams.manage`) i źródło importu w karcie zadania.
  - **Etap 4g-1 (integracja z GitHubem w API, gotowy):** podpisany webhook `POST /api/integrations/github/webhook` (HMAC SHA-256, limit 2 MiB, deduplikacja po `X-GitHub-Delivery`), wykrywanie identyfikatorów zadań (`MAG-12`) z gałęzi, tytułu i opisu, automatyczne przesuwanie statusów wyłącznie do przodu dla powiązań `CLOSES`, trasy `/api/v1/integrations/github*` (`integrations.manage`), `/api/v1/teams/{teamId}/github-automation` (`teams.manage`) oraz ręczne powiązania `/api/v1/issues/{issueId}/pull-requests*` (`issues.write`).
  - **Etap 4g-1 (ekrany integracji z GitHubem):** strona „Integracje” (`/integrations` dla `integrations.manage`: lista instalacji GitHuba i odłączanie), zakładka „GitHub” w ustawieniach zespołu (`/teams/[key]/settings?tab=github`: automatyczne statusy dla szkicu, gotowego i scalonego pull requesta), sekcja „Pull requesty” i przycisk „Kopiuj nazwę gałęzi” w karcie zadania oraz wpisy GitHuba w historii.
  - **Etap 4g-2 (prawdziwa aplikacja GitHub, gotowy):** lokalne zakładanie aplikacji z manifestu (`pnpm github:app`) i przekaźnik webhooków przez `smee.io` (`pnpm github:relay`), przepływ „Połącz z GitHubem” (`POST /api/v1/integrations/github/connect` z podpisanym `state` i ciasteczkiem `HttpOnly` oraz `GET /api/integrations/github/callback` weryfikujący dostęp konta GitHub osoby do instalacji), pobieranie nieznanych pull requestów z GitHuba przy ręcznym łączeniu, best-effort odinstalowywanie aplikacji w GitHubie przy „Odłącz” oraz link „Zarządzaj w GitHubie” i komunikaty powrotu na stronie „Integracje”.
  - **Etap 4h-1 (integracja ze Slackiem bez prawdziwego Slacka, gotowy, ADR-0114):** model danych (`slack_installations`, `slack_user_links`, `team_slack_channels`, kolejka `slack_outbox` z RLS oraz `slack_installation_routes` i `slack_event_deliveries` bez RLS), źródło `slackMessageUrl` zadania, szyfrowanie tokenów AES-256-GCM, sprawdzanie podpisu żądań Slacka, podpisany token „Połącz konto”, dopisywanie powiadomień zespołu do kolejki, warstwa serwera (klient `@slack/web-api` z rotacją tokenów pod blokadą, publiczne trasy `events`, `commands`, `interactions` z oknem Block Kit „Nowe zadanie” i `callback` OAuth, 12 tras `/api/v1` w katalogu OpenAPI 3.1 oraz zadanie w tle `KIVOTASKS_SLACK_OUTBOX_INTERVAL_MS`); dalej podłączenie prawdziwej aplikacji Slack (4h-2).
    - **Etap 4h-1 (ekrany):** sekcja Slacka na stronie „Integracje” (`/integrations`), zakładka „Slack” w ustawieniach zespołu (`/teams/[key]/settings?tab=slack`), osobista strona połączeń `/slack` (z wpisem w palecie `⌘K`) oraz odnośnik „Otwórz wiadomość” na karcie zadania utworzonego ze Slacka.
  - **Etap 4h-2 (prawdziwa aplikacja Slack, gotowy):** lokalne zakładanie testowej aplikacji z manifestu (`pnpm slack:app`, `apps.manifest.create` z tokenem konfiguracyjnym wklejonym na lokalnej stronie), przekaźnik Socket Mode (`pnpm slack:relay`: podpis `v0` lokalnie, te same trasy co na produkcji, odpowiedź wraca do Slacka) z lokalnym adresem HTTPS powrotu z autoryzacji (`SLACK_REDIRECT_URL`) oraz skrót wiadomości „Nowe zadanie w KivoTasks” (Slack dopuszcza do 24 znaków). Sprawdzone w testowej przestrzeni Slack: połączenie przestrzeni i konta, zadania ze skrótu i z `/kivotasks` z odpowiedzią w wątku, powiadomienia o nowym i zakończonym zadaniu, podgląd linku oraz wymiana tokenu.
- **Integracja K-09 i K-10 (czas pracy na zadaniach, ADR-0115):** model danych (`issue_time_entries`, `issue_timers`, `outbox_events` z wymuszonym RLS) oraz API (2b): ręczne wpisy własnego czasu na dziś albo wcześniej w strefie czasowej firmy (najwyżej 24 godziny dziennie na wszystkich zadaniach), licznik przy zadaniu (jeden na osobę, przełączenie zapisuje poprzedni, podział o północy w strefie firmy, bez odcinków krótszych niż minuta) zatrzymywany po 12 godzinach przez zadanie w tle (`KIVOTASKS_TIMER_INTERVAL_MS`, domyślnie co 5 minut) z wpisem `TIMER_AUTO_STOPPED` w skrzynce, sumy projektu i cyklu. Sumę zadania widzi zespół zadania, cudze wpisy tylko osoba z `kivotasks.time.read`, a zapis wymaga `kivotasks.time.log` i `issues.write`; goście projektu i zgłaszający z innych zespołów czasu nie widzą. Dzienne sumy osób (`kivotasks.time_log.daily_total_changed`) trafiają przez transakcyjny outbox do kanału zdarzeń Core dla TimoTime; usunięcie zadania i cofnięcie importu wysyłają nowe sumy, a anonimizacja osoby w Core czyści notatki jej wpisów. Ekrany (2c): sekcja „Czas pracy” na karcie zadania (licznik „Uruchom licznik” i „Zatrzymaj”, ręczne „Dodaj czas” z polem w formie `1:30`, `90` albo `1h 30m` i dniem do dziś, lista wpisów ze zmianą i usuwaniem własnych, cudze wpisy z nazwiskiem tylko z `kivotasks.time.read`), działający licznik w pasku bocznym z odnośnikiem do zadania, polecenia „Uruchom licznik” i „Zatrzymaj licznik” w `⌘K`, suma czasu w nagłówku cyklu i w panelu właściwości projektu (tylko dla zespołów projektu) oraz wyróżniony wpis `TIMER_AUTO_STOPPED` w skrzynce.

## Uruchomienie lokalne

Potrzebne: Node.js 24 (`.nvmrc`), pnpm 11, Docker (lokalna baza PostgreSQL i magazyn plików MinIO) oraz działający lokalnie [MonoriseCore](https://github.com/Monorise-Team/MonoriseCore) (logowanie na `localhost:3100` i Core API na `localhost:3200`).

```bash
# raz: dostęp do paczek @monorise-team/* w GitHub Packages
gh auth refresh -h github.com -s read:packages
export GITHUB_PACKAGES_TOKEN=$(gh auth token)

# raz, w MonoriseCore: klient OAuth kivotasks-web i sekrety (apps/auth/.data/oauth-clients.json)
pnpm oauth:seed

pnpm install && pnpm setup:env && pnpm db:up && pnpm db:migrate && pnpm storage:up
pnpm permissions:register # rejestracja uprawnień kivotasks.* i gotowych ról w MonoriseCore
pnpm dev                  # http://kivo.localhost:3500 (strona i API) i http://kivotasks.localhost:3500 (aplikacja)
```

Jeśli repozytorium albo git worktree nie leży obok katalogu `MonoriseCore`, wskaż plik z sekretami OAuth Core zmienną `CORE_OAUTH_SECRETS_FILE`:

```bash
CORE_OAUTH_SECRETS_FILE=/sciezka/do/MonoriseCore/apps/auth/.data/oauth-clients.json pnpm setup:env
```

Logowanie: KivoTasks korzysta z kont Monorise (BFF w ciasteczku `HttpOnly`), więc obok musi działać MonoriseCore.

Aplikacja GitHub i webhooki lokalnie (etap 4g-2, ADR-0112):

```bash
pnpm github:app   # zakłada prywatną aplikację GitHub z manifestu i zapisuje zmienne w apps/web/.env.local
# uruchom ponownie serwer KivoTasks (pnpm dev), aby wczytał nowe zmienne
pnpm github:relay # przekazuje webhooki z kanału smee.io pod POST http://kivo.localhost:3500/api/integrations/github/webhook
```

Następnie na stronie „Integracje” (`/integrations`, wymaga `kivotasks.integrations.manage` w całej firmie) kliknij „Połącz z GitHubem” i wybierz organizację oraz repozytoria. Wymagane zmienne w `apps/web/.env.local` (nigdy nie wpisuj ich wartości do repozytorium): `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_CONNECT_STATE_SECRET` oraz lokalnie `GITHUB_WEBHOOK_PROXY_URL` dla przekaźnika.

Aplikacja Slack i Socket Mode lokalnie (etap 4h-2, ADR-0114), w darmowej testowej przestrzeni Slack bez danych klientów:

```bash
pnpm slack:app    # strona http://127.0.0.1:3798/: wklejasz token konfiguracyjny Slacka, skrypt zakłada aplikację z manifestu
# uruchom ponownie serwer KivoTasks (pnpm dev), aby wczytał nowe zmienne
pnpm slack:relay  # Socket Mode: przekazuje żądania Slacka pod http://kivo.localhost:3500/api/integrations/slack/*
```

Token konfiguracyjny generuje osoba zalogowana do testowej przestrzeni na <https://api.slack.com/apps> („Your App Configuration Tokens” → „Generate Token”); skrypt go nie zapisuje. `pnpm slack:app -- --manifest` wypisuje sam manifest. Slack przyjmuje tylko adresy HTTPS powrotu z autoryzacji, więc `pnpm slack:relay` słucha też na `https://localhost:3797/slack/oauth/callback` (certyfikat wystawiony lokalnie w `.data/slack-relay/`; przeglądarka raz ostrzeże o certyfikacie) i odsyła przeglądarkę pod `/api/integrations/slack/callback`. Przed przejściem z atrapy na prawdziwą aplikację odłącz na stronie „Integracje” przestrzenie dodane z atrapą.

Slack (etap 4h, ADR-0114) wymaga w `apps/web/.env.local`: `SLACK_SIGNING_SECRET` (podpis żądań Slacka), `SLACK_STATE_SECRET` (podpisany `state` i token „Połącz konto”), `SLACK_TOKEN_ENCRYPTION_KEYS` (klucze `id:base64` z 32 bajtami oddzielone przecinkami; pierwszy szyfruje, wszystkie odszyfrowują) oraz do przycisku „Połącz ze Slackiem” `SLACK_CLIENT_ID` i `SLACK_CLIENT_SECRET`. `SLACK_API_URL` (domyślnie `https://slack.com/api`) pozwala w testach podstawić lokalną zaślepkę API Slacka. `SLACK_REDIRECT_URL` (tylko `https://`, domyślnie `<KIVOTASKS_APP_URL>/api/integrations/slack/callback`) zmienia adres powrotu z autoryzacji, a `SLACK_APP_ID` i `SLACK_APP_TOKEN` (`xapp-`, zakres `connections:write`) służą tylko lokalnemu przekaźnikowi. Wszystkie te wartości zapisuje `pnpm slack:app`. Nowy klucz szyfrowania utworzysz poleceniem `node -e "console.log('k1:'+require('crypto').randomBytes(32).toString('base64'))"` i wpiszesz od razu do pliku, bez pokazywania go w rozmowie ani w zgłoszeniu.

## Uprawnienia, role i dostęp

KivoTasks deklaruje uprawnienia w `packages/contracts/src/permissions.ts` (`definePermissions("kivotasks", ...)`):

- `kivotasks.issues.read`: podgląd zadań w dostępnych zespołach i projektach,
- `kivotasks.issues.write`: tworzenie i edycja zadań w dostępnych zespołach,
- `kivotasks.teams.manage`: ustawienia zespołów (klucze, statusy i etykiety),
- `kivotasks.projects.manage`: tworzenie i zarządzanie projektami.

Gotowe role (`KIVOTASKS_ROLE_TEMPLATES`, zakresy `UNIT`, `ORGANIZATION` albo `RESOURCE` w Core):

- **Członek KivoTasks** (`kivotasks.member`): `kivotasks.issues.read`, `kivotasks.issues.write`,
- **Administrator KivoTasks** (`kivotasks.admin`): wszystkie cztery uprawnienia,
- **Gość** (`kivotasks.guest`): `kivotasks.issues.read`.

Aby korzystać z KivoTasks, firma potrzebuje aktywnego dostępu do produktu (`Entitlement`), konto pracownika włączonej aplikacji (`AppAccess`), a osoba odpowiedniej roli (Owner firmy ma pełny dostęp po włączeniu `Entitlement`). Brak produktu w migawce Core daje `403 PRODUCT_ACCESS_REQUIRED`, a brak konkretnego uprawnienia `403 PERMISSION_DENIED`.

### Konfiguracja lokalna w MonoriseCore

Po `pnpm oauth:seed` i uruchomieniu MonoriseCore oraz `pnpm permissions:register` w KivoTasks:

```bash
# W MonoriseCore: przyznaj firmie dostęp do produktu kivotasks
pnpm entitlement:grant -- --organization acme.test --product kivotasks
```

Następnie w Core API (`http://localhost:3200/core/v1`, z tokenem Ownera firmy) włącz aplikację osobie (`POST /core/v1/app-access` z `{ "accountId": "<uuid>", "product": "kivotasks" }`), sprawdź role (`GET /core/v1/roles?product=kivotasks`) i przypisz rolę (`POST /core/v1/role-assignments`).

### Kanał zdarzeń Core i baza danych

- **Kanał zdarzeń Core (ADR-0100, ADR-0105, ADR-0107):** `apps/web/src/instrumentation.ts` uruchamia odpytywanie `GET /core/v1/products/kivotasks/events` (`KIVOTASKS_EVENT_FEED_INTERVAL_MS`, domyślnie `5000` ms w `development`, `0` poza nim). Zdarzenie `organization.permissions.changed` natychmiast unieważnia pamięć podręczną uprawnień dla wskazanej firmy i konta, `organization.calendar.updated` unieważnia pamięć podręczną kalendarza dni wolnych dla danej firmy i roku, a zdarzenia `hirahr.absence.approved` i `hirahr.absence.cancelled` (K-05) synchronizują bieżące i nadchodzące nieobecności pracowników w `employee_absences`. Zdarzenia `organization.unit.created|updated|archived` (K-12) od razu zmieniają nazwę i archiwizację zespołu o identyfikatorze jednostki (tylko przy wyższej wersji jednostki, kolumna `teams.core_version`), a `organization.unit.member.added|removed` czyszczą pamięć nazw katalogu; przypisywanie zadań sprawdza członków w Core na żywo.
- **Baza danych i magazyn plików:** PostgreSQL na porcie `5436` (kontener `kivo-tasks-database`) oraz MinIO zgodny z S3 na portach `9036` (API) i `9037` (konsola, kontener `kivo-tasks-file-storage`, `pnpm storage:up`). Baza zawiera tabele techniczne (`auth.sessions`, `public.event_feed_cursors`, `public.processed_events`), funkcje pomocnicze RLS (`public.current_organization_id()`, `public.current_account_id()`), tabele domenowe etapu 1a (`teams`, `workflow_states`, `labels`, `issues`, `issue_labels`, `issue_relations`), tabele współpracy etapu 2a (`issue_comments`, `comment_mentions`, `comment_reactions`, `issue_events`, `issue_subscribers`, `inbox_items`), tabelę załączników etapu 2b (`issue_attachments`), tabelę nieobecności integracji K-05 (`employee_absences`) oraz tabele projektów etapu 3a (`projects`, `project_teams`, `project_members`, `project_milestones`, `project_updates`) z wymuszonym RLS (`ENABLE` + `FORCE`), złożonymi kluczami obcymi i testami separacji firm.

## Polecenia i kontrole

```bash
pnpm install && pnpm setup:env && pnpm db:up && pnpm db:migrate && pnpm storage:up
pnpm permissions:register # rejestracja manifestu uprawnień i gotowych ról w MonoriseCore
pnpm dev                  # lokalny serwer na kivo.localhost:3500 i kivotasks.localhost:3500
pnpm openapi              # generuje openapi/kivotasks-api.json z kodu
pnpm openapi:check        # sprawdza aktualność openapi/kivotasks-api.json
pnpm check                # formatowanie, zgodność wersji, OpenAPI, lint, typy, testy i build (wymaga pnpm db:up i pnpm storage:up)
pnpm test                 # testy wszystkich paczek i aplikacji
```

## Wersje

Jedna wersja wszystkich części (ADR-0087): Release Please wylicza ją z commitów i aktualizuje `package.json` wszystkich części, a `pnpm check:versions` odrzuca rozbieżności. Paczki `@monorise-team/*` mają zawsze jedną, dokładną wersję (aktualizacja: Renovate albo `pnpm shared:update`).

Szczegóły techniczne dla agentów i programistów: [`docs/agents/architecture.md`](docs/agents/architecture.md), [`docs/agents/database.md`](docs/agents/database.md), [`docs/agents/api.md`](docs/agents/api.md). Zasady współpracy: [CONTRIBUTING.md organizacji](https://github.com/Monorise-Team/.github/blob/main/CONTRIBUTING.md).
