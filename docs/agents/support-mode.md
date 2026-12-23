# Tryb wsparcia (K-24, ADR-0119)

Operator Monorise ogląda dane firmy za zgodą Ownera, tylko do odczytu i do końca zgody. Przykład: Anna z Acme zgłasza, że zadanie MAG-12 zniknęło z tablicy, i daje dostęp na 48 godzin. Operator otwiera KivoTasks Acme i ogląda zadanie z jego historią, a Acme widzi w dzienniku, co obejrzał.

Zasad logowania, odczytu i dziennika pilnuje opcja `support` w `createWebAuth` (`apps/web/src/server/auth.ts`). Opisuje je README paczki `@monorise-team/auth`. Wpis w dzienniku zapisuje `recordSupportView` (`support-journal.ts`).

## Kto to jest

- `requireUser` zwraca wtedy `caller.support` (`{ grantId, operatorId, expiresAt }`) i `caller.readOnly = true`.
- `accountId` i `employeeId` to identyfikator wejścia, a nie osoba z firmy. Nie zapisuj ich i nie szukaj po nich w katalogu.
- Core API nie przyjmuje tokenu operatora. Dane z Core pobieraj klientem maszynowym (`getMachineCoreClient`), tak jak `getSupportProfile` w `core.ts`.

## Co widzi

- Uprawnienia z `support: true` w `packages/contracts/src/permissions.ts`: `issues.read` i `time.read`, w zakresie całej firmy.
- Trasy z `SUPPORT_ROUTES` w `routes.ts`. Zamknięte są:
  - widoki jednej osoby: możliwości dla telefonu, skrzynka, licznik czasu, powiązania ze Slackiem i ustawienia powiadomień,
  - listy potrzebne tylko do zmian: wybór jednostki, osoby, zespołu zgłoszenia i kanału, importy oraz integracje firmy,
  - pliki, bo dane firmy nie wychodzą poza aplikację. Lista załączników jest widoczna.
- Z zapisanych widoków tylko te udostępnione zespołowi.

Oznaczaj tylko odczyt. Nie oznaczaj uprawnienia, które odsłania dane wrażliwe.

## Czego pilnuje baza

`withUser` z `actor.readOnly` zaczyna transakcję od `SET TRANSACTION READ ONLY`. Zapis przy okazji odczytu kończy się błędem. Nowa funkcja z `Actor` musi robić to samo.

## Nowa trasa

- `GET` opisany w `routes.ts` działa od razu, a jego `summary` jest nazwą widoku w dzienniku firmy.
- Jeśli operator zawsze dostałby 403, dopisz trasę do `CLOSED_FOR_SUPPORT`. Bez tego dziennik firmy pokaże widok, którego nikt nie zobaczył.
- Dopisz ją do `CONTRACT_ROUTES` w `apps/web/test/helpers/api-routes.ts`, a wymagane parametry zapytania do `QUERY` w `support-mode-db.test.ts`. Ten test otwiera każdy widok na prawdziwych danych i sprawdza wpis w dzienniku, odmowę zmian i brak danych przy awarii dziennika.

## Ekran

`GET /api/v1/me` zwraca `support.expiresAt`, a `KivoTasksShell` pokazuje `SupportBanner`. W komponentach sprawdzaj `me.support`.

- Ukryte są „Skrzynka”, „Moje zadania”, „Udostępnione mi”, „Obserwuj”, „Zapisz jako widok”, „Przełącz konto” i przełącznik aplikacji. Adresy widoków osobistych (`isPersonalRoute`) prowadzą do „Zespołów”.
- Obrazy i linki do załączników w opisach i komentarzach są samym tekstem.
- Co minutę i po powrocie do okna aplikacja sprawdza sesję. Po jej końcu operator widzi „Tryb wsparcia się skończył” zamiast ekranu logowania.
