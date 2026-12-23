"use client";

import type { NotificationCategory, NotificationPreference } from "@kivotasks/client";
import { Badge, Banner, Button, EmptyState, Skeleton, Switch } from "@monorise-team/ui";
import { Bell } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { formatApiError } from "./app-views";
import { useKivoTasks } from "./KivoTasksContext";
import { applyPreferenceToggle, replacePreference, type NotificationDelivery } from "./notifications-ui";

const DELIVERIES: readonly { readonly field: NotificationDelivery; readonly label: string }[] = [
  { field: "enabled", label: "E-mail" },
  { field: "pushEnabled", label: "Telefon" },
];
const DELIVERY_COLUMN = "flex w-14 justify-center";

function PreferenceRow({
  preference,
  saving,
  onToggle,
}: {
  readonly preference: NotificationPreference;
  readonly saving: boolean;
  readonly onToggle: (delivery: NotificationDelivery, value: boolean) => void;
}) {
  const id = useId();
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 transition-colors hover:bg-row-hover">
      <div className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
        <p className="flex flex-wrap items-center gap-2 text-sm text-text-primary">
          <span id={`${id}-name`}>{preference.name}</span>
          {preference.optional ? null : <Badge tone="neutral">Obowiązkowe</Badge>}
        </p>
        <p id={`${id}-description`} className="mt-0.5 text-xs text-text-tertiary">
          {preference.description}
        </p>
      </div>
      <div className="ml-auto flex shrink-0">
        {DELIVERIES.map(({ field, label }) => {
          const checked = preference[field];
          return (
            <span key={field} className={DELIVERY_COLUMN}>
              {checked === null ? null : (
                <>
                  <span id={`${id}-${field}`} className="sr-only">
                    {label}
                  </span>
                  <Switch
                    aria-labelledby={`${id}-name ${id}-${field}`}
                    aria-describedby={`${id}-description`}
                    checked={checked}
                    disabled={!preference.optional || saving}
                    onCheckedChange={(next) => onToggle(field, next)}
                  />
                </>
              )}
            </span>
          );
        })}
      </div>
    </li>
  );
}

/**
 * Osobista strona ustawień powiadomień (`/settings/notifications`): e-mail i telefon osobno w każdej kategorii,
 * zapisywane w MonoriseCore (K-14, ADR-0124).
 */
export function NotificationsView() {
  const { client } = useKivoTasks();

  const [reloadTick, setReloadTick] = useState(0);
  const [listState, setListState] = useState<{
    readonly tick: number;
    readonly preferences: NotificationPreference[];
    readonly error: string | null;
  } | null>(null);
  const [savingCategories, setSavingCategories] = useState<ReadonlySet<NotificationCategory>>(() => new Set());
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.notificationPreferences
      .list()
      .then((result) => {
        if (cancelled) return;
        setListState({ tick: reloadTick, preferences: result.preferences, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setListState({
          tick: reloadTick,
          preferences: [],
          error: formatApiError(error, "Nie udało się wczytać ustawień powiadomień."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, reloadTick]);

  const loading = listState === null || listState.tick !== reloadTick;
  const preferences = listState?.tick === reloadTick ? listState.preferences : [];
  const loadError = listState?.tick === reloadTick ? listState.error : null;

  const handleToggle = async (preference: NotificationPreference, delivery: NotificationDelivery, next: boolean) => {
    if (!preference.optional || savingCategories.has(preference.category)) {
      return;
    }

    setSaveError(null);
    setSavingCategories((prev) => new Set(prev).add(preference.category));
    setListState((prev) =>
      prev && prev.tick === reloadTick
        ? { ...prev, preferences: applyPreferenceToggle(prev.preferences, preference.category, delivery, next) }
        : prev,
    );

    try {
      const updated = await client.notificationPreferences.update(preference.category, { [delivery]: next });
      setListState((prev) =>
        prev && prev.tick === reloadTick
          ? { ...prev, preferences: replacePreference(prev.preferences, updated) }
          : prev,
      );
    } catch (error) {
      setListState((prev) =>
        prev && prev.tick === reloadTick
          ? { ...prev, preferences: replacePreference(prev.preferences, preference) }
          : prev,
      );
      setSaveError(formatApiError(error, "Nie udało się zapisać ustawienia. Spróbuj ponownie."));
    } finally {
      setSavingCategories((prev) => {
        const rest = new Set(prev);
        rest.delete(preference.category);
        return rest;
      });
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {saveError ? <Banner tone="danger" message={saveError} onDismiss={() => setSaveError(null)} /> : null}

      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie ustawień powiadomień">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : loadError ? (
        <div className="flex flex-col gap-3">
          <Banner tone="danger" message={loadError} />
          <div>
            <Button type="button" variant="secondary" size="sm" onClick={() => setReloadTick((prev) => prev + 1)}>
              Spróbuj ponownie
            </Button>
          </div>
        </div>
      ) : preferences.length === 0 ? (
        <EmptyState icon={<Bell aria-hidden />} title="Brak kategorii powiadomień." />
      ) : (
        <div className="overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45">
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2 border-b border-border-secondary px-4 py-2.5 text-xs text-text-tertiary">
            <p className="min-w-0 flex-1 basis-40">
              Powiadomienia na telefon działają, gdy włączysz je w aplikacji KivoTasks na telefonie.
            </p>
            <div className="ml-auto flex shrink-0" aria-hidden>
              {DELIVERIES.map(({ field, label }) => (
                <span key={field} className={DELIVERY_COLUMN}>
                  {label}
                </span>
              ))}
            </div>
          </div>
          <ul aria-label="Kategorie powiadomień" className="flex flex-col divide-y divide-border-secondary">
            {preferences.map((preference) => (
              <PreferenceRow
                key={preference.category}
                preference={preference}
                saving={savingCategories.has(preference.category)}
                onToggle={(delivery, next) => void handleToggle(preference, delivery, next)}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
