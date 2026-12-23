"use client";

import {
  ISSUE_GROUP_BY_OPTIONS,
  ISSUE_SORT_OPTIONS,
  WORKFLOW_STATE_CATEGORIES,
  type Cycle,
  type IssueGroupBy,
  type IssueSort,
  type Label,
  type ProjectSummary,
  type Team,
  type TeamMember,
  type WorkflowState,
  type WorkflowStateCategory,
} from "@kivotasks/client";
import { Button, Checkbox, SearchField, Select } from "@monorise-team/ui";
import { X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { formatApiError } from "../app-views";
import { formatCycleOptionLabel } from "../cycle-ui";
import {
  ISSUE_GROUP_BY_LABELS,
  ISSUE_SORT_LABELS,
  PRIORITY_FILTER_OPTIONS,
  WORKFLOW_CATEGORY_LABELS,
  formatMemberOptionLabel,
  formatPriorityLabel,
  type IssueListFilters,
} from "../issue-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { ISSUE_SLA_FILTERS, ISSUE_SLA_FILTER_LABELS, parseIssueSlaFilter } from "../sla-ui";

export interface TeamFilterMetadata {
  readonly states: readonly WorkflowState[];
  readonly labels: readonly Label[];
  readonly members: readonly TeamMember[];
  readonly projects: readonly ProjectSummary[];
  readonly cycles: readonly Cycle[];
  readonly statesError: string | null;
}

/** Pobiera metadane zespołu (statusy, etykiety, członkowie, projekty i opcjonalnie otwarte cykle) dla filtrów. */
export function useTeamFilterMetadata(
  team: Team | null,
  options: { readonly loadCycles?: boolean } = {},
): TeamFilterMetadata {
  const { client, issuesRevision } = useKivoTasks();
  const teamId = team?.id ?? null;
  const loadCycles = Boolean(options.loadCycles && team?.cyclesEnabled);

  const [meta, setMeta] = useState<{
    readonly teamId: string;
    readonly states: readonly WorkflowState[];
    readonly labels: readonly Label[];
    readonly members: readonly TeamMember[];
    readonly projects: readonly ProjectSummary[];
    readonly cycles: readonly Cycle[];
    readonly statesError: string | null;
  } | null>(null);

  useEffect(() => {
    if (!teamId) return;
    let cancelled = false;
    Promise.allSettled([
      client.states.list(teamId),
      client.labels.list(teamId),
      client.teams.members(teamId),
      client.projects.list({ teamId, includeArchived: true }),
      loadCycles ? client.cycles.list(teamId, { status: "active" }) : Promise.resolve(null),
    ]).then(([statesRes, labelsRes, membersRes, projectsRes, cyclesRes]) => {
      if (cancelled) return;
      setMeta({
        teamId,
        states: statesRes.status === "fulfilled" ? statesRes.value.states : [],
        labels: labelsRes.status === "fulfilled" ? labelsRes.value.labels : [],
        members: membersRes.status === "fulfilled" ? membersRes.value.members : [],
        projects: projectsRes.status === "fulfilled" ? projectsRes.value.projects : [],
        cycles: cyclesRes.status === "fulfilled" && cyclesRes.value ? cyclesRes.value.items : [],
        statesError:
          statesRes.status === "rejected"
            ? formatApiError(statesRes.reason, "Nie udało się pobrać statusów obiegu zespołu.")
            : null,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [client, teamId, issuesRevision, loadCycles]);

  return useMemo(() => {
    if (!teamId || meta?.teamId !== teamId) {
      return {
        states: [],
        labels: [],
        members: [],
        projects: [],
        cycles: [],
        statesError: null,
      };
    }
    return {
      states: meta.states,
      labels: meta.labels,
      members: meta.members,
      projects: meta.projects,
      cycles: meta.cycles,
      statesError: meta.statesError,
    };
  }, [teamId, meta]);
}

export interface IssueFilterBarProps {
  readonly variant: "team" | "my-issues" | "my-requests" | "cross-team";
  readonly filters: IssueListFilters;
  readonly searchDraft: string;
  readonly onSearchDraftChange: (value: string) => void;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly searchPlaceholder?: string;
  readonly searchAriaLabel?: string;
  readonly onUpdateFilters: (patch: Partial<IssueListFilters>) => void;
  readonly onClearFilters: () => void;
  readonly hasActiveFilters: boolean;
  readonly showTeamSelect?: boolean;
  readonly showSort?: boolean;
  readonly showGroupBy?: boolean;
  readonly showCycleFilter?: boolean;
  readonly showIncludeCompleted?: boolean;
  readonly showIncludeArchived?: boolean;
  readonly teamMeta: TeamFilterMetadata;
  readonly teams?: readonly Team[];
  readonly todayYmd?: string;
  readonly actions?: ReactNode;
}

/** Wspólny pasek filtrów i sortowania dla listy zadań, tablicy zespołu i zapisanych widoków. */
export function IssueFilterBar({
  variant,
  filters,
  searchDraft,
  onSearchDraftChange,
  searchInputRef,
  searchPlaceholder = "Szukaj po tytule, opisie lub identyfikatorze…",
  searchAriaLabel = "Filtruj listę zadań",
  onUpdateFilters,
  onClearFilters,
  hasActiveFilters,
  showTeamSelect = false,
  showSort = true,
  showGroupBy = true,
  showCycleFilter = false,
  showIncludeCompleted = true,
  showIncludeArchived = false,
  teamMeta,
  teams = [],
  todayYmd = "",
  actions,
}: IssueFilterBarProps) {
  const { me } = useKivoTasks();
  const isTeamVariant = variant === "team";
  const isRequests = variant === "my-requests";
  const showAssigneeSelect = isTeamVariant || variant === "cross-team";
  const { states, labels, members, projects: teamProjects, cycles: teamCycles } = teamMeta;

  return (
    <div className="flex flex-col gap-3 rounded-card border border-border-primary bg-bg-secondary/50 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          ref={searchInputRef}
          value={searchDraft}
          shortcut="/"
          placeholder={searchPlaceholder}
          aria-label={searchAriaLabel}
          className="min-w-56 flex-1"
          onChange={(event) => onSearchDraftChange(event.target.value)}
        />

        {showGroupBy ? (
          <div className="w-48 shrink-0">
            <Select
              aria-label="Grupowanie zadań"
              value={filters.groupBy}
              onChange={(event) => onUpdateFilters({ groupBy: event.target.value as IssueGroupBy })}
            >
              {ISSUE_GROUP_BY_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  Grupuj: {ISSUE_GROUP_BY_LABELS[option]}
                </option>
              ))}
            </Select>
          </div>
        ) : null}

        {showSort ? (
          <div className="w-48 shrink-0">
            <Select
              aria-label="Sortowanie zadań"
              value={filters.sort}
              onChange={(event) => onUpdateFilters({ sort: event.target.value as IssueSort })}
            >
              {ISSUE_SORT_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  Sortuj: {ISSUE_SORT_LABELS[option]}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {showTeamSelect && teams.length > 0 ? (
          <div className="w-48">
            <Select
              aria-label="Filtr zespołu"
              value={filters.teamId}
              onChange={(event) => onUpdateFilters({ teamId: event.target.value })}
            >
              <option value="">Wszystkie zespoły</option>
              {teams.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.key} · {item.name}
                </option>
              ))}
            </Select>
          </div>
        ) : null}

        {isTeamVariant ? (
          <div className="w-44">
            <Select
              aria-label="Filtr statusu"
              value={filters.stateId}
              onChange={(event) => onUpdateFilters({ stateId: event.target.value })}
            >
              <option value="">Wszystkie statusy</option>
              {states.map((state) => (
                <option key={state.id} value={state.id}>
                  {state.name}
                </option>
              ))}
              {filters.stateId && !states.some((state) => state.id === filters.stateId) ? (
                <option value={filters.stateId}>Wybrany status</option>
              ) : null}
            </Select>
          </div>
        ) : (
          <div className="w-44">
            <Select
              aria-label="Filtr kategorii statusu"
              value={filters.stateCategory}
              onChange={(event) => onUpdateFilters({ stateCategory: event.target.value as WorkflowStateCategory | "" })}
            >
              <option value="">Wszystkie statusy</option>
              {WORKFLOW_STATE_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {WORKFLOW_CATEGORY_LABELS[category]}
                </option>
              ))}
            </Select>
          </div>
        )}

        {showAssigneeSelect ? (
          <div className="w-48">
            <Select
              aria-label="Filtr osoby przypisanej"
              value={filters.assignee}
              onChange={(event) => onUpdateFilters({ assignee: event.target.value })}
            >
              <option value="">Wszyscy przypisani</option>
              {me.support ? null : <option value="me">Przypisane do mnie</option>}
              <option value="none">Nieprzypisane</option>
              {isTeamVariant
                ? members.map((member) => (
                    <option key={member.accountId} value={member.accountId}>
                      {formatMemberOptionLabel(member)}
                    </option>
                  ))
                : null}
              {filters.assignee &&
              filters.assignee !== "me" &&
              filters.assignee !== "none" &&
              (!isTeamVariant ||
                !members.some((member) => member.accountId.toLowerCase() === filters.assignee.toLowerCase())) ? (
                <option value={filters.assignee}>Wybrana osoba</option>
              ) : null}
            </Select>
          </div>
        ) : null}

        {isTeamVariant && (labels.length > 0 || Boolean(filters.labelId)) ? (
          <div className="w-44">
            <Select
              aria-label="Filtr etykiety"
              value={filters.labelId}
              onChange={(event) => onUpdateFilters({ labelId: event.target.value })}
            >
              <option value="">Wszystkie etykiety</option>
              {labels.map((label) => (
                <option key={label.id} value={label.id}>
                  {label.name}
                </option>
              ))}
              {filters.labelId && !labels.some((label) => label.id === filters.labelId) ? (
                <option value={filters.labelId}>Wybrana etykieta</option>
              ) : null}
            </Select>
          </div>
        ) : null}

        {isTeamVariant ? (
          <div className="w-48">
            <Select
              aria-label="Filtr projektu"
              value={filters.projectId}
              onChange={(event) => onUpdateFilters({ projectId: event.target.value })}
            >
              <option value="">Wszystkie projekty</option>
              <option value="none">Bez projektu</option>
              {teamProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.archivedAt ? `${project.name} (zarchiwizowany)` : project.name}
                </option>
              ))}
              {filters.projectId &&
              filters.projectId !== "none" &&
              !teamProjects.some((project) => project.id === filters.projectId) ? (
                <option value={filters.projectId}>Wybrany projekt</option>
              ) : null}
            </Select>
          </div>
        ) : null}

        {isTeamVariant && showCycleFilter ? (
          <div className="w-56">
            <Select
              aria-label="Filtr cyklu"
              value={filters.cycleId}
              onChange={(event) => onUpdateFilters({ cycleId: event.target.value })}
            >
              <option value="">Wszystkie cykle</option>
              <option value="none">Bez cyklu</option>
              {teamCycles.map((item) => (
                <option key={item.id} value={item.id}>
                  {formatCycleOptionLabel(item, todayYmd)}
                </option>
              ))}
              {filters.cycleId &&
              filters.cycleId !== "none" &&
              !teamCycles.some((item) => item.id === filters.cycleId) ? (
                <option value={filters.cycleId}>Zamknięty cykl</option>
              ) : null}
            </Select>
          </div>
        ) : null}

        {isRequests ? null : (
          <div className="w-40">
            <Select
              aria-label="Filtr priorytetu"
              value={filters.priority}
              onChange={(event) => onUpdateFilters({ priority: event.target.value })}
            >
              <option value="">Każdy priorytet</option>
              {PRIORITY_FILTER_OPTIONS.map((value) => (
                <option key={value} value={String(value)}>
                  {formatPriorityLabel(value)}
                </option>
              ))}
            </Select>
          </div>
        )}

        {isRequests ? null : (
          <div className="w-44">
            <Select
              aria-label="Filtr SLA"
              value={filters.sla}
              onChange={(event) => onUpdateFilters({ sla: parseIssueSlaFilter(event.target.value) ?? "" })}
            >
              <option value="">Każde SLA</option>
              {ISSUE_SLA_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {ISSUE_SLA_FILTER_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>
        )}

        {showIncludeCompleted ? (
          <div className="flex items-center px-1">
            <Checkbox
              label="Pokaż zakończone"
              checked={filters.includeCompleted}
              onCheckedChange={(checked) => onUpdateFilters({ includeCompleted: checked === true })}
            />
          </div>
        ) : null}

        {showIncludeArchived ? (
          <div className="flex items-center px-1">
            <Checkbox
              label="Pokaż archiwalne"
              checked={filters.includeArchived}
              onCheckedChange={(checked) => onUpdateFilters({ includeArchived: checked === true })}
            />
          </div>
        ) : null}

        {hasActiveFilters ? (
          <Button variant="ghost" size="sm" icon={<X aria-hidden />} onClick={onClearFilters}>
            Wyczyść filtry
          </Button>
        ) : null}

        {actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}
