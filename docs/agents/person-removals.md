# Usunięcie danych osoby (K-26, ADR-0120)

Przykład: Acme usuwa w Core dane Jana. KivoTasks od razu usuwa jego skrzynkę, widoki osobiste i sesje, a w komentarzu Anny „@Jan Kowalski, sprawdź magazyn” zostaje „@Usunięta osoba, sprawdź magazyn”. Zadania i komentarze Jana zostają jako praca firmy, z autorem „Usunięta osoba #1”.

## Przebieg

1. `event-feed.ts` odbiera `organization.employee.anonymized` i w tej samej transakcji woła `removePersonInTx` (`apps/web/src/server/person-removals.ts`).
2. Zlecenie trafia do `person_removals`: numer z Core, firma, pracownik i data potwierdzenia. Tabela nie ma RLS, bo trzyma tylko identyfikatory, a pętla w tle czyta zlecenia wszystkich firm.
3. `startPersonRemovals` (`createPersonRemovals` z `@monorise-team/sdk`, `KIVOTASKS_PERSON_REMOVALS_INTERVAL_MS`, domyślnie 15 s, `0` wyłącza) potwierdza wynik w Core. Zakres `core:data_requests.write` ma osobny token.

## Co znika, a co zostaje

| Dane                                                                                                                                                                                             | Wynik                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| Sesje, skrzynka z kolejką e-maili, obserwowanie zadań, członkostwo w projektach, widoki osobiste, trwający licznik, połączenie ze Slackiem, nieobecności, zatrudnienia, nieutworzone listy zadań | znikają                        |
| Nazwisko we wzmiankach w komentarzach oraz w tytułach i historii list przyjęć i odejść                                                                                                           | „Usunięta osoba”               |
| Notatki wpisów czasu                                                                                                                                                                             | znikają, minuty zostają        |
| Zadania, przypisania, komentarze, załączniki, reakcje, widoki udostępnione zespołowi                                                                                                             | zostają, z samym numerem konta |

Nazwisko wpisane ręcznie w tytule, opisie albo komentarzu (np. „Oddzwoń do Kowalskiego”) zostaje, bo KivoTasks nie wie, o kogo chodzi.

## Zasady

- KivoTasks nie ma danych, które firma musi przechowywać z mocy prawa, więc w potwierdzeniu `retention` to zawsze `null`.
- Nową tabelę z danymi osoby dopisz do `removePersonInTx` i do tabeli powyżej. Nie zapisuj nazwisk w historii ani w kolejkach, tylko numer konta.
- Odbiorca zdarzeń z HiraHR sprawdza `isPersonRemoved`, żeby spóźnione zdarzenie nie przywróciło danych.

Testy: `apps/web/test/person-removals-db.test.ts` (PostgreSQL i atrapa Core).
