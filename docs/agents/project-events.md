# Projekty i czas na projektach dla kosztów pracy (K-19, ADR-0128)

Przykład: Jan spędził w grudniu 40 godzin na zadaniach projektu „Sklep”. W styczniu KivoTasks wysyła do HiraHR „Jan, grudzień, Sklep: 2400 minut”. HiraHR liczy z tego udział projektu w koszcie pracy, a FynraFinance zna z KivoTasks tylko nazwę projektu.

## Co wysyłamy

| Zdarzenie                                  | Kto dostaje          | Zawartość                                                                                                                                             |
| ------------------------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kivotasks.project.changed`                | HiraHR, FynraFinance | identyfikator, nazwa, status i informacja o archiwum                                                                                                  |
| `kivotasks.time_log.project_month_changed` | tylko HiraHR         | pracownik, miesiąc, minuty na projektach (najwyżej 200, od największego) i `otherMinutes`: zadania bez projektu oraz najmniejsze projekty ponad limit |

Zdarzenia są skierowane: Core nie oddaje ich innym aplikacjom. Nie ma w nich zadań, zespołów ani notatek.

## Przebieg

1. `startProjectEventsJob` (`apps/web/src/server/project-events.ts`, `KIVOTASKS_PROJECT_EVENTS_INTERVAL_MS`, domyślnie 5 minut, `0` wyłącza) bierze firmy z `team_organizations` i pracuje pod RLS każdej z nich.
2. Porównuje projekty i 12 ostatnich zakończonych miesięcy (w strefie czasowej firmy) z ostatnim zdarzeniem każdego projektu i miesiąca osoby w `outbox_events`. Osobnej tabeli z tym, co wysłano, nie ma.
3. Różnice dopisuje do `outbox_events` z kolejną wersją i od razu wysyła (`flushTimeOutbox`). Miesiąc, z którego zniknął cały czas, idzie jako pusty.
4. Dopóki poprzednie zdarzenia czekają na Core, zadanie nic nie dokłada. Firmę bez KivoTasks albo bez odpowiedzi z Core pomija.

## Wysyłka od nowa

Kanał Core nie oddaje aplikacji zdarzeń sprzed jej włączenia w firmie. Dlatego `organization.app_access.granted` dla HiraHR albo FynraFinance zapisuje datę w `team_organizations` (`hirahr_resend_before`, `fynrafinance_resend_before`, najwyżej raz na dobę), a zadanie wysyła jeszcze raz wszystko, co poszło wcześniej. Niezależnie od tego każdy projekt i miesiąc idzie od nowa po 30 dniach.

## Zasady

- Nowe miejsce, które zmienia czas albo projekt zadania, nie musi niczego wysyłać. Różnicę znajdzie zadanie w tle.
- Czasu osoby z `person_removals` i danych firmy z `company_removals` nie wysyłamy. HiraHR usuwa minuty tej osoby sam.
- Nigdy nie dodawaj do tych zdarzeń nazwisk, tytułów zadań ani notatek.

Testy: `apps/web/test/project-events.test.ts` (PostgreSQL z RLS i atrapa Core).
