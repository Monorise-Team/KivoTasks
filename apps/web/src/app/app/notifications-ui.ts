import type { EmailNotificationCategory, EmailNotificationPreference } from "@kivotasks/client";

/**
 * Zwraca listę ustawień powiadomień e-mail z zaktualizowaną wartością `enabled` dla wskazanej kategorii,
 * zachowując kolejność z API (do optymistycznego zapisu i cofnięcia po błędzie).
 */
export function applyEmailPreferenceToggle(
  preferences: readonly EmailNotificationPreference[],
  category: EmailNotificationCategory,
  enabled: boolean,
): EmailNotificationPreference[] {
  return preferences.map((preference) => (preference.category === category ? { ...preference, enabled } : preference));
}

/** Zastępuje pojedynczą kategorię odpowiedzią z serwera, zachowując kolejność listy z API. */
export function replaceEmailPreference(
  preferences: readonly EmailNotificationPreference[],
  updated: EmailNotificationPreference,
): EmailNotificationPreference[] {
  return preferences.map((preference) => (preference.category === updated.category ? updated : preference));
}
