import "server-only";
import type { CoreClient } from "@monorise-team/sdk";
import {
  NotificationCategory,
  KIVOTASKS_NOTIFICATION_CATEGORIES,
  UpdateNotificationPreferenceInput,
  type NotificationPreference,
  type NotificationPreferenceList,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { createUserCoreClient } from "./core";
import { requireProductAccess } from "./permissions";

/**
 * Ustawienia powiadomień KivoTasks zalogowanej osoby, osobno e-mail i telefon (K-14, ADR-0124). Źródłem jest MonoriseCore (ADR-0048): KivoTasks
 * tylko przekazuje odczyt i zmianę kategorii `kivotasks.*` tokenem osoby z sesji przeglądarki, więc zmiana tutaj
 * i w Portalu to to samo ustawienie. Wysyłkę według ustawienia rozstrzyga Core.
 */

export type PreferencesCoreClient = Pick<
  CoreClient,
  "listMyNotificationPreferences" | "updateMyNotificationPreference"
>;

type CorePreference = Awaited<ReturnType<CoreClient["listMyNotificationPreferences"]>>[number];

const CATEGORY_ORDER = new Map<string, number>(
  KIVOTASKS_NOTIFICATION_CATEGORIES.map((category, index) => [category, index]),
);

function toPreference(preference: CorePreference): NotificationPreference | null {
  const category = NotificationCategory.safeParse(preference.category);
  if (!category.success) return null;
  return {
    category: category.data,
    name: preference.name,
    description: preference.description,
    enabled: preference.enabled,
    pushEnabled: preference.pushEnabled,
    optional: preference.optional,
  };
}

function resolveCore(caller: Caller, core: PreferencesCoreClient | undefined): PreferencesCoreClient {
  if (core) return core;
  if (!caller.session) {
    throw new ApiFailure(
      403,
      "PERMISSION_DENIED",
      "Ustawienia powiadomień wymagają sesji przeglądarki (BFF). Klienci z tokenem Bearer zmieniają je w Core API.",
    );
  }
  return createUserCoreClient(caller.session);
}

/** Kategorie powiadomień KivoTasks z katalogu Core ze stanem osoby, w stałej kolejności ekranu ustawień. */
export async function listMyNotificationPreferences(
  caller: Caller,
  options: { readonly core?: PreferencesCoreClient } = {},
): Promise<NotificationPreferenceList> {
  await requireProductAccess(caller);
  const core = resolveCore(caller, options.core);
  const preferences = await core.listMyNotificationPreferences();
  return {
    preferences: preferences
      .map(toPreference)
      .filter((preference): preference is NotificationPreference => preference !== null)
      .sort((a, b) => (CATEGORY_ORDER.get(a.category) ?? 0) - (CATEGORY_ORDER.get(b.category) ?? 0)),
  };
}

/** Włącza albo wyłącza e-mail albo telefon w jednej kategorii KivoTasks; kategorie innych produktów to `404`. */
export async function updateMyNotificationPreference(
  caller: Caller,
  rawCategory: string,
  rawInput: unknown,
  options: { readonly core?: PreferencesCoreClient } = {},
): Promise<NotificationPreference> {
  await requireProductAccess(caller);
  const category = NotificationCategory.safeParse(rawCategory);
  if (!category.success) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono kategorii powiadomień KivoTasks");
  }
  const input = UpdateNotificationPreferenceInput.parse(rawInput);
  const core = resolveCore(caller, options.core);
  const updated = await core.updateMyNotificationPreference({
    path: { category: category.data },
    body: input,
  });
  const preference = toPreference(updated);
  if (!preference) {
    throw new ApiFailure(503, "INTERNAL_ERROR", "MonoriseCore zwrócił nieoczekiwaną kategorię powiadomień");
  }
  return preference;
}
