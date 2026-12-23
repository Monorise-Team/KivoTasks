# Aplikacja na telefon (K-21, ADR-0124)

KivoTasks na telefonie odpowiada na jedno pytanie: co jest dziś do zrobienia i co się zmieniło. Przykład: Jan z Acme dostaje MAG-12, czyta opis na telefonie, zmienia status i odpisuje w komentarzu.

## Układ aplikacji

`apps/mobile` to Expo (React Native): jeden kod na iPhone'a i Androida. Logowanie, sejf, motyw i elementy ekranów pochodzą z `@monorise-team/mobile`, więc ekrany wyglądają jak KivoTasks w przeglądarce (motyw Ruby, tapeta, szklane karty, ikony lucide).

| Plik             | Co                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| `app.config.ts`  | nazwa, ikona, `studio.monorise.kivotasks`, schemat `kivotasks://` i adresy serwerów (`EXPO_PUBLIC_*`) |
| `src/session.ts` | sesja telefonu: klient `kivotasks-mobile`, osobne tokeny dla API KivoTasks i Core API                 |
| `src/api.ts`     | klient KivoTasks z wersją aplikacji, klient Core i rozpoznawanie błędów                               |
| `src/App.tsx`    | wybór ekranu: aktualizacja, wczytywanie, logowanie albo aplikacja                                     |
| `src/Home.tsx`   | osoba i firma po zalogowaniu, brak dostępu; cztery ekrany z ADR-0124 powstaną w etapie 3              |

- Uruchomienie: `pnpm dev` i Core lokalnie, potem `pnpm dev:mobile`. Symulator łączy się z `http://127.0.0.1:3500`, a odbiorcą tokenu jest `http://kivo.localhost:3500`.
- Aplikacja w symulatorze iPhone'a (Xcode i CocoaPods): w `apps/mobile` `pnpm exec expo prebuild --platform ios`, potem `pnpm exec expo run:ios`. Katalogi `ios/` i `android/` nie trafiają do repozytorium.
- Aplikacja na emulatorze Androida (Android Studio z SDK, a w terminalu `ANDROID_HOME` i `JAVA_HOME` z Android Studio): `adb reverse tcp:<port> tcp:<port>` dla portów 3100, 3200, 3500 i 8082, po każdym uruchomieniu emulatora od nowa, a potem w `apps/mobile` `pnpm exec expo run:android --port 8082`.
- Zmianę wyglądu sprawdź na obu systemach. Eksport kodu (`pnpm build`) nie wykrywa błędów budowania na Androida ani różnic w rozmyciu i paskach systemu.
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
