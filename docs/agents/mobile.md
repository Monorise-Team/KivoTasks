# Aplikacja na telefon (K-21, ADR-0124)

KivoTasks na telefonie odpowiada na jedno pytanie: co jest dziś do zrobienia i co się zmieniło. Przykład: Jan z Acme dostaje MAG-12, czyta opis na telefonie, zmienia status i odpisuje w komentarzu.

## Układ aplikacji

`apps/mobile` to Expo (React Native): jeden kod na iPhone'a i Androida. Logowanie, sejf, motyw i elementy ekranów pochodzą z `@monorise-team/mobile`, więc ekrany wyglądają jak KivoTasks w przeglądarce (motyw Ruby, tapeta, szklane karty, ikony lucide).

| Plik                       | Co                                                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.config.ts`            | nazwa, ikona, `studio.monorise.kivotasks`, schemat `kivotasks://` i adresy serwerów (`EXPO_PUBLIC_*`)                                                                                 |
| `src/session.ts`           | sesja telefonu: klient `kivotasks-mobile`, osobne tokeny dla API KivoTasks i Core API, adresy strony (`webUrl`), powiadomienia (`push`), skaner kodu QR (`scanQrCode`)                |
| `src/use-push.ts`          | zgoda na powiadomienia i jednorazowe zaproszenie nad zadaniami                                                                                                                        |
| `src/notification-path.ts` | numer zadania ze ścieżki powiadomienia                                                                                                                                                |
| `src/api.ts`               | klient KivoTasks z wersją aplikacji, klient Core i rozpoznawanie błędów                                                                                                               |
| `src/App.tsx`              | wybór ekranu: aktualizacja, wczytywanie, logowanie albo aplikacja; motyw i tryb zapamiętane w telefonie                                                                               |
| `src/SignedIn.tsx`         | sprawdzenie dostępu, wspólny stan (`useAppState()`) i stos ekranów (React Navigation)                                                                                                 |
| `src/navigation.ts`        | trasy stosu ekranów (`Tabs`, `NewIssue`, `Search`, `Issue`)                                                                                                                           |
| `src/screens/`             | zakładki `MyIssues`, `Inbox` i `Settings` (`Tabs`) oraz `NewIssue`, `Search` i `Issue`, które otwierają się nad nimi                                                                  |
| `src/parts/`               | wiersz i oznaczenia zadania, Markdown, komentarz, pole komentarza ze wzmiankami, arkusze wyboru (`Pickers`, `DueDateSheet`, `PhotoSourceSheet`), podgląd obrazu (`ImagePreviewModal`) |
| `src/calendar.ts`          | czyste obliczenia siatki kalendarza miesiąca na datach `RRRR-MM-DD` (poniedziałek pierwszy, bez zależności od strefy czasowej)                                                        |
| `src/new-issue.ts`         | budowanie treści nowego zadania i zgłoszenia spoza zespołu, wykrywanie zmian i komunikaty błędów zdjęć                                                                                |
| `src/photo-helpers.ts`     | czyste pomocniki zdjęć: wyliczanie rozmiaru po zmniejszeniu, nazwy plików ASCII, straż katalogu podręcznego i kodowanie Base64                                                        |
| `src/photos.ts`            | aparat i galeria (`expo-image-picker`), zmniejszanie do JPEG 2048 px (`expo-image-manipulator`), zapis w `Paths.cache/photos` i usuwanie plików tymczasowych                          |
| `src/due-groups.ts`        | podział zadań na: po terminie, dziś, ten tydzień, później i bez terminu                                                                                                               |
| `src/mentions.ts`          | podpowiedzi po `@` i zamiana nazwisk na znaczniki `@[Anna Nowak](id)` przy wysyłaniu                                                                                                  |
| `src/use-paged-list.ts`    | lista z kursorem i odświeżanie po powrocie na ekran                                                                                                                                   |

## Ekrany

- **Moje zadania**: otwarte zadania osoby w grupach według terminu, najpilniejsze na górze. W nagłówku przyciski szukania (`readIssues`) i nowego zadania (`writeIssues`).
- **Nowe zadanie**: wybór zespołu (własnego albo przyjmującego zgłoszenia w kolejce triage), tytuł, opis Markdown jako zwykły tekst, status, priorytet, osoba przypisana, termin z kalendarzem, projekt, etykiety i zdjęcia. Dla zespołu tylko z kolejki triage formularz pokazuje wyłącznie tytuł, opis i priorytet.
- **Szukanie**: wyszukiwanie zadań z opóźnieniem 250 ms i kolejnością z `orderPaletteSearchResults`. Zadania z archiwum mają oznaczenie „W archiwum”. Wyniki i historia szukania nie zapisują się w telefonie.
- **Zadanie**: opis, edycja statusu, osoby przypisanej, priorytetu i terminu (dla zespołu z prawem edycji), podzadania, załączniki z dodawaniem zdjęć, podglądem obrazów do 10 MB w pamięci i usuwaniem oraz komentarze ze wzmiankami. Większe obrazy i pozostałe pliki otwiera „Otwórz w przeglądarce”.
- **Skrzynka**: te same wpisy co w przeglądarce. Otwarcie wpisu oznacza go jako przeczytany.
- **Ustawienia**: motyw i tryb, powiadomienia z Core (osobno „E-mail” i „Telefon”), konto z wersją aplikacji i wylogowanie.

Zasady:

- Zadania, komentarze, wyniki szukania i podglądy obrazów trzymamy tylko w pamięci aplikacji, nigdy w pamięci telefonu (ADR-0124). Zapisujemy wyłącznie tokeny, identyfikator urządzenia z Core i odpowiedź na zaproszenie do powiadomień (w sejfie systemu) oraz wybrany wygląd.
- Zdjęcia z aparatu (zgoda dopiero po stuknięciu) i galerii (bez zgody, do 10 naraz) zmniejszamy do 2048 px na dłuższym boku w JPEG (`compress` 0.8), co usuwa metadane EXIF i miejsce wykonania oraz zamienia HEIC na JPEG. Zapisujemy je pod nazwą ASCII w `Paths.cache/photos`, a pliki tymczasowe usuwamy po wysłaniu, usunięciu z formularza i porzuceniu formularza; cały katalog czyścimy przy starcie zalogowanej aplikacji i przy wylogowaniu.
- Podgląd obrazu (`inline`, do 10 MB) pobiera bajty przez `client.attachments.content` i zamienia je na adres `data:` tylko w pamięci na czas otwartego podglądu. Nie przekazujemy adresów HTTPS do `<Image>`, żeby system nie zapisywał zdjęć w pamięci podręcznej.
- Po utracie sieci lista zostaje na ekranie z komunikatem, a dane odświeżają się po powrocie na ekran i do aplikacji (`useRefreshOnReturn`).
- To, co wolno osobie, sprawdza serwer. Telefon tylko chowa akcje według `capabilities` i pól zadania.
- Odwiedzone zakładki zostają zamontowane, więc po powrocie z zadania lista jest w tym samym miejscu.

## Powiadomienia na telefon

KivoTasks zleca w Core jedno powiadomienie z krótką treścią (`architecture.md`), a wysyła je Core. Telefonem zajmuje się `push` z `@monorise-team/mobile/push`.

- **Zgoda:** nad „Moimi zadaniami” jest raz zaproszenie z wyjaśnieniem, a pytanie systemu pojawia się dopiero po „Włącz” (Apple 4.5.4). Po „Nie teraz” zostaje przycisk w ustawieniach. Bez zgody aplikacja działa normalnie.
- **Ustawienia:** przełączniki „Telefon” to ustawienia konta w Core, więc zmiana w przeglądarce działa też w aplikacji. Gdy zgoda jest wyłączona w systemie, aplikacja prowadzi do ustawień telefonu.
- **Otwieranie:** `SignedIn` nasłuchuje dopiero, gdy ekrany są gotowe. Ścieżka `/issue/MAG-12` otwiera zadanie nad bieżącym ekranem, a nieznane ścieżki aplikacja pomija, bo może je wysłać nowszy serwer.
- **Wylogowanie:** zawsze `push.signOut()`, nigdy `session.signOut()`, bo inaczej telefon dalej dostawałby powiadomienia tej osoby.
- **Projekt Expo:** `EXPO_PUBLIC_EXPO_PROJECT_ID` przy budowaniu. Bez niego i w Expo Go stan to `unavailable`, a reszta działa.
- **Próba bez konta Expo (iPhone):** zbuduj aplikację z wymyślonym `EXPO_PUBLIC_EXPO_PROJECT_ID` w postaci UUID, włącz powiadomienia i wyślij `xcrun simctl push <udid> studio.monorise.kivotasks plik.json` z treścią `{ "aps": { "alert": "Nowe zadanie dla Ciebie: MAG-12" }, "body": { "path": "/issue/MAG-12" } }`. Zgoda i otwieranie zadania działają jak naprawdę, tylko telefon nie zapisze się w Core. Android wymaga projektu Firebase.

## Logowanie kodem QR

Na nowym telefonie Jan wybiera „Zaloguj kodem QR” i skanuje kod z komputera, na którym ma już otwarte konto Monorise (ADR-0126). Hasła nie wpisuje: na komputerze podaje numer z telefonu, a na telefonie wybiera „Kontynuuj”. Skaner i sprawdzenie kodu są w `@monorise-team/mobile/scanner` i `@monorise-team/auth/app`.

- iPhone pyta o aparat dopiero po stuknięciu przycisku. Android przy skanowaniu nie pyta, bo skanuje aplikacja Google; o aparat pyta dopiero przy zdjęciu do zadania.
- W symulatorze iPhone'a przycisk jest, ale skaner się nie otworzy. Na emulatorze Androida bez usług Google przycisku nie ma. Skanowanie sprawdzaj na prawdziwym telefonie.

## Praca nad aplikacją

- Uruchomienie: `pnpm dev` i Core lokalnie, potem `pnpm dev:mobile`. Symulator łączy się z `http://127.0.0.1:3500`, a odbiorcą tokenu jest `http://kivo.localhost:3500`.
- Aplikacja w symulatorze iPhone'a (Xcode i CocoaPods): w `apps/mobile` `pnpm exec expo prebuild --platform ios`, potem `pnpm exec expo run:ios`. Katalogi `ios/` i `android/` nie trafiają do repozytorium.
- Aplikacja na emulatorze Androida (Android Studio z SDK, a w terminalu `ANDROID_HOME` i `JAVA_HOME` z Android Studio): `adb reverse tcp:<port> tcp:<port>` dla portów 3100, 3200, 3500 i 8082, po każdym uruchomieniu emulatora od nowa, a potem w `apps/mobile` `pnpm exec expo run:android --port 8082`.
- Po dodaniu paczki z kodem natywnym zbuduj aplikację od nowa na obu systemach; samo odświeżenie nie wystarczy.
- Zmianę wyglądu sprawdź na obu systemach. Eksport kodu (`pnpm build`) nie wykrywa błędów budowania na Androida ani różnic w rozmyciu i paskach systemu.
- `pnpm test` w `apps/mobile` sprawdza logikę bez ekranu (grupy terminów, wzmianki, ścieżka z powiadomienia, kalendarz, pomocniki zdjęć i budowanie nowego zadania). Ekrany sprawdzaj w symulatorze i na emulatorze.
- `pnpm build` eksportuje pakiet na obie platformy, więc CI wykryje moduł, który nie działa na jednej z nich.
- Teksty, daty, SLA, wpisy skrzynki, wzmianki i parser Markdown bierz z `@kivotasks/client/display`, tak jak przeglądarka. Nową wspólną logikę dodawaj tam, a nie w jednej z aplikacji.
- Ikony importuj pojedynczo z `lucide-react-native/icons/<nazwa>`; główna paczka dołączyłaby cały zestaw.
- Aplikacja nie pokazuje cen ani zakładania firmy, a tryb wsparcia na telefonie nie działa.

## Token zamiast sesji

- Telefon loguje się klientem `kivotasks-mobile` (`MOBILE_CLIENT_ID` w `@kivotasks/contracts`) i wysyła token w nagłówku `Authorization`. Trasy z `auth: "user"` przyjmują go tak samo jak sesję przeglądarki.
- Profil osoby i firmy telefon czyta wprost z Core API (`GET /core/v1/me`), bo ma do niego osobny token. `GET /api/v1/me` działa tylko w sesji przeglądarki.
- To, co osobie wolno, daje `GET /api/v1/me/capabilities`: te same możliwości co w przeglądarce, z tej samej migawki uprawnień.
- Nowa trasa dla telefonu musi działać z tokenem Bearer. Nie opieraj jej na `caller.session`.

## Blokada starej wersji

Aplikacja podaje swoją wersję w każdym żądaniu: `X-Monorise-Client: kivotasks-mobile/1.2.0`. Robi to `createClient({ mobileVersion })` z `@kivotasks/client`.

- `KIVOTASKS_MOBILE_MIN_VERSION=1.2.0` na serwerze zatrzymuje starsze wersje: każda trasa odpowiada `426 CLIENT_VERSION_UNSUPPORTED`, także publiczne `GET /api/v1/health`. Bez tej zmiennej nic nie blokujemy.
- Używamy jej tylko przy luce bezpieczeństwa. Zwykłe starsze wersje obsługujemy co najmniej 6 miesięcy ([ADR-0047](https://github.com/Monorise-Team/MonoriseDocumentation/blob/main/adr/ADR-0047-api-versioning-client-support.md)).
- Sprawdza to `route()` (`apps/web/src/server/api.ts` i `client-version.ts`), więc nowa trasa ma blokadę od razu.
- Błędny zapis zmiennej daje telefonom `500` i wpis w logu serwera, a nie cichy brak blokady.
