import { MONORISE_APP_URLS, monoriseAppSwitchUrl, type MonoriseAppEnvironment } from "@monorise-team/config/apps";
import type { AppSwitcherApp } from "@monorise-team/ui";

/**
 * Rozpoznaje środowisko adresów aplikacji na podstawie pochodzenia (origin) okna przeglądarki.
 * Stałych adresów podglądu jeszcze nie ma (ADR-0097), więc poza lokalnym i produkcyjnym oraz dla
 * nieprawidłowego adresu zwraca `null`.
 */
export function appEnvironment(origin: string): MonoriseAppEnvironment | null {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  const { hostname } = parsed;
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1") {
    return "local";
  }
  return parsed.origin === MONORISE_APP_URLS.production.kivotasks ? "production" : null;
}

/**
 * Buduje adres przejścia do innej aplikacji Monorise z `login_hint` aktywnego konta (ADR-0118).
 * W nieznanym środowisku (np. na podglądzie) zwraca `undefined`, więc przełącznik ukrywa link.
 */
export function appSwitchHref(app: AppSwitcherApp, email: string, origin: string): string | undefined {
  const environment = appEnvironment(origin);
  if (!environment) return undefined;
  return monoriseAppSwitchUrl(app, { environment, loginHint: email });
}
