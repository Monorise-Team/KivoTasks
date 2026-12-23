# Eksport danych firmy (K-26, ADR-0120)

Przykład: Anna, Owner Acme, zleca eksport w Portalu. KivoTasks odbiera swoją część, pakuje zespoły, zadania, projekty, załączniki i ustawienia całej firmy do `kivotasks-1.zip` i wysyła archiwum do magazynu Core. Anna pobiera plik w Portalu i otwiera tabele w Excelu.

## Przebieg

1. Core wysyła `organization.data_export.requested`. `event-feed.ts` tylko budzi pętlę, niczego nie zapisuje.
2. `startDataExports` (`createDataExports` z `@monorise-team/sdk/exports`) odbiera część z Core, pakuje dane, wysyła archiwum i potwierdza część. Bez zdarzenia pyta Core co `KIVOTASKS_DATA_EXPORTS_INTERVAL_MS` (domyślnie 5 minut, `0` wyłącza).
3. Po błędzie część wraca z Core, gdy minie jej dzierżawa (30 minut). W logu jest tylko numer eksportu i opis błędu, bez danych firmy, nazw plików, kluczy magazynu ani tokenów.

## Zawartość

| Tabela / folder                 | Co zawiera                                                          |
| ------------------------------- | ------------------------------------------------------------------- |
| `zespoly`                       | zespoły firmy z kluczami i ustawieniami obiegu                      |
| `statusy`                       | statusy obiegu zadań w zespołach                                    |
| `etykiety`                      | etykiety używane do oznaczania zadań                                |
| `zadania`                       | zadania firmy ze statusami, opisami, etykietami i terminami         |
| `powiazania-zadan`              | powiązania między zadaniami firmy                                   |
| `komentarze`                    | komentarze w zadaniach firmy (Markdown w postaci zapisanej w bazie) |
| `reakcje`                       | reakcje emoji na komentarzach                                       |
| `historia-zadan`                | historia zmian zadań z wartościami przed i po w JSON                |
| `zalaczniki`                    | opis plików dołączonych do zadań (bez `storageKey`)                 |
| `zalaczniki/<klucz>/<plik>`     | aktywne pliki załączników; brak obiektu daje `fileIncluded = false` |
| `obserwujacy`                   | osoby obserwujące zadania firmy                                     |
| `czas-na-zadaniach`             | wpisy czasu pracy zarejestrowane na zadaniach                       |
| `widoki`                        | wyłącznie widoki udostępnione zespołom (bez widoków prywatnych)     |
| `projekty`                      | projekty firmy ponad zespołami                                      |
| `zespoly-projektow`             | powiązania projektów z zespołami                                    |
| `osoby-w-projektach`            | osoby przypisane do projektów firmy                                 |
| `kamienie-milowe`               | kamienie milowe projektów                                           |
| `aktualizacje-projektow`        | wpisy z oceną postępu i kondycji projektów                          |
| `inicjatywy`                    | inicjatywy łączące projekty firmy                                   |
| `projekty-inicjatyw`            | powiązania inicjatyw z projektami                                   |
| `cykle`                         | cykle pracy zespołów z wynikami przy zamknięciu                     |
| `szablony-zadan`                | szablony zadań skonfigurowane w zespołach (z etykietami)            |
| `podzadania-szablonow`          | podzadania zdefiniowane w szablonach zadań                          |
| `sla-zespolow`                  | reguły terminów reakcji SLA dla priorytetów w zespołach             |
| `listy-przyjec-i-odejsc`        | automatyczne listy zadań przy przyjęciu lub odejściu osoby          |
| `pozycje-list-przyjec-i-odejsc` | zadania wchodzące w skład list przyjęć i odejść                     |
| `reguly-list-przyjec-i-odejsc`  | reguły zespołów przypisujące szablony do przyjęć i odejść           |
| `importy`                       | historia importów zadań z plików CSV i Jiry                         |
| `github-instalacje`             | instalacje aplikacji GitHub połączone z firmą                       |
| `github-repozytoria`            | repozytoria GitHub dostępne dla firmy                               |
| `github-pull-requesty`          | pull requesty powiązane z repozytoriami firmy                       |
| `powiazania-pull-requestow`     | powiązania zadań z pull requestami GitHub                           |
| `github-automatyzacje`          | automatyczne zmiany statusu zadań po zdarzeniach GitHub             |
| `slack-kanaly`                  | ustawienia kanałów Slack dla zespołów z nazwą przestrzeni           |

Każda tabela jest zapisywana w CSV i JSON. Imiona i nazwiska pochodzą z katalogu Core; gdy firma nie ma już dostępu do KivoTasks (`403` lub `404`), zostają same identyfikatory, które łączą się z częścią Core.

## Czego nie eksportujemy

- **Treść usuniętych komentarzy i aktualizacji projektów**: zostaje wiersz z datą usunięcia, bez treści, tak jak w aplikacji.
- **Widoki prywatne** (`saved_views` bez `team_id`): należą do jednej osoby, nie do firmy.
- **Sesje i tokeny**: `Session`, `SlackInstallation` (zaszyfrowane tokeny; nazwa przestrzeni trafia do `slack-kanaly`).
- **Klucze magazynu plików**: kolumna `storageKey` z `IssueAttachment`.
- **Stan techniczny, kolejki i dzienniki dostarczeń**: `EventFeedCursor`, `ProcessedEvent`, `CycleOrganization`, `TeamOrganization`, `InboxEmailOutbox`, `OutboxEvent`, `GithubInstallationRoute`, `GithubWebhookDelivery`, `SlackInstallationRoute`, `SlackOutboxMessage`, `SlackEventDelivery`.
- **Dane osobiste i tymczasowe**: `InboxItem`, `SlackUserLink`, `IssueTimer`, `CommentMention` (treść wzmianek jest już w komentarzach).
- **Kopie danych innych aplikacji**: `EmployeeAbsence` i `PersonEmployment` (eksportuje HiraHR), `PersonRemoval` (eksportuje Core).

## Zasady

- Dane czyta tylko `withCompanyExport` z `@kivotasks/db`: transakcja tylko do odczytu (`SET TRANSACTION READ ONLY`), zakres jednej firmy bez osoby, strony po 500 wierszy z kursorem.
- Definicje tabel są rozbite na `apps/web/src/server/data-export-tables.ts`, `data-export-tables-planning.ts` i `data-export-tables-integrations.ts`, a pętla i wspólne funkcje są w `apps/web/src/server/data-exports.ts`.
- Nową tabelę w bazie dopisz do odpowiedniego pliku eksportu i do `EXPORTED_MODELS` albo do `NOT_EXPORTED_MODELS` z powodem. Pilnuje tego test.
- Brak obiektu w magazynie S3 (`404`) nie przerywa eksportu, tylko zostawia wiersz z `fileIncluded = false`. Każdy inny błąd magazynu przerywa próbę, żeby Core ją ponowił.

Testy: `apps/web/test/data-exports.test.ts` (jednostkowe, bez bazy) i `apps/web/test/data-exports-db.test.ts` (PostgreSQL z RLS i atrapa Core).
