# Usunięcie danych firmy (K-26, ADR-0120)

Przykład: umowa Acme skończyła się 1 marca, a Anna pobrała eksport. 31 marca Core zleca usunięcie. KivoTasks usuwa zadania, projekty, załączniki, integracje i całą historię Acme oraz potwierdza to w Core. Dopiero wtedy Core usuwa firmę u siebie.

## Przebieg

1. Core wysyła `organization.data_deletion.requested`. `event-feed.ts` tylko budzi pętlę.
2. `startDataDeletions` (`createDataDeletions` z `@monorise-team/sdk`) odbiera zlecenie z Core. Bez zdarzenia pyta co `KIVOTASKS_DATA_DELETIONS_INTERVAL_MS` (domyślnie 5 minut, `0` wyłącza).
3. `deleteCompanyData` wpisuje firmę do `company_removals`, usuwa jej pliki z magazynu S3 po prefiksie `organizations/<organizationId>/`, best-effort odłącza integracje Slack i GitHub (z pominięciem odinstalowania GitHuba, gdy inna trasa używa tej samej instalacji), a potem usuwa wiersze tabela po tabeli w osobnych transakcjach.
4. Przebieg usuwania tabel powtarzamy (najwyżej 5 razy), aż jeden pełny przebieg nie usunie żadnego wiersza. Na końcu pętla potwierdza zlecenie w Core. Po błędzie zlecenie wraca po 30 minutach, a kolejna próba usuwa resztę.

## Co znika, a co zostaje

Znikają wszystkie wiersze i pliki firmy, także zlecenia usunięcia osób i dzienniki webhooków. `team_organizations` i `cycle_organizations` znikają pierwsze, żeby zadania w tle przestały widzieć firmę.

| Zostaje              | Powód                                                |
| -------------------- | ---------------------------------------------------- |
| `company_removals`   | znacznik (identyfikator firmy, numer zlecenia, data) |
| `event_feed_cursors` | miejsce w kanale zdarzeń wspólne dla wszystkich firm |
| `processed_events`   | losowe identyfikatory zdarzeń, bez firmy i osoby     |

## Zasady

- Dane firmy usuwa tylko transakcja `withCompanyRemoval` z `@kivotasks/db`. Czyści `app.organization_id`, `app.account_id` i `app.outbox_worker`, a firmę przekazuje przez `app.company_removal_organization_id`. RLS pozwala wtedy wyłącznie czytać i usuwać wiersze jednej firmy oznaczonej w `company_removals`.
- `outbox_events` ma osobne polityki dla `SELECT`, `INSERT` i `UPDATE`, więc zwykły kontekst firmy i proces wysyłający nadal nie mogą usuwać zdarzeń.
- Zadania (`issues`) mają klucz obcy `parent_id` z `ON DELETE RESTRICT`, a tryb usuwania zabrania `UPDATE`, dlatego pętla usuwa je od liści w górę.
- Odbiorca zdarzeń pomija firmy z `company_removals` (`skipRemovedCompanies`), więc spóźnione zdarzenie niczego nie odtworzy. Blokada firmy sprawia, że usuwanie czeka na trwający zapis zdarzenia.
- Nowa tabela z danymi firmy: dopisz ją do `DELETE_BY_MODEL` (najpierw wiersze zależne) i dodaj w migracji polityki `company_removal_select` i `company_removal_delete`. Tabelę bez danych firmy dopisz do `KEPT_MODELS` z powodem.

Testy: `apps/web/test/data-deletions.test.ts` (jednostkowe, bez bazy) i `apps/web/test/data-deletions-db.test.ts` (PostgreSQL z RLS, MinIO, atrapa Core, Slacka i GitHuba).
