import { monoriseAppEnvironment, monoriseAppSwitchUrl } from "@monorise-team/config/apps";
import type { AppSwitcherApp } from "@monorise-team/ui";

/**
 * Buduje adres przejścia do innej aplikacji Monorise z `login_hint` aktywnego konta (ADR-0118).
 * W nieznanym środowisku (np. na podglądzie) zwraca `undefined`, więc przełącznik ukrywa link.
 */
export function appSwitchHref(app: AppSwitcherApp, email: string, origin: string): string | undefined {
  const environment = monoriseAppEnvironment(origin);
  if (!environment) return undefined;
  return monoriseAppSwitchUrl(app, { environment, loginHint: email });
}
