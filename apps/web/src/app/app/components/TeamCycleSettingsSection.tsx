"use client";

import { ApiError, type Team, type TeamCycleSettings } from "@kivotasks/client";
import { Banner, Button, Checkbox, ConfirmDialog, Select, SettingSection, Skeleton, useToast } from "@monorise-team/ui";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import {
  CYCLE_DURATION_OPTIONS,
  CYCLE_UPCOMING_OPTIONS,
  CYCLE_WEEKDAY_LABELS,
  DEFAULT_TEAM_CYCLE_SETTINGS,
  describeCycleSettings,
  formatCyclesCount,
  formatWeeksCount,
} from "../cycle-ui";
import { useKivoTasks } from "../KivoTasksContext";

/**
 * Sekcja „Cykle” w ustawieniach zespołu: włączenie cykli, ich długość, dzień startu
 * i liczba cykli planowanych z wyprzedzeniem. Wyłączenie wymaga potwierdzenia.
 */
export function TeamCycleSettingsSection({ team }: { team: Team }) {
  const { toast } = useToast();
  const { client, upsertTeam, markTeamManageDenied, bumpIssuesRevision } = useKivoTasks();

  const [loaded, setLoaded] = useState<{
    readonly teamId: string;
    readonly settings: TeamCycleSettings | null;
    readonly error: string | null;
  } | null>(null);
  const [draft, setDraft] = useState<TeamCycleSettings>(DEFAULT_TEAM_CYCLE_SETTINGS);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    client.cycles
      .getSettings(team.id)
      .then((settings) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, settings, error: null });
        setDraft(settings);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({
          teamId: team.id,
          settings: null,
          error: formatApiError(error, "Nie udało się pobrać ustawień cykli."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, team.id]);

  const current = loaded?.teamId === team.id ? loaded : null;
  const saved = current?.settings ?? null;

  if (!current) {
    return (
      <SettingSection title="Cykle zespołu" description="Wczytywanie ustawień cykli…">
        <div className="flex max-w-xl flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </SettingSection>
    );
  }

  if (!saved) {
    return (
      <SettingSection title="Cykle zespołu" description="Nie udało się wczytać ustawień cykli tego zespołu.">
        <Banner tone="danger" message={current.error ?? "Nie udało się pobrać ustawień cykli."} />
      </SettingSection>
    );
  }

  const dirty =
    draft.enabled !== saved.enabled ||
    (draft.enabled &&
      (draft.durationWeeks !== saved.durationWeeks ||
        draft.startWeekday !== saved.startWeekday ||
        draft.upcomingCount !== saved.upcomingCount));
  const disabling = saved.enabled && !draft.enabled;
  const reschedules =
    saved.enabled &&
    draft.enabled &&
    (draft.durationWeeks !== saved.durationWeeks || draft.startWeekday !== saved.startWeekday);
  const dropsUpcoming = saved.enabled && draft.enabled && draft.upcomingCount < saved.upcomingCount;

  const save = async () => {
    setSaving(true);
    setSubmitError(null);
    try {
      // Przy wyłączaniu zostawiamy zapisane parametry, żeby ponowne włączenie wróciło do nich
      const input = draft.enabled ? draft : { ...saved, enabled: false };
      const updated = await client.cycles.updateSettings(team.id, input);
      setLoaded({ teamId: team.id, settings: updated, error: null });
      setDraft(updated);
      upsertTeam({ ...team, cyclesEnabled: updated.enabled });
      bumpIssuesRevision();
      setConfirmDisableOpen(false);
      toast({
        title: !updated.enabled ? "Wyłączono cykle" : saved.enabled ? "Zapisano ustawienia cykli" : "Włączono cykle",
        description: updated.enabled ? describeCycleSettings(updated) : undefined,
        tone: updated.enabled ? "success" : "neutral",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamManageDenied(team.id);
      }
      const message = formatApiError(error, "Nie udało się zapisać ustawień cykli.");
      setSubmitError(message);
      setConfirmDisableOpen(false);
      toast({ title: "Nie udało się zapisać ustawień cykli", description: message, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || saving) return;
    if (disabling) {
      setConfirmDisableOpen(true);
      return;
    }
    void save();
  };

  return (
    <>
      <SettingSection
        title="Cykle zespołu"
        description="Cykle dzielą pracę zespołu na krótkie okresy o stałej długości, np. po 2 tygodnie. Gdy cykl się kończy, nieukończone zadania przechodzą same do następnego."
      >
        {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

        <form onSubmit={handleSubmit} className="flex max-w-xl flex-col gap-4">
          <Checkbox
            label="Włącz cykle dla tego zespołu"
            checked={draft.enabled}
            disabled={saving}
            onCheckedChange={(checked) => {
              setDraft((prev) => ({ ...prev, enabled: checked === true }));
              setSubmitError(null);
            }}
          />

          {draft.enabled ? (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Select
                  label="Długość cyklu"
                  value={String(draft.durationWeeks)}
                  disabled={saving}
                  onChange={(event) => setDraft((prev) => ({ ...prev, durationWeeks: Number(event.target.value) }))}
                >
                  {CYCLE_DURATION_OPTIONS.map((weeks) => (
                    <option key={weeks} value={weeks}>
                      {formatWeeksCount(weeks)}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Dzień startu"
                  value={String(draft.startWeekday)}
                  disabled={saving}
                  onChange={(event) => setDraft((prev) => ({ ...prev, startWeekday: Number(event.target.value) }))}
                >
                  {Object.entries(CYCLE_WEEKDAY_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Planuj z wyprzedzeniem"
                  value={String(draft.upcomingCount)}
                  disabled={saving}
                  onChange={(event) => setDraft((prev) => ({ ...prev, upcomingCount: Number(event.target.value) }))}
                >
                  {CYCLE_UPCOMING_OPTIONS.map((count) => (
                    <option key={count} value={count}>
                      {formatCyclesCount(count)}
                    </option>
                  ))}
                </Select>
              </div>

              <p className="text-sm text-text-secondary">{describeCycleSettings(draft)}.</p>

              {reschedules ? (
                <Banner
                  tone="neutral"
                  message="Przyszłe cykle dostaną nowe daty. Bieżący cykl kończy się w swoim dotychczasowym terminie."
                />
              ) : null}
              {dropsUpcoming ? (
                <Banner
                  tone="warning"
                  message="Nadmiarowe przyszłe cykle zostaną usunięte, a ich zadania zostaną bez cyklu."
                />
              ) : null}
            </>
          ) : disabling ? (
            <Banner
              tone="warning"
              message="Po wyłączeniu bieżący cykl zostanie zamknięty dziś, a jego nieukończone zadania zostaną bez cyklu. Przyszłe cykle zostaną usunięte."
            />
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" size="sm" disabled={!dirty || saving}>
              {saving ? "Zapisywanie…" : "Zapisz ustawienia cykli"}
            </Button>
            {saved.enabled ? (
              <Link
                href={APP_PATHS.teamCycles(team.key)}
                className="text-sm font-medium text-accent-strong hover:underline"
              >
                Przejdź do cykli zespołu
              </Link>
            ) : null}
          </div>
        </form>
      </SettingSection>

      <ConfirmDialog
        open={confirmDisableOpen}
        onOpenChange={(open) => {
          if (!open && !saving) setConfirmDisableOpen(false);
        }}
        title="Wyłączyć cykle?"
        description="Bieżący cykl zostanie zamknięty dziś, a jego nieukończone zadania zostaną bez cyklu. Przyszłe cykle zostaną usunięte. Zamknięte cykle zostaną w historii zespołu."
        confirmLabel="Wyłącz cykle"
        danger
        onConfirm={() => void save()}
      />
    </>
  );
}
