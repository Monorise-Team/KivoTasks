# Aplikacja na telefon (K-21, ADR-0124)

KivoTasks na telefonie odpowiada na jedno pytanie: co jest dziś do zrobienia i co się zmieniło. Przykład: Jan z Acme dostaje MAG-12, czyta opis na telefonie, zmienia status i odpisuje w komentarzu.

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
