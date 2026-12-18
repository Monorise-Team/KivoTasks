"use client";

import type { EmailNotificationCategory, EmailNotificationPreference } from "@kivotasks/client";
import { Badge, Banner, Button, Card, EmptyState, Skeleton, Switch } from "@monorise-team/ui";
import { Mail } from "lucide-react";
import { useEffect, useState } from "react";
import { formatApiError } from "./app-views";
import { useKivoTasks } from "./KivoTasksContext";
import { applyEmailPreferenceToggle, replaceEmailPreference } from "./notifications-ui";

/**
 * Osobista strona ustawień powiadomień e-mail (`/notifications`): włączanie i wyłączanie kategorii
 * powiadomień w MonoriseCore (K-14).
 */
export function EmailNotificationsView() {
  const { client } = useKivoTasks();

  const [reloadTick, setReloadTick] = useState(0);
  const [listState, setListState] = useState<{
    readonly tick: number;
    readonly preferences: EmailNotificationPreference[];
    readonly error: string | null;
  } | null>(null);
  const [savingCategories, setSavingCategories] = useState<ReadonlySet<EmailNotificationCategory>>(() => new Set());
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.emailNotifications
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
          error: formatApiError(error, "Nie udało się wczytać ustawień powiadomień e-mail."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, reloadTick]);

  const loading = listState === null || listState.tick !== reloadTick;
  const preferences = listState?.tick === reloadTick ? listState.preferences : [];
  const loadError = listState?.tick === reloadTick ? listState.error : null;

  const handleToggle = async (preference: EmailNotificationPreference, nextEnabled: boolean) => {
    if (!preference.optional || savingCategories.has(preference.category)) {
      return;
    }

    const previousEnabled = preference.enabled;
    setSaveError(null);
    setSavingCategories((prev) => {
      const next = new Set(prev);
      next.add(preference.category);
      return next;
    });
    setListState((prev) =>
      prev && prev.tick === reloadTick
        ? { ...prev, preferences: applyEmailPreferenceToggle(prev.preferences, preference.category, nextEnabled) }
        : prev,
    );

    try {
      const updated = await client.emailNotifications.update(preference.category, { enabled: nextEnabled });
      setListState((prev) =>
        prev && prev.tick === reloadTick
          ? { ...prev, preferences: replaceEmailPreference(prev.preferences, updated) }
          : prev,
      );
    } catch (error) {
      setListState((prev) =>
        prev && prev.tick === reloadTick
          ? { ...prev, preferences: applyEmailPreferenceToggle(prev.preferences, preference.category, previousEnabled) }
          : prev,
      );
      setSaveError(formatApiError(error, "Nie udało się zapisać ustawienia. Spróbuj ponownie."));
    } finally {
      setSavingCategories((prev) => {
        const next = new Set(prev);
        next.delete(preference.category);
        return next;
      });
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">Powiadomienia e-mail</h1>
        <p className="text-sm text-text-secondary">
          Wybierz, o czym KivoTasks ma Cię informować e-mailem. Wpisy w skrzynce pojawiają się zawsze. Te same
          ustawienia są w Portalu Monorise.
        </p>
      </div>

      <Card surface="middle" className="p-6">
        <div className="flex flex-col gap-4">
          {saveError ? <Banner tone="danger" message={saveError} onDismiss={() => setSaveError(null)} /> : null}

          {loading ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie ustawień powiadomień e-mail">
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
            <EmptyState icon={<Mail aria-hidden />} title="Brak kategorii powiadomień." />
          ) : (
            <ul
              aria-label="Kategorie powiadomień e-mail"
              className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
            >
              {preferences.map((preference) => {
                const saving = savingCategories.has(preference.category);
                return (
                  <li
                    key={preference.category}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-row-hover"
                  >
                    <Switch
                      label={
                        preference.optional ? (
                          preference.name
                        ) : (
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <span>{preference.name}</span>
                            <Badge tone="neutral">Obowiązkowe</Badge>
                          </span>
                        )
                      }
                      description={preference.description}
                      checked={preference.enabled}
                      disabled={!preference.optional || saving}
                      className="w-full"
                      onCheckedChange={(checked) => void handleToggle(preference, checked)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>
    </div>
  );
}
