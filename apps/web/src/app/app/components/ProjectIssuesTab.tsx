"use client";

import {
  ApiError,
  ISSUE_SORT_OPTIONS,
  WORKFLOW_STATE_CATEGORIES,
  type ColorToken,
  type IssueListItem,
  type IssueSort,
  type ProjectDetail,
  type TeamMember,
  type UpdateIssueInput,
  type WorkflowState,
  type WorkflowStateCategory,
} from "@kivotasks/client";
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  SearchField,
  Select,
  Skeleton,
  cn,
  useHotkeys,
  useToast,
} from "@monorise-team/ui";
import { ArrowRightLeft, Calendar, Check, Flag, Kanban, ListTodo, Plus, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { computeBoardMove, computeBoardMoveToStateEnd } from "../board-logic";
import {
  ISSUE_SORT_LABELS,
  PRIORITY_FILTER_OPTIONS,
  WORKFLOW_CATEGORY_LABELS,
  formatMemberName,
  formatPriorityLabel,
} from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import {
  NO_MILESTONE_GROUP_LABEL,
  flattenMilestoneIssueGroups,
  formatProjectDate,
  groupIssuesByMilestone,
  sortProjectMilestones,
} from "../project-ui";
import { resolveListCursorIndex } from "../shortcuts";
import { BoardCard } from "./BoardCard";
import { ProjectProgressDisplay, StateIcon } from "./IssueBadges";
import { IssueRow } from "./IssueRow";

const CATEGORY_COLORS: Record<WorkflowStateCategory, ColorToken> = {
  TRIAGE: "gray",
  BACKLOG: "gray",
  UNSTARTED: "blue",
  STARTED: "yellow",
  COMPLETED: "green",
  CANCELED: "red",
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string | null): value is string {
  return Boolean(value && UUID_REGEX.test(value));
}

interface ProjectIssuesFilters {
  readonly view: "list" | "board";
  readonly projectMilestoneId: string;
  readonly teamId: string;
  readonly stateCategory: WorkflowStateCategory | "";
  readonly priority: string;
  readonly q: string;
  readonly includeCompleted: boolean;
  readonly sort: IssueSort;
}

const DEFAULT_FILTERS: ProjectIssuesFilters = {
  view: "list",
  projectMilestoneId: "",
  teamId: "",
  stateCategory: "",
  priority: "",
  q: "",
  includeCompleted: false,
  sort: "updated",
};

function parseProjectIssuesFilters(searchParams: URLSearchParams | Readonly<URLSearchParams>): ProjectIssuesFilters {
  const rawView = searchParams.get("view");
  const rawMilestone = searchParams.get("projectMilestoneId");
  const rawTeamId = searchParams.get("teamId");
  const rawCategory = searchParams.get("stateCategory");
  const rawPriority = searchParams.get("priority");
  const rawQ = searchParams.get("q") ?? "";
  const rawIncludeCompleted = searchParams.get("includeCompleted");
  const rawSort = searchParams.get("sort");

  const priorityNum = rawPriority !== null && rawPriority !== "" ? Number(rawPriority) : Number.NaN;
  const priority = Number.isInteger(priorityNum) && priorityNum >= 0 && priorityNum <= 4 ? String(priorityNum) : "";

  return {
    view: rawView === "board" ? "board" : "list",
    projectMilestoneId: rawMilestone === "none" || isUuid(rawMilestone) ? rawMilestone : "",
    teamId: isUuid(rawTeamId) ? rawTeamId : "",
    stateCategory:
      rawCategory && (WORKFLOW_STATE_CATEGORIES as readonly string[]).includes(rawCategory)
        ? (rawCategory as WorkflowStateCategory)
        : "",
    priority,
    q: rawQ.slice(0, 200),
    includeCompleted: rawIncludeCompleted === "true" || rawIncludeCompleted === "1",
    sort: rawSort && (ISSUE_SORT_OPTIONS as readonly string[]).includes(rawSort) ? (rawSort as IssueSort) : "updated",
  };
}

function serializeProjectIssuesFilters(filters: ProjectIssuesFilters): string {
  const params = new URLSearchParams();
  if (filters.view === "board") params.set("view", "board");
  if (filters.projectMilestoneId) params.set("projectMilestoneId", filters.projectMilestoneId);
  if (filters.teamId) params.set("teamId", filters.teamId);
  if (filters.stateCategory) params.set("stateCategory", filters.stateCategory);
  if (filters.priority !== "") params.set("priority", filters.priority);
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.includeCompleted) params.set("includeCompleted", "true");
  if (filters.sort !== "updated") params.set("sort", filters.sort);
  return params.toString();
}

export interface ProjectIssuesTabProps {
  readonly project: ProjectDetail;
  readonly onIssuesMutated?: () => void;
}

export function ProjectIssuesTab({ project, onIssuesMutated }: ProjectIssuesTabProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const {
    client,
    me,
    teams,
    todayYmd,
    canRead,
    canWriteTeam,
    markTeamWriteDenied,
    issuesRevision,
    openCreateIssue,
    registerSearchFocus,
  } = useKivoTasks();

  const filters = useMemo(() => parseProjectIssuesFilters(searchParams), [searchParams]);
  const [searchDraftState, setSearchDraftState] = useState<{ syncedQ: string; value: string }>({
    syncedQ: filters.q,
    value: filters.q,
  });
  const searchDraft = searchDraftState.syncedQ === filters.q ? searchDraftState.value : filters.q;
  const setSearchDraft = useCallback(
    (value: string) => setSearchDraftState({ syncedQ: filters.q, value }),
    [filters.q],
  );

  const searchInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [selectedIndex, setSelectedIndex] = useState(-1);

  const updateFilters = useCallback(
    (patch: Partial<ProjectIssuesFilters>) => {
      const next: ProjectIssuesFilters = { ...filters, ...patch };
      const serialized = serializeProjectIssuesFilters(next);
      const basePath = pathname === "/app" ? "/" : pathname.startsWith("/app/") ? pathname.slice(4) : pathname;
      router.replace(serialized ? `${basePath}?${serialized}` : basePath, { scroll: false });
    },
    [filters, pathname, router],
  );

  useEffect(() => {
    registerSearchFocus(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => registerSearchFocus(null);
  }, [registerSearchFocus]);

  useEffect(() => {
    const trimmed = searchDraft.trim();
    if (trimmed === filters.q.trim()) return;
    const timer = window.setTimeout(() => {
      updateFilters({ q: trimmed });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q, updateFilters]);

  // Metadane widocznych zespołów projektu (statusy i członkowie)
  const isGuest = project.viewerAccess === "GUEST";
  const readableTeamIdSet = useMemo(() => new Set(teams.map((team) => team.id)), [teams]);
  const readableProjectTeamIds = useMemo(
    () =>
      isGuest
        ? []
        : project.teams
            .map((team) => team.id)
            .filter((id) => readableTeamIdSet.has(id))
            .sort(),
    [isGuest, project.teams, readableTeamIdSet],
  );
  const metaFetchKey = readableProjectTeamIds.join(",");

  const [teamsMetaState, setTeamsMetaState] = useState<{
    readonly key: string;
    readonly statesByTeamId: ReadonlyMap<string, readonly WorkflowState[]>;
    readonly membersByAccountId: ReadonlyMap<string, string>;
  } | null>(null);

  useEffect(() => {
    if (readableProjectTeamIds.length === 0) return;
    let cancelled = false;

    Promise.all(
      readableProjectTeamIds.map(async (teamId) => {
        const [statesRes, membersRes] = await Promise.allSettled([
          client.states.list(teamId),
          client.teams.members(teamId),
        ]);
        return {
          teamId,
          states: statesRes.status === "fulfilled" ? statesRes.value.states : ([] as WorkflowState[]),
          members: membersRes.status === "fulfilled" ? membersRes.value.members : ([] as TeamMember[]),
        };
      }),
    ).then((results) => {
      if (cancelled) return;
      const statesMap = new Map<string, readonly WorkflowState[]>();
      const namesMap = new Map<string, string>();
      for (const entry of results) {
        statesMap.set(
          entry.teamId,
          [...entry.states].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt)),
        );
        for (const member of entry.members) {
          namesMap.set(member.accountId, formatMemberName(member));
        }
      }
      setTeamsMetaState({ key: metaFetchKey, statesByTeamId: statesMap, membersByAccountId: namesMap });
    });

    return () => {
      cancelled = true;
    };
  }, [client, readableProjectTeamIds, metaFetchKey]);

  const statesByTeamId = useMemo<ReadonlyMap<string, readonly WorkflowState[]>>(
    () => (metaFetchKey && teamsMetaState?.key === metaFetchKey ? teamsMetaState.statesByTeamId : new Map()),
    [metaFetchKey, teamsMetaState],
  );

  const memberNameByAccountId = useMemo(() => {
    const map = new Map<string, string>();
    map.set(me.account.id, me.employee.fullName);
    if (project.lead) map.set(project.lead.accountId, project.lead.name);
    for (const member of project.members) {
      map.set(member.accountId, member.name);
    }
    if (metaFetchKey && teamsMetaState?.key === metaFetchKey) {
      for (const [accountId, name] of teamsMetaState.membersByAccountId.entries()) {
        map.set(accountId, name);
      }
    }
    return map;
  }, [me.account.id, me.employee.fullName, project.lead, project.members, metaFetchKey, teamsMetaState]);

  const buildApiQuery = useCallback(
    (cursor?: string) => ({
      projectId: project.id,
      ...(filters.projectMilestoneId ? { projectMilestoneId: filters.projectMilestoneId } : {}),
      ...(filters.teamId ? { teamId: filters.teamId } : {}),
      ...(filters.stateCategory ? { stateCategory: filters.stateCategory } : {}),
      ...(filters.priority !== "" ? { priority: Number(filters.priority) } : {}),
      ...(filters.q.trim() ? { q: filters.q.trim() } : {}),
      includeCompleted: filters.view === "board" ? true : filters.includeCompleted,
      sort: filters.view === "board" ? ("manual" as const) : filters.sort,
      limit: filters.view === "board" ? 100 : 50,
      ...(cursor ? { cursor } : {}),
    }),
    [project.id, filters],
  );

  const fetchKey = useMemo(
    () => `${JSON.stringify(buildApiQuery())}#${issuesRevision}`,
    [buildApiQuery, issuesRevision],
  );

  const [listState, setListState] = useState<{
    readonly key: string;
    readonly items: IssueListItem[];
    readonly nextCursor: string | null;
    readonly error: string | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [paginationError, setPaginationError] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    client.issues
      .list(buildApiQuery())
      .then((result) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          items: result.items,
          nextCursor: result.nextCursor,
          error: null,
        });
        setPaginationError(null);
        setSelectedIndex(-1);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          items: [],
          nextCursor: null,
          error: formatApiError(error, "Nie udało się pobrać zadań projektu."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, client, buildApiQuery, fetchKey]);

  const settled = listState?.key === fetchKey ? listState : null;
  const loading = canRead && !settled;
  const issues = useMemo(() => settled?.items ?? [], [settled]);
  const nextCursor = settled?.nextCursor ?? null;
  const error = paginationError ?? settled?.error ?? null;

  const orderedMilestones = useMemo(() => sortProjectMilestones(project.milestones), [project.milestones]);
  const milestoneGroups = useMemo(() => groupIssuesByMilestone(issues, orderedMilestones), [issues, orderedMilestones]);
  const flatIssues = useMemo(() => flattenMilestoneIssueGroups(milestoneGroups), [milestoneGroups]);
  const selectedIssue =
    filters.view === "list" && selectedIndex >= 0 && selectedIndex < flatIssues.length
      ? flatIssues[selectedIndex]
      : null;

  const issueDueDates = useMemo(() => issues.map((item) => item.dueDate), [issues]);
  const companyDaysOffByDate = useCompanyDaysOffForDates(issueDueDates);

  useEffect(() => {
    if (!selectedIssue) return;
    const node = rowRefs.current.get(selectedIssue.id);
    node?.scrollIntoView?.({ block: "nearest" });
  }, [selectedIssue]);

  const listHotkeys = useMemo(
    () => [
      {
        shortcut: "j",
        enabled: filters.view === "list" && flatIssues.length > 0,
        handler: () => {
          setSelectedIndex((prev) => resolveListCursorIndex(prev, "next", flatIssues.length));
        },
      },
      {
        shortcut: "k",
        enabled: filters.view === "list" && flatIssues.length > 0,
        handler: () => {
          setSelectedIndex((prev) => resolveListCursorIndex(prev, "prev", flatIssues.length));
        },
      },
      {
        shortcut: "enter",
        enabled: filters.view === "list" && Boolean(selectedIssue),
        preventDefault: false,
        handler: (event: KeyboardEvent) => {
          if (!selectedIssue) return;
          if (
            event.target instanceof Element &&
            event.target.closest('a, button, input, select, textarea, [role="button"], [role="menuitem"]')
          ) {
            return;
          }
          event.preventDefault();
          router.push(APP_PATHS.issueDetail(selectedIssue.identifier));
        },
      },
    ],
    [filters.view, flatIssues.length, selectedIssue, router],
  );

  useHotkeys(listHotkeys, { ignoreWhenModalOpen: true });

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setPaginationError(null);
    try {
      const result = await client.issues.list(buildApiQuery(nextCursor));
      setListState((prev) => {
        if (!prev || prev.key !== fetchKey) return prev;
        const seen = new Set(prev.items.map((item) => item.id));
        const appended = result.items.filter((item) => !seen.has(item.id));
        return {
          ...prev,
          items: [...prev.items, ...appended],
          nextCursor: result.nextCursor,
        };
      });
    } catch (err) {
      setPaginationError(formatApiError(err, "Nie udało się wczytać kolejnych zadań."));
    } finally {
      setLoadingMore(false);
    }
  };

  // Kolumny tablicy: dla jednego zespołu kolumny statusów zespołu; dla wielu zespołów kategorie statusów
  const singleTeamId = useMemo(() => {
    if (filters.teamId && statesByTeamId.has(filters.teamId)) return filters.teamId;
    if (project.teams.length === 1 && project.teams[0] && statesByTeamId.has(project.teams[0].id)) {
      return project.teams[0].id;
    }
    return null;
  }, [filters.teamId, project.teams, statesByTeamId]);

  const singleTeamStates = useMemo(
    () => (singleTeamId ? (statesByTeamId.get(singleTeamId) ?? []) : []),
    [singleTeamId, statesByTeamId],
  );

  const isArchived = project.archivedAt !== null;
  const firstWritableTeamId = useMemo(
    () =>
      isGuest
        ? null
        : (project.teams.find((team) => readableTeamIdSet.has(team.id) && canWriteTeam(team.id))?.id ?? null),
    [isGuest, project.teams, readableTeamIdSet, canWriteTeam],
  );

  const applyIssueMove = useCallback(
    async (issue: IssueListItem, patch: UpdateIssueInput) => {
      if (isGuest || !canWriteTeam(issue.teamId)) return;
      setMoveError(null);
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.add(issue.id);
        return next;
      });
      try {
        const updated = await client.issues.update(issue.id, patch);
        setListState((prev) => {
          if (!prev || prev.key !== fetchKey) return prev;
          return {
            ...prev,
            items: prev.items.map((item) =>
              item.id === updated.id
                ? {
                    ...item,
                    stateId: updated.stateId,
                    state: updated.state,
                    milestone: updated.milestone,
                    sortOrder: updated.sortOrder,
                    startedAt: updated.startedAt,
                    completedAt: updated.completedAt,
                    canceledAt: updated.canceledAt,
                    updatedAt: updated.updatedAt,
                  }
                : item,
            ),
          };
        });
        onIssuesMutated?.();
      } catch (err) {
        if (err instanceof ApiError && err.status === 403 && err.code === "PERMISSION_DENIED") {
          markTeamWriteDenied(issue.teamId);
        }
        const message = formatApiError(err, "Nie udało się zaktualizować zadania.");
        setMoveError(message);
        toast({
          title: `Nie udało się przenieść zadania ${issue.identifier}`,
          description: message,
          tone: "danger",
        });
      } finally {
        setPendingIds((prev) => {
          const next = new Set(prev);
          next.delete(issue.id);
          return next;
        });
      }
    },
    [isGuest, canWriteTeam, client, fetchKey, markTeamWriteDenied, onIssuesMutated, toast],
  );

  const handleCardDragStart = (event: DragEvent<HTMLDivElement>, issue: IssueListItem) => {
    if (isGuest || !canWriteTeam(issue.teamId) || pendingIds.has(issue.id)) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", issue.id);
    setDraggingId(issue.id);
  };

  const handleDragEnd = () => {
    setDraggingId(null);
    setDropTargetKey(null);
  };

  const handleDropOnCell = (
    event: DragEvent<HTMLElement>,
    targetMilestoneId: string | null,
    targetColumn:
      | { readonly kind: "state"; readonly stateId: string }
      | { readonly kind: "category"; readonly category: WorkflowStateCategory },
  ) => {
    event.preventDefault();
    const issueId = draggingId || event.dataTransfer.getData("text/plain");
    setDraggingId(null);
    setDropTargetKey(null);
    if (!issueId) return;

    const moving = issues.find((item) => item.id === issueId);
    if (!moving || isGuest || !canWriteTeam(moving.teamId)) return;

    const currentMilestoneId = moving.milestone?.id ?? null;
    const milestoneChanged = currentMilestoneId !== targetMilestoneId;
    if (milestoneChanged && isArchived) {
      setMoveError("W zarchiwizowanym projekcie nie można zmieniać kamienia milowego zadań.");
      return;
    }

    const patch: UpdateIssueInput = {};
    if (milestoneChanged) {
      patch.projectMilestoneId = targetMilestoneId;
    }

    if (targetColumn.kind === "state") {
      const plan = computeBoardMoveToStateEnd(issues, moving.id, targetColumn.stateId);
      if (plan) {
        if (plan.patch.stateId) patch.stateId = plan.patch.stateId;
        if (plan.patch.sortOrder !== undefined) patch.sortOrder = plan.patch.sortOrder;
      }
    } else if (moving.state.category !== targetColumn.category) {
      const teamStates = statesByTeamId.get(moving.teamId) ?? [];
      const matchingState = teamStates.find((state) => state.category === targetColumn.category);
      if (matchingState) {
        const plan = computeBoardMove(issues, moving.id, matchingState.id, issues.length);
        patch.stateId = matchingState.id;
        if (plan?.patch.sortOrder !== undefined) {
          patch.sortOrder = plan.patch.sortOrder;
        }
      }
    }

    if (patch.stateId === undefined && patch.sortOrder === undefined && patch.projectMilestoneId === undefined) {
      return;
    }

    void applyIssueMove(moving, patch);
  };

  const hasFilters = Boolean(
    filters.projectMilestoneId ||
    filters.teamId ||
    filters.stateCategory ||
    filters.priority !== "" ||
    filters.q.trim() ||
    (filters.view === "list" && filters.includeCompleted),
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Przełącznik widoku i pasek filtrów */}
      <div className={cn("flex flex-col gap-3", filters.view === "list" && "mx-auto w-full max-w-6xl")}>
        <div className="flex flex-col gap-3 rounded-card border border-border-primary bg-bg-secondary/50 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Przełącznik Lista / Tablica */}
            <div
              role="group"
              aria-label="Widok zadań projektu"
              className="inline-flex shrink-0 items-center rounded-control border border-border-primary bg-bg-tertiary/60 p-0.5"
            >
              <Button
                type="button"
                variant={filters.view === "list" ? "secondary" : "ghost"}
                size="xs"
                icon={<ListTodo aria-hidden />}
                aria-pressed={filters.view === "list"}
                onClick={() => updateFilters({ view: "list" })}
              >
                Lista
              </Button>
              <Button
                type="button"
                variant={filters.view === "board" ? "secondary" : "ghost"}
                size="xs"
                icon={<Kanban aria-hidden />}
                aria-pressed={filters.view === "board"}
                onClick={() => updateFilters({ view: "board" })}
              >
                Tablica
              </Button>
            </div>

            <SearchField
              ref={searchInputRef}
              value={searchDraft}
              shortcut="/"
              placeholder="Szukaj w zadaniach projektu…"
              aria-label="Filtruj zadania projektu"
              className="min-w-48 flex-1"
              onChange={(event) => setSearchDraft(event.target.value)}
            />

            {filters.view === "list" ? (
              <div className="w-48 shrink-0">
                <Select
                  aria-label="Sortowanie zadań"
                  value={filters.sort}
                  onChange={(event) => updateFilters({ sort: event.target.value as IssueSort })}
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
            {/* Filtr kamienia milowego */}
            <div className="w-48">
              <Select
                aria-label="Filtr kamienia milowego"
                value={filters.projectMilestoneId}
                onChange={(event) => updateFilters({ projectMilestoneId: event.target.value })}
              >
                <option value="">Wszystkie kamienie</option>
                <option value="none">{NO_MILESTONE_GROUP_LABEL}</option>
                {orderedMilestones.map((milestone) => (
                  <option key={milestone.id} value={milestone.id}>
                    {milestone.name}
                  </option>
                ))}
              </Select>
            </div>

            {/* Filtr zespołu (dla projektów wielozespołowych) */}
            {project.teams.length > 1 ? (
              <div className="w-48">
                <Select
                  aria-label="Filtr zespołu"
                  value={filters.teamId}
                  onChange={(event) => updateFilters({ teamId: event.target.value })}
                >
                  <option value="">Wszystkie zespoły</option>
                  {project.teams.map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.key} · {team.name}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}

            {/* Filtr kategorii statusu */}
            <div className="w-44">
              <Select
                aria-label="Filtr statusu"
                value={filters.stateCategory}
                onChange={(event) => updateFilters({ stateCategory: event.target.value as WorkflowStateCategory | "" })}
              >
                <option value="">Wszystkie statusy</option>
                {WORKFLOW_STATE_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {WORKFLOW_CATEGORY_LABELS[category]}
                  </option>
                ))}
              </Select>
            </div>

            {/* Filtr priorytetu */}
            <div className="w-40">
              <Select
                aria-label="Filtr priorytetu"
                value={filters.priority}
                onChange={(event) => updateFilters({ priority: event.target.value })}
              >
                <option value="">Każdy priorytet</option>
                {PRIORITY_FILTER_OPTIONS.map((value) => (
                  <option key={value} value={String(value)}>
                    {formatPriorityLabel(value)}
                  </option>
                ))}
              </Select>
            </div>

            {filters.view === "list" ? (
              <div className="flex items-center px-1">
                <Checkbox
                  label="Pokaż zakończone"
                  checked={filters.includeCompleted}
                  onCheckedChange={(checked) => updateFilters({ includeCompleted: checked === true })}
                />
              </div>
            ) : null}

            {hasFilters ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<X aria-hidden />}
                onClick={() => {
                  setSearchDraft("");
                  updateFilters({ ...DEFAULT_FILTERS, view: filters.view, sort: filters.sort });
                }}
              >
                Wyczyść filtry
              </Button>
            ) : null}
          </div>
        </div>

        {error ? (
          <Banner
            tone="danger"
            message={error}
            onDismiss={() => {
              setPaginationError(null);
              setListState((prev) => (prev ? { ...prev, error: null } : prev));
            }}
          />
        ) : null}
        {moveError ? <Banner tone="danger" message={moveError} onDismiss={() => setMoveError(null)} /> : null}
      </div>

      {/* Treść listy albo tablicy */}
      {loading ? (
        <div
          className={cn("flex flex-col gap-3", filters.view === "list" && "mx-auto w-full max-w-6xl")}
          aria-busy="true"
          aria-label="Wczytywanie zadań projektu"
        >
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : milestoneGroups.length === 0 ? (
        <div className={cn(filters.view === "list" && "mx-auto w-full max-w-6xl")}>
          <Card surface="middle" className="p-8">
            <EmptyState
              icon={<ListTodo aria-hidden />}
              title={hasFilters ? "Brak zadań pasujących do filtrów" : "Brak zadań w tym projekcie"}
              description={
                hasFilters
                  ? "Zmień lub wyczyść filtry albo włącz opcję „Pokaż zakończone”, aby zobaczyć więcej wyników."
                  : isArchived
                    ? "Projekt jest zarchiwizowany i nie zawiera żadnych aktywnych zadań."
                    : !firstWritableTeamId
                      ? "W tym projekcie nie ma jeszcze otwartych zadań."
                      : "Przypisz istniejące zadanie do tego projektu lub utwórz nowe zadanie."
              }
              action={
                hasFilters ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setSearchDraft("");
                      updateFilters({ ...DEFAULT_FILTERS, view: filters.view, sort: filters.sort });
                    }}
                  >
                    Wyczyść filtry
                  </Button>
                ) : !isArchived && firstWritableTeamId ? (
                  <Button
                    variant="primary"
                    icon={<Plus aria-hidden />}
                    onClick={() => openCreateIssue({ teamId: firstWritableTeamId, projectId: project.id })}
                  >
                    Nowe zadanie
                  </Button>
                ) : undefined
              }
            />
          </Card>
        </div>
      ) : filters.view === "list" ? (
        <div
          className="mx-auto flex w-full max-w-6xl flex-col gap-5"
          role="region"
          aria-label="Lista zadań projektu pogrupowana według kamieni milowych"
        >
          {milestoneGroups.map((group) => (
            <section
              key={group.key}
              aria-labelledby={`project-milestone-list-${group.key}`}
              className="flex flex-col gap-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Flag
                    className={cn("size-4 shrink-0", group.milestone ? "text-accent-strong" : "text-text-tertiary")}
                    aria-hidden
                  />
                  <h2 id={`project-milestone-list-${group.key}`} className="text-sm font-semibold text-text-primary">
                    {group.label}
                  </h2>
                  <Badge tone="neutral">{group.issues.length}</Badge>
                  {group.milestone?.targetDate ? (
                    <span className="inline-flex items-center gap-1 text-xs text-text-tertiary tabular-nums">
                      <Calendar className="size-3 shrink-0" aria-hidden />
                      {formatProjectDate(group.milestone.targetDate, todayYmd)}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-3">
                  {group.milestone ? (
                    <ProjectProgressDisplay progress={group.milestone.progress} showCounts className="w-40" />
                  ) : null}
                  {!isArchived && firstWritableTeamId ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      icon={<Plus aria-hidden />}
                      onClick={() =>
                        openCreateIssue({
                          teamId: firstWritableTeamId,
                          projectId: project.id,
                          projectMilestoneId: group.milestoneId ?? undefined,
                        })
                      }
                    >
                      Dodaj zadanie
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45">
                {group.issues.map((issue) => {
                  const isSelected = selectedIssue?.id === issue.id;
                  const assigneeName = issue.assigneeAccountId
                    ? (memberNameByAccountId.get(issue.assigneeAccountId) ?? "Przypisana osoba")
                    : null;

                  return (
                    <IssueRow
                      key={issue.id}
                      issue={issue}
                      todayYmd={todayYmd}
                      companyDaysOffByDate={companyDaysOffByDate}
                      assigneeName={assigneeName}
                      isSelected={isSelected}
                      showStateIcon
                      hideProjectBadge
                      rowRef={(node) => {
                        if (node) rowRefs.current.set(issue.id, node);
                        else rowRefs.current.delete(issue.id);
                      }}
                      onMouseEnter={() => {
                        const idx = flatIssues.findIndex((item) => item.id === issue.id);
                        if (idx !== -1) setSelectedIndex(idx);
                      }}
                    />
                  );
                })}
              </div>
            </section>
          ))}

          {nextCursor ? (
            <div className="flex justify-center pt-2">
              <Button variant="secondary" size="md" disabled={loadingMore} onClick={() => void handleLoadMore()}>
                {loadingMore ? "Wczytywanie…" : "Wczytaj więcej"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        /* Widok tablicy pogrupowany według kamieni milowych (pasy poziome) */
        <div className="flex flex-col gap-6" role="region" aria-label="Tablica zadań projektu według kamieni milowych">
          {milestoneGroups.map((group) => {
            const useTeamStates = singleTeamStates.length > 0;
            const columns = useTeamStates
              ? singleTeamStates.map((state) => ({
                  key: state.id,
                  label: state.name,
                  category: state.category,
                  color: state.color,
                  target: { kind: "state" as const, stateId: state.id },
                  issues: group.issues
                    .filter((issue) => issue.stateId === state.id)
                    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)),
                }))
              : WORKFLOW_STATE_CATEGORIES.map((category) => ({
                  key: category,
                  label: WORKFLOW_CATEGORY_LABELS[category],
                  category,
                  color: CATEGORY_COLORS[category],
                  target: { kind: "category" as const, category },
                  issues: group.issues
                    .filter((issue) => issue.state.category === category)
                    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)),
                }));

            return (
              <section
                key={group.key}
                aria-labelledby={`project-milestone-board-${group.key}`}
                className="flex flex-col gap-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Flag
                      className={cn("size-4 shrink-0", group.milestone ? "text-accent-strong" : "text-text-tertiary")}
                      aria-hidden
                    />
                    <h2 id={`project-milestone-board-${group.key}`} className="text-sm font-semibold text-text-primary">
                      {group.label}
                    </h2>
                    <Badge tone="neutral">{group.issues.length}</Badge>
                    {group.milestone?.targetDate ? (
                      <span className="inline-flex items-center gap-1 text-xs text-text-tertiary tabular-nums">
                        <Calendar className="size-3 shrink-0" aria-hidden />
                        {formatProjectDate(group.milestone.targetDate, todayYmd)}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-3">
                    {group.milestone ? (
                      <ProjectProgressDisplay progress={group.milestone.progress} showCounts className="w-40" />
                    ) : null}
                    {!isArchived && firstWritableTeamId ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        icon={<Plus aria-hidden />}
                        onClick={() =>
                          openCreateIssue({
                            teamId: firstWritableTeamId,
                            projectId: project.id,
                            projectMilestoneId: group.milestoneId ?? undefined,
                          })
                        }
                      >
                        Dodaj zadanie
                      </Button>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-start gap-3 overflow-x-auto pb-2">
                  {columns.map((column) => {
                    const cellKey = `${group.key}:${column.key}`;
                    const isDropTarget = dropTargetKey === cellKey;

                    return (
                      <div
                        key={column.key}
                        onDragOver={(event) => {
                          if (!draggingId) return;
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "move";
                          if (dropTargetKey !== cellKey) setDropTargetKey(cellKey);
                        }}
                        onDragLeave={() => {
                          if (dropTargetKey === cellKey) setDropTargetKey(null);
                        }}
                        onDrop={(event) => handleDropOnCell(event, group.milestoneId, column.target)}
                        className={cn(
                          "flex w-72 shrink-0 flex-col gap-2 rounded-card border bg-bg-secondary/50 p-3 transition-colors",
                          isDropTarget ? "border-accent bg-bg-selected/40" : "border-border-primary",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2 px-1 pb-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <StateIcon category={column.category} color={column.color} />
                            <h3 className="truncate text-xs font-semibold text-text-primary">{column.label}</h3>
                            <Badge tone="neutral">{column.issues.length}</Badge>
                          </div>
                        </div>

                        <div className="flex min-h-16 flex-col gap-2">
                          {column.issues.length === 0 ? (
                            <div
                              className={cn(
                                "flex min-h-14 items-center justify-center rounded-row border border-dashed px-2 py-3 text-center text-xs text-text-tertiary",
                                isDropTarget ? "border-accent text-accent-strong" : "border-border-secondary",
                              )}
                            >
                              {isDropTarget ? "Upuść tutaj" : "Brak zadań"}
                            </div>
                          ) : (
                            column.issues.map((issue) => {
                              const canWrite = !isGuest && canWriteTeam(issue.teamId);
                              const isPending = pendingIds.has(issue.id);
                              const teamStates = statesByTeamId.get(issue.teamId) ?? [];
                              const assigneeName = issue.assigneeAccountId
                                ? (memberNameByAccountId.get(issue.assigneeAccountId) ?? "Przypisana osoba")
                                : null;

                              const actionMenu =
                                canWrite && (teamStates.length > 0 || (!isArchived && orderedMilestones.length > 0)) ? (
                                  <Menu>
                                    <MenuTrigger asChild>
                                      <Button
                                        variant="ghost"
                                        size="xs"
                                        iconOnly
                                        disabled={isPending}
                                        aria-label={`Przenieś zadanie ${issue.identifier}`}
                                        title="Przenieś do…"
                                      >
                                        <ArrowRightLeft aria-hidden />
                                      </Button>
                                    </MenuTrigger>
                                    <MenuContent align="end">
                                      {teamStates.length > 0 ? (
                                        <>
                                          <MenuLabel>Status</MenuLabel>
                                          {teamStates.map((targetState) => {
                                            const isCurrent = targetState.id === issue.stateId;
                                            return (
                                              <MenuItem
                                                key={targetState.id}
                                                disabled={isCurrent}
                                                icon={
                                                  isCurrent ? (
                                                    <Check aria-hidden />
                                                  ) : (
                                                    <StateIcon
                                                      category={targetState.category}
                                                      color={targetState.color}
                                                    />
                                                  )
                                                }
                                                onSelect={() => void applyIssueMove(issue, { stateId: targetState.id })}
                                              >
                                                {targetState.name}
                                              </MenuItem>
                                            );
                                          })}
                                        </>
                                      ) : null}

                                      {!isArchived && orderedMilestones.length > 0 ? (
                                        <>
                                          {teamStates.length > 0 ? <MenuSeparator /> : null}
                                          <MenuLabel>Kamień milowy</MenuLabel>
                                          <MenuItem
                                            disabled={!issue.milestone}
                                            icon={!issue.milestone ? <Check aria-hidden /> : undefined}
                                            onSelect={() => void applyIssueMove(issue, { projectMilestoneId: null })}
                                          >
                                            {NO_MILESTONE_GROUP_LABEL}
                                          </MenuItem>
                                          {orderedMilestones.map((ms) => {
                                            const isCurrent = issue.milestone?.id === ms.id;
                                            return (
                                              <MenuItem
                                                key={ms.id}
                                                disabled={isCurrent}
                                                icon={isCurrent ? <Check aria-hidden /> : <Flag aria-hidden />}
                                                onSelect={() =>
                                                  void applyIssueMove(issue, { projectMilestoneId: ms.id })
                                                }
                                              >
                                                {ms.name}
                                              </MenuItem>
                                            );
                                          })}
                                        </>
                                      ) : null}
                                    </MenuContent>
                                  </Menu>
                                ) : undefined;

                              return (
                                <BoardCard
                                  key={issue.id}
                                  issue={issue}
                                  todayYmd={todayYmd}
                                  companyDaysOffByDate={companyDaysOffByDate}
                                  assigneeName={assigneeName}
                                  draggable={canWrite}
                                  isDragging={draggingId === issue.id}
                                  isPending={isPending}
                                  showStateIcon={!useTeamStates}
                                  hideProjectBadge
                                  actionMenu={actionMenu}
                                  onDragStart={(event) => handleCardDragStart(event, issue)}
                                  onDragEnd={handleDragEnd}
                                />
                              );
                            })
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}

          {nextCursor ? (
            <div className="flex justify-center pt-1">
              <Button variant="secondary" size="sm" disabled={loadingMore} onClick={() => void handleLoadMore()}>
                {loadingMore ? "Wczytywanie…" : "Wczytaj więcej zadań"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
