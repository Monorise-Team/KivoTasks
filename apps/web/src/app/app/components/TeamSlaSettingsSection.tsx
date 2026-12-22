"use client";

import { ApiError, type SlaDurationUnit, type Team, type TeamSlaRule } from "@kivotasks/client";
import { Banner, Button, Checkbox, Select, SettingSection, Skeleton, TextField, useToast } from "@monorise-team/ui";
import { useEffect, useState, type FormEvent } from "react";
import { formatApiError } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";
import {
  SLA_UNIT_OPTIONS,
  buildSlaRuleDrafts,
  formatSlaPriority,
  formatSlaRuleDuration,
  slaRulesChanged,
  slaRulesFromDrafts,
  validateSlaRuleDraft,
  type SlaRuleDraft,
} from "../sla-ui";
import { PriorityIcon } from "./IssueBadges";

const SLA_SECTION_DESCRIPTION =
  "Czas na zamknięcie zadania według priorytetu, liczony od utworzenia albo przyjęcia z triage. Dni robocze pomijają weekendy i dni wolne firmy. Po 80% czasu osoba przypisana dostaje ostrzeżenie w skrzynce, a po terminie wpis o przekroczeniu.";

/**
 * Sekcja „SLA” w ustawieniach zespołu (etap 4e): reguła dla każdego priorytetu w godzinach albo dniach roboczych.
 * Zmiana reguł działa przy nowych zadaniach i zmianach priorytetu; istniejące terminy zostają.
 */
export function TeamSlaSettingsSection({ team, canManage }: { team: Team; canManage: boolean }) {
  const { toast } = useToast();
  const { client, markTeamManageDenied } = useKivoTasks();

  const [loaded, setLoaded] = useState<{
    readonly teamId: string;
    readonly rules: readonly TeamSlaRule[] | null;
    readonly error: string | null;
  } | null>(null);
  const [drafts, setDrafts] = useState<SlaRuleDraft[]>(() => buildSlaRuleDrafts([]));
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.teams
      .getSlaSettings(team.id)
      .then((settings) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, rules: settings.rules, error: null });
        setDrafts(buildSlaRuleDrafts(settings.rules));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, rules: null, error: formatApiError(error, "Nie udało się pobrać reguł SLA.") });
      });
    return () => {
      cancelled = true;
    };
  }, [client, team.id]);

  const current = loaded?.teamId === team.id ? loaded : null;
  const saved = current?.rules ?? null;

  if (!current) {
    return (
      <SettingSection title="Terminy SLA" description="Wczytywanie reguł SLA…">
        <div className="flex max-w-2xl flex-col gap-3" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </SettingSection>
    );
  }

  if (!saved) {
    return (
      <SettingSection title="Terminy SLA" description="Nie udało się wczytać reguł SLA tego zespołu.">
        <Banner tone="danger" message={current.error ?? "Nie udało się pobrać reguł SLA."} />
      </SettingSection>
    );
  }

  const nextRules = slaRulesFromDrafts(drafts);
  const dirty = nextRules === null || slaRulesChanged(saved, nextRules);

  const updateDraft = (priority: SlaRuleDraft["priority"], patch: Partial<SlaRuleDraft>) => {
    setDrafts((prev) => prev.map((draft) => (draft.priority === priority ? { ...draft, ...patch } : draft)));
    setSubmitError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManage || saving || nextRules === null || !dirty) return;
    setSaving(true);
    setSubmitError(null);
    try {
      const updated = await client.teams.updateSlaSettings(team.id, { rules: nextRules });
      setLoaded({ teamId: team.id, rules: updated.rules, error: null });
      setDrafts(buildSlaRuleDrafts(updated.rules));
      toast({ title: "Zapisano reguły SLA", tone: "success" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamManageDenied(team.id);
      }
      const message = formatApiError(error, "Nie udało się zapisać reguł SLA.");
      setSubmitError(message);
      toast({ title: "Nie udało się zapisać reguł SLA", description: message, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  if (!canManage) {
    return (
      <SettingSection title="Terminy SLA" description={SLA_SECTION_DESCRIPTION}>
        {saved.length === 0 ? (
          <p className="text-sm text-text-secondary">Ten zespół nie używa terminów SLA.</p>
        ) : (
          <ul className="flex max-w-xl flex-col divide-y divide-border-secondary text-sm">
            {saved.map((rule) => (
              <li key={rule.priority} className="flex items-center justify-between gap-3 py-2">
                <span className="inline-flex items-center gap-2 text-text-primary">
                  <PriorityIcon priority={rule.priority} />
                  {formatSlaPriority(rule.priority)}
                </span>
                <span className="text-text-secondary tabular-nums">{formatSlaRuleDuration(rule)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-text-tertiary">
          Reguły SLA mogą zmieniać osoby z uprawnieniem zarządzania zespołem.
        </p>
      </SettingSection>
    );
  }

  return (
    <SettingSection title="Terminy SLA" description={SLA_SECTION_DESCRIPTION}>
      {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

      <form onSubmit={(event) => void handleSubmit(event)} className="flex max-w-2xl flex-col gap-4">
        <div className="flex flex-col divide-y divide-border-secondary">
          {drafts.map((draft) => {
            const error = validateSlaRuleDraft(draft);
            const priorityLabel = formatSlaPriority(draft.priority);
            return (
              <div key={draft.priority} className="grid items-start gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_8rem_11rem]">
                <div className="flex min-h-10 items-center gap-2">
                  <PriorityIcon priority={draft.priority} />
                  <Checkbox
                    label={priorityLabel}
                    checked={draft.enabled}
                    disabled={saving}
                    onCheckedChange={(checked) => updateDraft(draft.priority, { enabled: checked === true })}
                  />
                </div>
                <TextField
                  aria-label={`Czas dla priorytetu ${priorityLabel}`}
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={draft.amount}
                  error={error ?? undefined}
                  disabled={!draft.enabled || saving}
                  onChange={(event) => updateDraft(draft.priority, { amount: event.target.value })}
                />
                <Select
                  aria-label={`Jednostka dla priorytetu ${priorityLabel}`}
                  value={draft.unit}
                  disabled={!draft.enabled || saving}
                  onChange={(event) => updateDraft(draft.priority, { unit: event.target.value as SlaDurationUnit })}
                >
                  {SLA_UNIT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </div>
            );
          })}
        </div>

        <p className="text-xs text-text-tertiary">
          Nowe reguły działają przy nowych zadaniach i zmianach priorytetu. Terminy zadań, które już mają SLA, zostają
          bez zmian. Zadania bez priorytetu nie mają SLA.
        </p>

        <div>
          <Button type="submit" variant="primary" size="sm" disabled={!dirty || nextRules === null || saving}>
            {saving ? "Zapisywanie…" : "Zapisz reguły SLA"}
          </Button>
        </div>
      </form>
    </SettingSection>
  );
}
