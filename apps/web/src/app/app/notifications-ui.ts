import type { NotificationCategory, NotificationPreference } from "@kivotasks/client";

/** Pole ustawienia: `enabled` to e-mail, a `pushEnabled` to telefon. */
export type NotificationDelivery = "enabled" | "pushEnabled";

/**
 * Zwraca listę ustawień ze zmienionym e-mailem albo telefonem we wskazanej kategorii, zachowując kolejność z API (do optymistycznego zapisu i cofnięcia po błędzie).
 */
export function applyPreferenceToggle(
  preferences: readonly NotificationPreference[],
  category: NotificationCategory,
  delivery: NotificationDelivery,
  value: boolean,
): NotificationPreference[] {
  return preferences.map((preference) =>
    preference.category === category ? { ...preference, [delivery]: value } : preference,
  );
}

/** Zastępuje pojedynczą kategorię odpowiedzią z serwera, zachowując kolejność listy z API. */
export function replacePreference(
  preferences: readonly NotificationPreference[],
  updated: NotificationPreference,
): NotificationPreference[] {
  return preferences.map((preference) => (preference.category === updated.category ? updated : preference));
}
