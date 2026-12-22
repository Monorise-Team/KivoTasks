"use client";

import { ApiError, type Team } from "@kivotasks/client";
import {
  SLACK_NOTIFICATION_EVENTS,
  type SlackChannelOption,
  type SlackNotificationEvent,
  type TeamSlackSettings,
} from "@kivotasks/contracts";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  SearchField,
  Select,
  SettingSection,
  Skeleton,
  useToast,
} from "@monorise-team/ui";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";
import {
  SLACK_CHANNEL_PAUSE_MESSAGES,
  SLACK_NOTIFICATION_EVENT_LABELS,
  filterSlackChannels,
  normalizeSlackNotificationEvents,
  teamSlackChannelChanged,
  toggleSlackNotificationEvent,
  validateSlackChannelSelection,
} from "../slack-ui";

const SLACK_SECTION_DESCRIPTION = "Powiadomienia o zadaniach zespołu wysyłane na wybrany kanał w Slacku.";

const SLACK_VISIBILITY_NOTICE =
  "Wiadomości zobaczą wszystkie osoby na kanale, także bez dostępu do KivoTasks. Zawierają identyfikator, tytuł, status i osobę przypisaną, bez opisu.";

/**
 * Sekcja „Slack” w ustawieniach zespołu (etap 4h-1c, ADR-0114): wybór przestrzeni,
 * kanału i zdarzeń powiadomień dla `teams.manage` oraz podgląd tylko do odczytu dla pozostałych osób.
 */
export function TeamSlackSettingsSection({ team, canManage }: { team: Team; canManage: boolean }) {
  const { toast } = useToast();
  const { client, markTeamManageDenied } = useKivoTasks();

  const workspaceSelectId = useId();
  const channelSearchId = useId();
  const listboxRef = useRef<HTMLDivElement | null>(null);

  const [loaded, setLoaded] = useState<{
    readonly teamId: string;
    readonly settings: TeamSlackSettings | null;
    readonly error: string | null;
  } | null>(null);

  const [installationId, setInstallationId] = useState("");
  const [channelId, setChannelId] = useState("");
  const [events, setEvents] = useState<SlackNotificationEvent[]>([]);
  const [channelQuery, setChannelQuery] = useState("");

  const [channelsState, setChannelsState] = useState<{
    readonly teamId: string;
    readonly installationId: string;
    readonly channels: readonly SlackChannelOption[] | null;
    readonly error: string | null;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.slack
      .teamSettings(team.id)
      .then((settings) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, settings, error: null });
        setInstallationId(settings.channel?.installationId ?? settings.installations[0]?.id ?? "");
        setChannelId(settings.channel?.channelId ?? "");
        setEvents(settings.channel ? normalizeSlackNotificationEvents(settings.channel.events) : []);
        setChannelQuery("");
        setSubmitError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({
          teamId: team.id,
          settings: null,
          error: formatApiError(error, "Nie udało się pobrać ustawień Slacka."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, team.id]);

  const current = loaded?.teamId === team.id ? loaded : null;
  const saved = current?.settings ?? null;

  useEffect(() => {
    if (!canManage || !saved || !installationId || saved.installations.length === 0) return;
    let cancelled = false;
    client.slack
      .teamChannels(team.id, installationId)
      .then((result) => {
        if (cancelled) return;
        setChannelsState({
          teamId: team.id,
          installationId,
          channels: result.channels,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setChannelsState({
          teamId: team.id,
          installationId,
          channels: null,
          error: formatApiError(error, "Nie udało się pobrać listy kanałów ze Slacka."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [canManage, client, saved, team.id, installationId]);

  const currentChannels =
    channelsState && channelsState.teamId === team.id && channelsState.installationId === installationId
      ? channelsState
      : null;

  const filteredChannels = useMemo(
    () => (currentChannels?.channels ? filterSlackChannels(currentChannels.channels, channelQuery) : []),
    [currentChannels, channelQuery],
  );

  if (!current) {
    return (
      <SettingSection title="Slack" description="Wczytywanie ustawień Slacka…">
        <div className="flex max-w-2xl flex-col gap-3" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-10 w-48" />
        </div>
      </SettingSection>
    );
  }

  if (!saved) {
    return (
      <SettingSection title="Slack" description="Nie udało się wczytać ustawień Slacka tego zespołu.">
        <Banner tone="danger" message={current.error ?? "Nie udało się pobrać ustawień Slacka."} />
      </SettingSection>
    );
  }

  if (saved.installations.length === 0) {
    return (
      <SettingSection title="Slack" description={SLACK_SECTION_DESCRIPTION}>
        <div className="flex max-w-2xl flex-col gap-3">
          <p className="text-sm text-text-secondary">
            Firma nie ma jeszcze połączonej przestrzeni Slack. Przejdź do strony{" "}
            <Link href={APP_PATHS.settingsIntegrations} className="font-medium text-accent-strong hover:underline">
              Integracje
            </Link>
            , aby połączyć Slacka.
          </p>
          <p className="text-xs text-text-tertiary">{SLACK_VISIBILITY_NOTICE}</p>
        </div>
      </SettingSection>
    );
  }

  const savedChannel = saved.channel;
  const pauseWarning = savedChannel?.pausedReason ? SLACK_CHANNEL_PAUSE_MESSAGES[savedChannel.pausedReason] : null;

  if (!canManage) {
    return (
      <SettingSection title="Slack" description={SLACK_SECTION_DESCRIPTION}>
        <div className="flex max-w-2xl flex-col gap-4">
          {pauseWarning ? <Banner tone="warning" message={pauseWarning} /> : null}

          {!savedChannel ? (
            <p className="text-sm text-text-secondary">Powiadomienia zespołu na Slacku są wyłączone.</p>
          ) : (
            <dl className="flex flex-col gap-3 rounded-row border border-border-primary bg-bg-secondary/50 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-text-secondary">Przestrzeń</dt>
                <dd className="font-medium text-text-primary">{savedChannel.slackTeamName}</dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-text-secondary">Kanał</dt>
                <dd className="flex items-center gap-2 font-medium text-text-primary">
                  <span>#{savedChannel.channelName}</span>
                  {savedChannel.isPrivate ? <Badge tone="neutral">prywatny</Badge> : null}
                </dd>
              </div>
              <div className="flex flex-col gap-1.5">
                <dt className="text-text-secondary">Zdarzenia</dt>
                <dd>
                  <ul className="flex flex-wrap gap-1.5">
                    {normalizeSlackNotificationEvents(savedChannel.events).map((event) => (
                      <li key={event}>
                        <Badge tone="neutral">{SLACK_NOTIFICATION_EVENT_LABELS[event]}</Badge>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            </dl>
          )}

          <p className="text-xs text-text-tertiary">{SLACK_VISIBILITY_NOTICE}</p>
        </div>
      </SettingSection>
    );
  }

  const selectedFromList = currentChannels?.channels?.find((item) => item.id === channelId) ?? null;
  const fallbackSavedChannel =
    savedChannel && savedChannel.installationId === installationId && savedChannel.channelId === channelId
      ? {
          id: savedChannel.channelId,
          name: savedChannel.channelName,
          isPrivate: savedChannel.isPrivate,
          unavailable: currentChannels?.channels ? !selectedFromList : false,
        }
      : null;

  const selectedChannelDisplay = selectedFromList ? { ...selectedFromList, unavailable: false } : fallbackSavedChannel;

  const dirty = teamSlackChannelChanged(savedChannel, { installationId, channelId, events });

  const handleWorkspaceChange = (nextInstallationId: string) => {
    setInstallationId(nextInstallationId);
    setChannelQuery("");
    setSubmitError(null);
    if (savedChannel && savedChannel.installationId === nextInstallationId) {
      setChannelId(savedChannel.channelId);
    } else {
      setChannelId("");
    }
  };

  const handleToggleEvent = (event: SlackNotificationEvent, checked: boolean) => {
    setEvents((prev) => toggleSlackNotificationEvent(prev, event, checked));
    setSubmitError(null);
  };

  const handleListboxKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const container = listboxRef.current;
    if (!container) return;
    const options = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="option"]'));
    if (options.length === 0) return;
    const activeIndex = options.findIndex((button) => button === document.activeElement);
    if (activeIndex === -1) return;
    event.preventDefault();
    const nextIndex =
      event.key === "ArrowDown"
        ? (activeIndex + 1) % options.length
        : (activeIndex - 1 + options.length) % options.length;
    options[nextIndex]?.focus();
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || removing) return;
    const validationError = validateSlackChannelSelection({ installationId, channelId, events });
    if (validationError) {
      setSubmitError(validationError);
      return;
    }
    setSaving(true);
    setSubmitError(null);
    try {
      const updated = await client.slack.updateTeamChannel(team.id, {
        installationId,
        channelId,
        events: normalizeSlackNotificationEvents(events),
      });
      setLoaded({ teamId: team.id, settings: updated, error: null });
      setInstallationId(updated.channel?.installationId ?? installationId);
      setChannelId(updated.channel?.channelId ?? channelId);
      setEvents(updated.channel ? normalizeSlackNotificationEvents(updated.channel.events) : events);
      toast({ title: "Zapisano ustawienia Slacka", tone: "success" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamManageDenied(team.id);
      }
      const message = formatApiError(error, "Nie udało się zapisać ustawień Slacka.");
      setSubmitError(message);
      toast({ title: "Nie udało się zapisać ustawień Slacka", description: message, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  const handleDisable = async () => {
    if (!savedChannel || saving || removing) return;
    setRemoving(true);
    setSubmitError(null);
    try {
      await client.slack.removeTeamChannel(team.id);
      setLoaded((prev) =>
        prev?.settings
          ? {
              ...prev,
              settings: {
                ...prev.settings,
                channel: null,
              },
            }
          : prev,
      );
      setChannelId("");
      setEvents([]);
      toast({ title: "Wyłączono powiadomienia na Slacku", tone: "neutral" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamManageDenied(team.id);
      }
      const message = formatApiError(error, "Nie udało się wyłączyć powiadomień na Slacku.");
      setSubmitError(message);
      toast({ title: "Nie udało się wyłączyć powiadomień na Slacku", description: message, tone: "danger" });
    } finally {
      setRemoving(false);
    }
  };

  const selectedWorkspaceName =
    saved.installations.find((item) => item.id === installationId)?.teamName ?? saved.installations[0]?.teamName ?? "";

  return (
    <SettingSection title="Slack" description={SLACK_SECTION_DESCRIPTION}>
      <div className="flex max-w-2xl flex-col gap-4">
        {pauseWarning ? <Banner tone="warning" message={pauseWarning} /> : null}
        {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-5">
          {saved.installations.length > 1 ? (
            <Select
              id={workspaceSelectId}
              label="Przestrzeń Slack"
              value={installationId}
              disabled={saving || removing}
              onChange={(event) => handleWorkspaceChange(event.target.value)}
            >
              {saved.installations.map((inst) => (
                <option key={inst.id} value={inst.id}>
                  {inst.teamName}
                </option>
              ))}
            </Select>
          ) : (
            <div className="flex flex-col gap-1">
              <span className="text-sm text-text-secondary">Przestrzeń Slack</span>
              <p className="text-sm font-medium text-text-primary">{selectedWorkspaceName}</p>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={channelSearchId} className="text-sm text-text-secondary">
                Kanał Slack
              </label>
              {selectedChannelDisplay ? (
                <div className="flex items-center gap-1.5 text-xs text-text-primary">
                  <span className="text-text-tertiary">Wybrany:</span>
                  <span className="font-medium">#{selectedChannelDisplay.name}</span>
                  {selectedChannelDisplay.isPrivate ? <Badge tone="neutral">prywatny</Badge> : null}
                  {selectedChannelDisplay.unavailable ? <Badge tone="warning">niedostępny</Badge> : null}
                </div>
              ) : (
                <span className="text-xs text-text-tertiary">Nie wybrano kanału</span>
              )}
            </div>

            <SearchField
              id={channelSearchId}
              value={channelQuery}
              placeholder="Szukaj kanału po nazwie…"
              aria-label="Szukaj kanału Slack"
              disabled={saving || removing}
              onChange={(event) => setChannelQuery(event.target.value)}
            />

            {!currentChannels ? (
              <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie kanałów Slack">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ) : currentChannels.error || !currentChannels.channels ? (
              <Banner
                tone="danger"
                message={currentChannels.error ?? "Nie udało się pobrać listy kanałów ze Slacka."}
              />
            ) : currentChannels.channels.length === 0 ? (
              <p className="text-xs text-text-secondary">
                Nie znaleziono dostępnych kanałów w tej przestrzeni Slack. Dla kanału prywatnego dodaj najpierw
                aplikację KivoTasks do tego kanału w Slacku.
              </p>
            ) : filteredChannels.length === 0 ? (
              <p className="text-xs text-text-tertiary">Żaden kanał nie pasuje do wpisanej nazwy.</p>
            ) : (
              <div
                ref={listboxRef}
                role="listbox"
                aria-label="Dostępne kanały Slack"
                onKeyDown={handleListboxKeyDown}
                className="flex max-h-56 flex-col divide-y divide-border-secondary overflow-y-auto rounded-row border border-border-primary bg-bg-primary/90"
              >
                {filteredChannels.map((channel) => {
                  const selected = channel.id === channelId;
                  return (
                    <button
                      key={channel.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      disabled={saving || removing}
                      onClick={() => {
                        setChannelId(channel.id);
                        setSubmitError(null);
                      }}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-bg-hover disabled:opacity-60 ${
                        selected ? "bg-bg-secondary font-medium text-text-primary" : "text-text-secondary"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-text-primary">#{channel.name}</span>
                        {channel.isPrivate ? (
                          <Badge tone="neutral" className="shrink-0">
                            prywatny
                          </Badge>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-xs font-medium text-accent-strong">
                        {selected ? "Wybrany" : "Wybierz"}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <fieldset className="flex flex-col gap-2.5">
            <legend className="text-sm text-text-secondary">Powiadomienia o zdarzeniach</legend>
            <div className="flex flex-col gap-2 pt-1">
              {SLACK_NOTIFICATION_EVENTS.map((eventKey) => (
                <Checkbox
                  key={eventKey}
                  label={SLACK_NOTIFICATION_EVENT_LABELS[eventKey]}
                  checked={events.includes(eventKey)}
                  disabled={saving || removing}
                  onCheckedChange={(checked) => handleToggleEvent(eventKey, checked === true)}
                />
              ))}
            </div>
          </fieldset>

          <Banner tone="neutral" message={SLACK_VISIBILITY_NOTICE} />

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={!dirty || saving || removing}>
              {saving ? "Zapisywanie…" : "Zapisz"}
            </Button>
            {savedChannel ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving || removing}
                onClick={() => void handleDisable()}
              >
                {removing ? "Wyłączanie…" : "Wyłącz powiadomienia"}
              </Button>
            ) : null}
          </div>
        </form>
      </div>
    </SettingSection>
  );
}
