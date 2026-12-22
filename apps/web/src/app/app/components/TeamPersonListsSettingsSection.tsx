"use client";

import { ApiError, type IssueTemplate, type PersonListKind, type PersonListRule, type Team } from "@kivotasks/client";
import { Banner, Select, SettingSection, Skeleton, useToast } from "@monorise-team/ui";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { sortIssueTemplates } from "../issue-template-ui";
import { useKivoTasks } from "../KivoTasksContext";
import {
  PERSON_LIST_COMPANY_WIDE_HINT,
  PERSON_LIST_DISABLED_LABEL,
  PERSON_LIST_NO_TEMPLATES_PREFIX,
  PERSON_LISTS_SECTION_DESCRIPTION,
  PERSON_LISTS_SECTION_TITLE,
  buildPersonListTemplateOptions,
  formatPersonListRuleSavedToast,
  formatPersonListTemplateSummary,
  getPersonListRuleMeta,
} from "../person-lists-ui";

interface LoadedPersonListsState {
  readonly teamId: string;
  readonly rules: readonly PersonListRule[] | null;
  readonly templates: readonly IssueTemplate[];
  readonly error: string | null;
}

/**
 * Sekcja „Przyjęcia i odejścia” w ustawieniach zespołu (etap 5b, K-07, ADR-0123):
 * wiąże trzy zdarzenia kadrowe z szablonami zadań zespołu i zapisuje każdą zmianę od razu.
 */
export function TeamPersonListsSettingsSection({
  team,
  canManage,
  onOpenTemplates,
}: {
  team: Team;
  canManage: boolean;
  onOpenTemplates?: () => void;
}) {
  const { toast } = useToast();
  const { client, markTeamManageDenied } = useKivoTasks();
  const idPrefix = useId();

  const teamIdRef = useRef(team.id);
  useEffect(() => {
    teamIdRef.current = team.id;
  }, [team.id]);

  const [loaded, setLoaded] = useState<LoadedPersonListsState | null>(null);
  const [savingState, setSavingState] = useState<{
    readonly teamId: string;
    readonly kinds: ReadonlySet<PersonListKind>;
  } | null>(null);
  const [submitErrorState, setSubmitErrorState] = useState<{
    readonly teamId: string;
    readonly message: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = canManage
      ? Promise.all([client.teams.getPersonListRules(team.id), client.issueTemplates.list(team.id)]).then(
          ([rulesRes, templatesRes]) => ({
            rules: rulesRes.rules,
            templates: sortIssueTemplates(templatesRes.templates),
          }),
        )
      : client.teams.getPersonListRules(team.id).then((rulesRes) => ({
          rules: rulesRes.rules,
          templates: [] as IssueTemplate[],
        }));

    load
      .then(({ rules, templates }) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, rules, templates, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({
          teamId: team.id,
          rules: null,
          templates: [],
          error: formatApiError(error, "Nie udało się pobrać ustawień przyjęć i odejść."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [client, team.id, canManage]);

  const current = loaded?.teamId === team.id ? loaded : null;
  const savedRules = current?.rules ?? null;
  const templates = current?.templates ?? [];
  const savingKinds = savingState?.teamId === team.id ? savingState.kinds : null;
  const submitError = submitErrorState?.teamId === team.id ? submitErrorState.message : null;

  if (!current) {
    return (
      <SettingSection title={PERSON_LISTS_SECTION_TITLE} description="Wczytywanie ustawień przyjęć i odejść…">
        <div className="flex max-w-2xl flex-col gap-3" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      </SettingSection>
    );
  }

  if (!savedRules) {
    return (
      <SettingSection
        title={PERSON_LISTS_SECTION_TITLE}
        description="Nie udało się wczytać ustawień przyjęć i odejść tego zespołu."
      >
        <Banner tone="danger" message={current.error ?? "Nie udało się pobrać ustawień przyjęć i odejść."} />
      </SettingSection>
    );
  }

  const noTemplates = templates.length === 0;

  const replaceRule = (targetTeamId: string, nextRule: PersonListRule) => {
    setLoaded((prev) => {
      if (!prev || prev.teamId !== targetTeamId || !prev.rules) return prev;
      return {
        ...prev,
        rules: prev.rules.map((item) => (item.kind === nextRule.kind ? nextRule : item)),
      };
    });
  };

  const handleRuleChange = async (rule: PersonListRule, nextTemplateId: string | null) => {
    const previousTemplateId = rule.template?.id ?? null;
    if (!canManage || !rule.canManage || savingKinds?.has(rule.kind) || nextTemplateId === previousTemplateId) {
      return;
    }

    const requestTeamId = team.id;
    const previousRule = rule;
    const chosenTemplate =
      nextTemplateId === null ? null : (templates.find((item) => item.id === nextTemplateId) ?? null);

    // Natychmiastowo pokazujemy wybrany szablon; w razie błędu cofamy do previousRule.
    replaceRule(requestTeamId, {
      ...rule,
      template: chosenTemplate
        ? { id: chosenTemplate.id, name: chosenTemplate.name, subtaskCount: chosenTemplate.subtasks.length }
        : null,
    });
    setSavingState((prev) => {
      const next = new Set(prev?.teamId === requestTeamId ? prev.kinds : undefined);
      next.add(rule.kind);
      return { teamId: requestTeamId, kinds: next };
    });
    setSubmitErrorState((prev) => (prev?.teamId === requestTeamId ? null : prev));

    try {
      const updated = await client.teams.updatePersonListRule(requestTeamId, rule.kind, {
        templateId: nextTemplateId,
      });
      if (teamIdRef.current !== requestTeamId) return;
      replaceRule(requestTeamId, updated);
      toast({
        title: formatPersonListRuleSavedToast(rule.kind, previousTemplateId, nextTemplateId),
        tone: "success",
      });
    } catch (error) {
      if (teamIdRef.current !== requestTeamId) return;
      replaceRule(requestTeamId, previousRule);
      // Brak uprawnienia dla całej firmy nie może ukrywać ustawień zespołu, którym osoba nadal zarządza.
      if (
        rule.kind === "TEAM_JOIN" &&
        error instanceof ApiError &&
        error.status === 403 &&
        error.code === "PERMISSION_DENIED"
      ) {
        markTeamManageDenied(requestTeamId);
      }
      setSubmitErrorState({
        teamId: requestTeamId,
        message: formatApiError(error, "Nie udało się zapisać reguły przyjęć i odejść."),
      });
    } finally {
      if (teamIdRef.current === requestTeamId) {
        setSavingState((prev) => {
          if (!prev || prev.teamId !== requestTeamId || !prev.kinds.has(rule.kind)) return prev;
          const next = new Set(prev.kinds);
          next.delete(rule.kind);
          return next.size === 0 ? null : { teamId: requestTeamId, kinds: next };
        });
      }
    }
  };

  return (
    <SettingSection title={PERSON_LISTS_SECTION_TITLE} description={PERSON_LISTS_SECTION_DESCRIPTION}>
      {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitErrorState(null)} /> : null}

      {canManage && noTemplates ? (
        <p className="text-sm text-text-secondary">
          {PERSON_LIST_NO_TEMPLATES_PREFIX}{" "}
          <Link
            href={`${APP_PATHS.teamSettings(team.key)}?tab=templates`}
            onClick={() => onOpenTemplates?.()}
            className="font-medium text-accent-strong hover:underline"
          >
            Szablony
          </Link>
          .
        </p>
      ) : null}

      <div className="@container flex max-w-2xl flex-col divide-y divide-border-secondary">
        {savedRules.map((rule) => {
          const meta = getPersonListRuleMeta(rule.kind);
          const editable = canManage && rule.canManage;
          const isSaving = savingKinds?.has(rule.kind) ?? false;
          const selectId = `${idPrefix}-${rule.kind}`;
          const descriptionId = `${idPrefix}-${rule.kind}-description`;
          const options = buildPersonListTemplateOptions(templates, rule.template);

          return (
            <div key={rule.kind} className="grid gap-3 py-4 @xl:grid-cols-[minmax(0,1fr)_16rem] @xl:items-start">
              <div className="flex flex-col gap-1">
                {editable ? (
                  <label htmlFor={selectId} className="text-sm font-medium text-text-primary">
                    {meta.label}
                  </label>
                ) : (
                  <span className="text-sm font-medium text-text-primary">{meta.label}</span>
                )}
                <p id={descriptionId} className="text-xs text-text-secondary">
                  {meta.description}
                </p>
                {canManage && !rule.canManage && meta.companyWide ? (
                  <p className="text-xs text-text-tertiary">{PERSON_LIST_COMPANY_WIDE_HINT}</p>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5">
                {editable ? (
                  <>
                    <Select
                      id={selectId}
                      aria-describedby={descriptionId}
                      value={rule.template?.id ?? ""}
                      disabled={isSaving || noTemplates}
                      onChange={(event) => void handleRuleChange(rule, event.target.value || null)}
                    >
                      {options.map((option) => (
                        <option key={option.value || "__disabled__"} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </Select>
                    <span className="sr-only" role="status" aria-live="polite">
                      {isSaving ? `Zapisywanie: ${meta.label}` : ""}
                    </span>
                    {isSaving ? <p className="text-xs text-text-tertiary">Zapisywanie…</p> : null}
                  </>
                ) : (
                  <span
                    className={rule.template ? "text-sm font-medium text-text-primary" : "text-sm text-text-secondary"}
                  >
                    {rule.template ? rule.template.name : PERSON_LIST_DISABLED_LABEL}
                  </span>
                )}

                {rule.template ? (
                  <p className="text-xs text-text-secondary">
                    {formatPersonListTemplateSummary(rule.template.subtaskCount)}
                  </p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {!canManage ? (
        <p className="text-xs text-text-tertiary">
          Reguły przyjęć i odejść mogą zmieniać osoby z uprawnieniem zarządzania zespołem.
        </p>
      ) : null}
    </SettingSection>
  );
}
