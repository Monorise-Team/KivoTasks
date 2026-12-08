"use client";

import { ApiError, type Team, type TeamArchiveSettings } from "@kivotasks/client";
import { Banner, Button, Select, SettingSection, Skeleton, useToast } from "@monorise-team/ui";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import {
  TEAM_ARCHIVE_MONTHS,
  formatArchiveMonthsAfter,
  formatArchivedIssuesCount,
  parseTeamArchiveMonths,
  type TeamArchiveMonths,
} from "../issue-archive-ui";
import { useKivoTasks } from "../KivoTasksContext";

/**
 * Sekcja „Archiwum” w ustawieniach zespołu: czas samoczynnej archiwizacji zamkniętych zadań,
 * opcjonalne anulowanie starych zadań z backlogu oraz odnośnik do archiwum zespołu.
 */
export function TeamArchiveSettingsSection({ team, canManage }: { team: Team; canManage: boolean }) {
  const { toast } = useToast();
  const { client, markTeamManageDenied } = useKivoTasks();

  const [loaded, setLoaded] = useState<{
    readonly teamId: string;
    readonly settings: TeamArchiveSettings | null;
    readonly error: string | null;
  } | null>(null);
  const [draftAutoArchiveMonths, setDraftAutoArchiveMonths] = useState<TeamArchiveMonths>(6);
  const [draftAutoCloseMonths, setDraftAutoCloseMonths] = useState<TeamArchiveMonths | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.teams
      .getArchiveSettings(team.id)
      .then((settings) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, settings, error: null });
        setDraftAutoArchiveMonths(settings.autoArchiveMonths);
        setDraftAutoCloseMonths(settings.autoCloseMonths);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({
          teamId: team.id,
          settings: null,
          error: formatApiError(error, "Nie udało się pobrać ustawień archiwum."),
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
      <SettingSection title="Archiwum zespołu" description="Wczytywanie ustawień archiwum…">
        <div className="flex max-w-xl flex-col gap-3" aria-busy="true">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </SettingSection>
    );
  }

  if (!saved) {
    return (
      <SettingSection title="Archiwum zespołu" description="Nie udało się wczytać ustawień archiwum tego zespołu.">
        <Banner tone="danger" message={current.error ?? "Nie udało się pobrać ustawień archiwum."} />
      </SettingSection>
    );
  }

  const dirty = draftAutoArchiveMonths !== saved.autoArchiveMonths || draftAutoCloseMonths !== saved.autoCloseMonths;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManage || !dirty || saving) return;
    setSaving(true);
    setSubmitError(null);
    try {
      const updated = await client.teams.updateArchiveSettings(team.id, {
        autoArchiveMonths: draftAutoArchiveMonths,
        autoCloseMonths: draftAutoCloseMonths,
      });
      setLoaded({ teamId: team.id, settings: updated, error: null });
      setDraftAutoArchiveMonths(updated.autoArchiveMonths);
      setDraftAutoCloseMonths(updated.autoCloseMonths);
      toast({ title: "Zapisano ustawienia archiwum", tone: "success" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamManageDenied(team.id);
      }
      const message = formatApiError(error, "Nie udało się zapisać ustawień archiwum.");
      setSubmitError(message);
      toast({ title: "Nie udało się zapisać ustawień archiwum", description: message, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingSection
      title="Archiwum zespołu"
      description="Zamknięte i anulowane zadania trafiają samoczynnie do archiwum po wybranym czasie. Zadania w archiwum znikają z list i tablic, ale pozostają w wyszukiwarce i można je przywrócić."
    >
      {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

      <form onSubmit={(event) => void handleSubmit(event)} className="flex max-w-xl flex-col gap-4">
        <p className="text-sm text-text-secondary">
          W archiwum:{" "}
          <span className="font-medium text-text-primary">{formatArchivedIssuesCount(saved.archivedCount)}</span>.
        </p>

        <Select
          label="Archiwizuj zamknięte zadania po"
          value={String(draftAutoArchiveMonths)}
          disabled={!canManage || saving}
          onChange={(event) => {
            const parsed = parseTeamArchiveMonths(event.target.value);
            if (parsed !== null) {
              setDraftAutoArchiveMonths(parsed);
            }
            setSubmitError(null);
          }}
        >
          {TEAM_ARCHIVE_MONTHS.map((months) => (
            <option key={months} value={months}>
              {formatArchiveMonthsAfter(months)}
            </option>
          ))}
        </Select>

        <Select
          label="Anuluj zadania z backlogu bez zmian po"
          hint="Zadania z backlogu bez zmian przez wybrany czas zostaną przeniesione do statusu anulowanego w zespole."
          value={draftAutoCloseMonths === null ? "" : String(draftAutoCloseMonths)}
          disabled={!canManage || saving}
          onChange={(event) => {
            setDraftAutoCloseMonths(parseTeamArchiveMonths(event.target.value));
            setSubmitError(null);
          }}
        >
          <option value="">Nigdy</option>
          {TEAM_ARCHIVE_MONTHS.map((months) => (
            <option key={months} value={months}>
              {formatArchiveMonthsAfter(months)}
            </option>
          ))}
        </Select>

        {!canManage ? (
          <p className="text-xs text-text-tertiary">
            Ustawienia archiwum mogą zmieniać osoby z uprawnieniem zarządzania zespołem.
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          {canManage ? (
            <Button type="submit" variant="primary" size="sm" disabled={!dirty || saving}>
              {saving ? "Zapisywanie…" : "Zapisz ustawienia archiwum"}
            </Button>
          ) : null}
          <Link
            href={APP_PATHS.teamArchive(team.key)}
            className="text-sm font-medium text-accent-strong hover:underline"
          >
            Przejdź do archiwum zespołu
          </Link>
        </div>
      </form>
    </SettingSection>
  );
}
