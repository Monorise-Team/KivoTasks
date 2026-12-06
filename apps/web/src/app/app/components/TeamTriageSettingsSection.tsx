"use client";

import { ApiError, type Team, type TeamTriageSettings } from "@kivotasks/client";
import { Banner, Button, Checkbox, SettingSection, Skeleton, useToast } from "@monorise-team/ui";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";
import { formatTriagePendingCount } from "../triage-ui";

/**
 * Sekcja „Triage” w ustawieniach zespołu (ADR-0108): zespół przyjmuje zgłoszenia od osób spoza zespołu
 * do kolejki triage. Wyłączenie jest możliwe dopiero, gdy kolejka jest pusta.
 */
export function TeamTriageSettingsSection({ team }: { team: Team }) {
  const { toast } = useToast();
  const { client, upsertTeam, markTeamManageDenied, bumpIssuesRevision } = useKivoTasks();

  const [loaded, setLoaded] = useState<{
    readonly teamId: string;
    readonly settings: TeamTriageSettings | null;
    readonly error: string | null;
  } | null>(null);
  const [draftEnabled, setDraftEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.teams
      .getTriageSettings(team.id)
      .then((settings) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, settings, error: null });
        setDraftEnabled(settings.enabled);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({
          teamId: team.id,
          settings: null,
          error: formatApiError(error, "Nie udało się pobrać ustawień triage."),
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
      <SettingSection title="Triage zespołu" description="Wczytywanie ustawień triage…">
        <div className="flex max-w-xl flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-10 w-full" />
        </div>
      </SettingSection>
    );
  }

  if (!saved) {
    return (
      <SettingSection title="Triage zespołu" description="Nie udało się wczytać ustawień triage tego zespołu.">
        <Banner tone="danger" message={current.error ?? "Nie udało się pobrać ustawień triage."} />
      </SettingSection>
    );
  }

  const dirty = draftEnabled !== saved.enabled;
  const disablingWithPending = saved.enabled && !draftEnabled && saved.pendingCount > 0;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || saving || disablingWithPending) return;
    setSaving(true);
    setSubmitError(null);
    try {
      const updated = await client.teams.updateTriageSettings(team.id, { enabled: draftEnabled });
      setLoaded({ teamId: team.id, settings: updated, error: null });
      setDraftEnabled(updated.enabled);
      upsertTeam({ ...team, triageEnabled: updated.enabled });
      bumpIssuesRevision();
      toast({
        title: updated.enabled ? "Włączono triage" : "Wyłączono triage",
        description: updated.enabled
          ? `Osoby spoza zespołu mogą teraz zgłaszać sprawy do zespołu ${team.key}.`
          : undefined,
        tone: updated.enabled ? "success" : "neutral",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamManageDenied(team.id);
      }
      const message = formatApiError(error, "Nie udało się zapisać ustawień triage.");
      setSubmitError(message);
      toast({ title: "Nie udało się zapisać ustawień triage", description: message, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingSection
      title="Triage zespołu"
      description="Triage to kolejka zgłoszeń od osób spoza zespołu, np. błąd zauważony przez inny dział. Zespół przegląda każde zgłoszenie i przyjmuje je do pracy, oznacza jako duplikat albo odrzuca. Zgłaszający widzi tylko własne zgłoszenie."
    >
      {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

      <form onSubmit={(event) => void handleSubmit(event)} className="flex max-w-xl flex-col gap-4">
        <Checkbox
          label="Przyjmuj zgłoszenia od osób spoza zespołu"
          checked={draftEnabled}
          disabled={saving}
          onCheckedChange={(checked) => {
            setDraftEnabled(checked === true);
            setSubmitError(null);
          }}
        />

        {saved.enabled ? (
          <p className="text-sm text-text-secondary">
            W kolejce: {formatTriagePendingCount(saved.pendingCount)}. Członkowie zespołu tworzą zadania jak dotąd, bez
            triage.
          </p>
        ) : draftEnabled ? (
          <p className="text-sm text-text-secondary">
            Po zapisaniu zespół dostanie status „Triage”, a w pasku bocznym pojawi się kolejka zgłoszeń.
          </p>
        ) : null}

        {disablingWithPending ? (
          <Banner
            tone="warning"
            message={`Najpierw rozpatrz zgłoszenia w kolejce (${formatTriagePendingCount(saved.pendingCount)}). Triage można wyłączyć, gdy kolejka jest pusta.`}
          />
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" size="sm" disabled={!dirty || saving || disablingWithPending}>
            {saving ? "Zapisywanie…" : "Zapisz ustawienia triage"}
          </Button>
          {saved.enabled ? (
            <Link
              href={APP_PATHS.teamTriage(team.key)}
              className="text-sm font-medium text-accent-strong hover:underline"
            >
              Przejdź do kolejki triage
            </Link>
          ) : null}
        </div>
      </form>
    </SettingSection>
  );
}
