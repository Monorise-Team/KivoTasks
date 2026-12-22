"use client";

import { ApiError, type Team, type WorkflowState } from "@kivotasks/client";
import type { TeamGithubAutomationRule } from "@kivotasks/contracts";
import { Banner, Button, Select, SettingSection, Skeleton, useToast } from "@monorise-team/ui";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { formatApiError } from "../app-views";
import {
  GITHUB_AUTOMATION_EVENT_LABELS,
  buildGithubAutomationDrafts,
  computeDefaultGithubState,
  decodeGithubAutomationSelectValue,
  encodeGithubAutomationSelectValue,
  filterGithubAutomationStates,
  githubAutomationRulesChanged,
  type GithubAutomationRuleDraft,
} from "../github-ui";
import { WORKFLOW_CATEGORY_LABELS } from "../issue-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { StateIcon } from "./IssueBadges";

const GITHUB_AUTOMATION_DESCRIPTION =
  "Wybierz statusy zespołu, na które zadanie ma przejść po zmianie powiązanego pull requesta w GitHubie.";

const GITHUB_AUTOMATION_NOTE =
  "Statusy zmieniają tylko powiązania zamykające (nazwa gałęzi albo Fixes MAG-12) i tylko do przodu. Zamknięcie pull requesta bez scalenia niczego nie zmienia.";

/**
 * Sekcja „GitHub” w ustawieniach zespołu: automatyczne zmiany statusów dla szkicu,
 * pull requesta gotowego do przeglądu i scalonego pull requesta.
 */
export function TeamGithubSettingsSection({
  team,
  states,
  statesLoading = false,
}: {
  team: Team;
  states: readonly WorkflowState[];
  statesLoading?: boolean;
}) {
  const { toast } = useToast();
  const { client, markTeamManageDenied } = useKivoTasks();

  const [loaded, setLoaded] = useState<{
    readonly teamId: string;
    readonly rules: readonly TeamGithubAutomationRule[] | null;
    readonly error: string | null;
  } | null>(null);
  const [drafts, setDrafts] = useState<GithubAutomationRuleDraft[]>(() => buildGithubAutomationDrafts([]));
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.github
      .teamAutomation(team.id)
      .then((automation) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, rules: automation.rules, error: null });
        setDrafts(buildGithubAutomationDrafts(automation.rules));
        setSubmitError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({
          teamId: team.id,
          rules: null,
          error: formatApiError(error, "Nie udało się pobrać ustawień GitHuba."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, team.id]);

  const eligibleStates = useMemo(() => filterGithubAutomationStates(states), [states]);
  const allStatesById = useMemo(() => new Map(states.map((state) => [state.id, state])), [states]);
  const eligibleStatesById = useMemo(() => new Map(eligibleStates.map((state) => [state.id, state])), [eligibleStates]);

  const current = loaded?.teamId === team.id ? loaded : null;
  const saved = current?.rules ?? null;

  if (!current || statesLoading) {
    return (
      <SettingSection title="Automatyczne statusy z GitHuba" description="Wczytywanie ustawień GitHuba…">
        <div className="flex max-w-2xl flex-col gap-3" aria-busy="true">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      </SettingSection>
    );
  }

  if (!saved) {
    return (
      <SettingSection
        title="Automatyczne statusy z GitHuba"
        description="Nie udało się wczytać ustawień GitHuba tego zespołu."
      >
        <Banner tone="danger" message={current.error ?? "Nie udało się pobrać ustawień GitHuba."} />
      </SettingSection>
    );
  }

  const savedByEvent = new Map(saved.map((rule) => [rule.event, rule]));
  const dirty = githubAutomationRulesChanged(saved, drafts);

  const updateDraft = (
    event: GithubAutomationRuleDraft["event"],
    patch: Pick<GithubAutomationRuleDraft, "mode" | "stateId">,
  ) => {
    setDrafts((prev) => prev.map((draft) => (draft.event === event ? { ...draft, ...patch } : draft)));
    setSubmitError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || saving) return;
    setSaving(true);
    setSubmitError(null);
    try {
      const updated = await client.github.updateTeamAutomation(team.id, {
        rules: drafts.map((draft) => ({
          event: draft.event,
          mode: draft.mode,
          stateId: draft.mode === "STATE" ? draft.stateId : null,
        })),
      });
      setLoaded({ teamId: team.id, rules: updated.rules, error: null });
      setDrafts(buildGithubAutomationDrafts(updated.rules));
      toast({ title: "Zapisano ustawienia GitHuba", tone: "success" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamManageDenied(team.id);
      }
      const message = formatApiError(error, "Nie udało się zapisać ustawień GitHuba.");
      setSubmitError(message);
      toast({ title: "Nie udało się zapisać ustawień GitHuba", description: message, tone: "danger" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingSection title="Automatyczne statusy z GitHuba" description={GITHUB_AUTOMATION_DESCRIPTION}>
      {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

      <form onSubmit={(event) => void handleSubmit(event)} className="flex max-w-2xl flex-col gap-4">
        <div className="flex flex-col divide-y divide-border-secondary">
          {drafts.map((draft) => {
            const eventLabel = GITHUB_AUTOMATION_EVENT_LABELS[draft.event];
            const savedRule = savedByEvent.get(draft.event);
            const serverDefaultState =
              savedRule?.mode === "DEFAULT" && savedRule.effectiveStateId
                ? (allStatesById.get(savedRule.effectiveStateId) ?? null)
                : null;
            const defaultState = serverDefaultState ?? computeDefaultGithubState(draft.event, eligibleStates);
            const selectedState =
              draft.mode === "STATE" && draft.stateId ? (allStatesById.get(draft.stateId) ?? null) : null;
            const effectiveState =
              draft.mode === "NONE" ? null : draft.mode === "DEFAULT" ? defaultState : selectedState;
            const missingSelectedState =
              draft.mode === "STATE" && draft.stateId !== null && !eligibleStatesById.has(draft.stateId);

            return (
              <div key={draft.event} className="grid items-start gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_16rem]">
                <div className="flex flex-col gap-1">
                  <label htmlFor={`github-automation-${draft.event}`} className="text-sm font-medium text-text-primary">
                    {eventLabel}
                  </label>
                  <p className="flex items-center gap-1.5 text-xs text-text-secondary">
                    {effectiveState ? (
                      <>
                        <span>Status przejdzie na:</span>
                        <StateIcon category={effectiveState.category} color={effectiveState.color} />
                        <span className="font-medium text-text-primary">{effectiveState.name}</span>
                      </>
                    ) : draft.mode === "STATE" && draft.stateId ? (
                      <span>Wybrany status jest niedostępny w tym zespole.</span>
                    ) : (
                      <span>Status pozostanie bez zmiany.</span>
                    )}
                  </p>
                </div>

                <Select
                  id={`github-automation-${draft.event}`}
                  aria-label={eventLabel}
                  value={encodeGithubAutomationSelectValue(draft)}
                  disabled={saving}
                  onChange={(event) => updateDraft(draft.event, decodeGithubAutomationSelectValue(event.target.value))}
                >
                  <option value="DEFAULT">
                    {defaultState ? `Domyślnie (${defaultState.name})` : "Domyślnie (bez zmiany)"}
                  </option>
                  <option value="NONE">Bez zmiany</option>
                  {missingSelectedState && draft.stateId ? (
                    <option value={`STATE:${draft.stateId}`}>
                      {selectedState ? `${selectedState.name} (niedostępny)` : "Poprzednio wybrany status"}
                    </option>
                  ) : null}
                  {eligibleStates.map((state) => (
                    <option key={state.id} value={`STATE:${state.id}`}>
                      {state.name} ({WORKFLOW_CATEGORY_LABELS[state.category]})
                    </option>
                  ))}
                </Select>
              </div>
            );
          })}
        </div>

        <p className="text-xs text-text-tertiary">{GITHUB_AUTOMATION_NOTE}</p>

        <div>
          <Button type="submit" variant="primary" size="sm" disabled={!dirty || saving}>
            {saving ? "Zapisywanie…" : "Zapisz ustawienia GitHuba"}
          </Button>
        </div>
      </form>
    </SettingSection>
  );
}
