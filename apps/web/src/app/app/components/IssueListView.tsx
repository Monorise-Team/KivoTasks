"use client";

import type { Cycle, IssueListItem, Team } from "@kivotasks/client";
import { Avatar, Badge, Banner, Button, Card, EmptyState, Skeleton, cn, useHotkeys } from "@monorise-team/ui";
import { BookmarkPlus, Folder, ListTodo, Plus, RefreshCcw, RefreshCw, Send, Tag, UserRound, Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  APP_PATHS,
  findTeamByKey,
  formatApiError,
  legacyHashToPath,
  shouldCheckSharedProjectsHomeRedirect,
} from "../app-views";
import {
  DEFAULT_ISSUE_LIST_FILTERS,
  ISSUE_GROUP_BY_LABELS,
  flattenGroupedIssueEntries,
  formatMemberName,
  groupIssues,
  hasActiveIssueFilters,
  parseIssueListFilters,
  serializeIssueListFilters,
  toApiIssueListQuery,
  type IssueGroup,
  type IssueListFilters,
} from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import { issueFiltersToSavedViewFilters } from "../saved-views-ui";
import { resolveListCursorIndex } from "../shortcuts";
import { toRequesterIssueListQuery } from "../triage-ui";
import { ColorDot, PriorityIcon, StateIcon, TeamHeader } from "./IssueBadges";
import { IssueFilterBar, useTeamFilterMetadata } from "./IssueFilterBar";
import { IssueRow } from "./IssueRow";
import { SaveViewDialog } from "./SavedViewDialogs";

export function MyIssuesView({ handleLegacyHash = false }: { handleLegacyHash?: boolean }) {
  const router = useRouter();
  const { client, teams, teamsLoaded, teamsError, canRead } = useKivoTasks();
  const [guestRedirectDone, setGuestRedirectDone] = useState(false);

  const shouldCheckGuestHome =
    handleLegacyHash &&
    shouldCheckSharedProjectsHomeRedirect({
      isHome: handleLegacyHash,
      hasLegacyHash: false,
      teamsLoaded,
      teamsCount: teams.length,
      hasTeamsError: Boolean(teamsError),
      canRead,
    });

  useEffect(() => {
    if (!handleLegacyHash) return;
    const redirectPath = legacyHashToPath(window.location.hash);
    if (redirectPath && redirectPath !== APP_PATHS.myIssues) {
      router.replace(redirectPath);
    }
  }, [handleLegacyHash, router]);

  useEffect(() => {
    if (!shouldCheckGuestHome) return;
    if (legacyHashToPath(window.location.hash)) return;
    let cancelled = false;
    client.projects
      .list({ sharedWithMe: true })
      .then((result) => {
        if (cancelled) return;
        if (result.projects.length > 0) {
          router.replace(APP_PATHS.sharedProjects);
          return;
        }
        setGuestRedirectDone(true);
      })
      .catch(() => {
        if (!cancelled) setGuestRedirectDone(true);
      });
    return () => {
      cancelled = true;
    };
  }, [shouldCheckGuestHome, client, router]);

  // Na stronie startowej czekamy chwilę na sprawdzenie zespołów i udostępnionych projektów,
  // żeby czysty gość nie zobaczył najpierw pustego widoku „Moje zadania”.
  if (handleLegacyHash && canRead && !guestRedirectDone && (!teamsLoaded || shouldCheckGuestHome)) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie widoku startowego">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  return <IssueListSurface mode="my-issues" />;
}

/** Zakładka „Moje zgłoszenia”: sprawy zgłoszone innym zespołom przez triage (ADR-0108). */
export function MyRequestsView() {
  return <IssueListSurface mode="my-requests" />;
}

export function TeamIssuesView({ teamKey }: { teamKey: string }) {
  const { teams, teamsLoading } = useKivoTasks();
  const team = useMemo(() => findTeamByKey(teams, teamKey), [teams, teamKey]);

  if (teamsLoading && !team) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie zespołu">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!team) {
    return (
      <Card surface="middle" className="p-8">
        <EmptyState
          icon={<Users aria-hidden />}
          title="Nie znaleziono zespołu"
          description="Zespół o podanym kluczu nie istnieje albo nie masz do niego dostępu."
          action={
            <Button asChild variant="primary">
              <Link href={APP_PATHS.teams}>Wróć do listy zespołów</Link>
            </Button>
          }
        />
      </Card>
    );
  }

  return <IssueListSurface key={team.id} mode="team" team={team} />;
}

/**
 * Lista zadań jednego cyklu (strona cyklu): ten sam widok co lista zespołu, zawężony do cyklu,
 * z nagłówkiem cyklu zamiast nagłówka zespołu. Pokazuje też zakończone zadania cyklu.
 */
export function CycleIssuesList({ team, cycle, header }: { team: Team; cycle: Cycle; header: ReactNode }) {
  return <IssueListSurface key={`${team.id}:${cycle.id}`} mode="team" team={team} cycle={cycle} header={header} />;
}

/** Lista zadań dla zapisanego widoku (z kontrolowanymi filtrami i nagłówkiem widoku). */
export function SavedViewIssuesList({
  team,
  allowTeamChange,
  filters,
  onUpdateFilters,
  onClearFilters,
  header,
}: {
  team: Team | null;
  allowTeamChange: boolean;
  filters: IssueListFilters;
  onUpdateFilters: (patch: Partial<IssueListFilters>) => void;
  onClearFilters: () => void;
  header: ReactNode;
}) {
  return (
    <IssueListSurface
      mode="saved-view"
      team={team}
      allowTeamChange={allowTeamChange}
      controlledFilters={filters}
      onUpdateControlledFilters={onUpdateFilters}
      onClearControlledFilters={onClearFilters}
      header={header}
    />
  );
}

type IssueListSurfaceProps =
  | {
      mode: "my-issues" | "my-requests";
      team?: undefined;
      cycle?: undefined;
      header?: undefined;
      allowTeamChange?: undefined;
      controlledFilters?: undefined;
      onUpdateControlledFilters?: undefined;
      onClearControlledFilters?: undefined;
    }
  | {
      mode: "team";
      team: Team;
      cycle?: Cycle;
      header?: ReactNode;
      allowTeamChange?: undefined;
      controlledFilters?: undefined;
      onUpdateControlledFilters?: undefined;
      onClearControlledFilters?: undefined;
    }
  | {
      mode: "saved-view";
      team: Team | null;
      cycle?: undefined;
      header: ReactNode;
      allowTeamChange: boolean;
      controlledFilters: IssueListFilters;
      onUpdateControlledFilters: (patch: Partial<IssueListFilters>) => void;
      onClearControlledFilters: () => void;
    };

function IssueListSurface({
  mode,
  team,
  cycle,
  header,
  allowTeamChange = false,
  controlledFilters,
  onUpdateControlledFilters,
  onClearControlledFilters,
}: IssueListSurfaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const {
    client,
    me,
    teams,
    todayYmd,
    canRead,
    canWriteTeam,
    canManageTeamById,
    issuesRevision,
    openCreateIssue,
    registerSearchFocus,
  } = useKivoTasks();

  const urlFilters = useMemo(() => parseIssueListFilters(searchParams), [searchParams]);
  const filters = mode === "saved-view" ? controlledFilters : urlFilters;
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);

  const [searchDraftState, setSearchDraftState] = useState<{ syncedQ: string; value: string }>({
    syncedQ: filters.q,
    value: filters.q,
  });
  const searchDraft = searchDraftState.syncedQ === filters.q ? searchDraftState.value : filters.q;
  const setSearchDraft = useCallback(
    (value: string) => setSearchDraftState({ syncedQ: filters.q, value }),
    [filters.q],
  );

  const [manualRefreshCount, setManualRefreshCount] = useState(0);
  const [listState, setListState] = useState<{
    readonly key: string;
    readonly items: IssueListItem[];
    readonly nextCursor: string | null;
    readonly error: string | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [paginationError, setPaginationError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(-1);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const updateFilters = useCallback(
    (patch: Partial<IssueListFilters>) => {
      if (patch.groupBy !== undefined) {
        setSelectedIndex(-1);
      }
      if (mode === "saved-view") {
        onUpdateControlledFilters?.(patch);
        return;
      }
      const next: IssueListFilters = { ...filters, ...patch };
      const serialized = serializeIssueListFilters(next);
      const basePath = pathname === "/app" ? "/" : pathname.startsWith("/app/") ? pathname.slice(4) : pathname;
      router.replace(serialized ? `${basePath}?${serialized}` : basePath, { scroll: false });
    },
    [mode, onUpdateControlledFilters, filters, pathname, router],
  );

  const clearFilters = useCallback(() => {
    setSearchDraft("");
    if (mode === "saved-view") {
      onClearControlledFilters?.();
      return;
    }
    updateFilters({ ...DEFAULT_ISSUE_LIST_FILTERS, sort: filters.sort, groupBy: filters.groupBy });
  }, [setSearchDraft, mode, onClearControlledFilters, updateFilters, filters.sort, filters.groupBy]);

  useEffect(() => {
    registerSearchFocus(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => registerSearchFocus(null);
  }, [registerSearchFocus]);

  // Debounce wpisu wyszukiwania do zapytania URL
  useEffect(() => {
    const trimmedDraft = searchDraft.trim();
    if (trimmedDraft === filters.q.trim()) return;
    const timer = window.setTimeout(() => {
      updateFilters({ q: trimmedDraft });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q, updateFilters]);

  // Stały cykl strony cyklu (po identyfikatorze, żeby odświeżenie danych cyklu nie pobierało listy ponownie)
  const fixedCycleId = cycle?.id;
  const activeMetaTeam = mode === "team" || mode === "saved-view" ? (team ?? null) : null;
  // Filtr cyklu ma sens przy włączonych cyklach zespołu (poza stroną pojedynczego cyklu)
  const showCycleFilter = Boolean(activeMetaTeam?.cyclesEnabled && !cycle);
  const teamMeta = useTeamFilterMetadata(activeMetaTeam, { loadCycles: showCycleFilter });
  const { states, members } = teamMeta;

  const effectiveFilters = useMemo(
    () => (mode === "saved-view" ? { ...filters, includeArchived: false } : filters),
    [mode, filters],
  );

  const apiQuery = useMemo(
    () =>
      mode === "my-requests"
        ? toRequesterIssueListQuery(effectiveFilters)
        : {
            ...toApiIssueListQuery(effectiveFilters, {
              teamId: mode === "team" ? team.id : mode === "saved-view" ? (team?.id ?? undefined) : undefined,
              assignee: mode === "my-issues" ? "me" : undefined,
              cycleId: fixedCycleId,
            }),
            // Strona cyklu pokazuje także zakończone zadania, bo z nich wynika postęp cyklu
            ...(fixedCycleId ? { includeCompleted: true } : {}),
          },
    [effectiveFilters, mode, team, fixedCycleId],
  );

  const fetchKey = useMemo(
    () => `${JSON.stringify(apiQuery)}#${issuesRevision}#${manualRefreshCount}`,
    [apiQuery, issuesRevision, manualRefreshCount],
  );

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    client.issues
      .list(apiQuery)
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
      .catch((err: unknown) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          items: [],
          nextCursor: null,
          error: formatApiError(err, "Nie udało się pobrać listy zadań."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, client, apiQuery, fetchKey]);

  const settledList = listState?.key === fetchKey ? listState : null;
  const loading = canRead && !settledList;
  const issues = useMemo(() => settledList?.items ?? [], [settledList]);
  const issueDueDates = useMemo(() => issues.map((item) => item.dueDate), [issues]);
  const companyDaysOffByDate = useCompanyDaysOffForDates(issueDueDates);
  const nextCursor = settledList?.nextCursor ?? null;
  const error = paginationError ?? settledList?.error ?? null;

  const clearError = () => {
    setPaginationError(null);
    setListState((prev) => (prev ? { ...prev, error: null } : prev));
  };

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setPaginationError(null);
    try {
      const query =
        mode === "my-requests"
          ? toRequesterIssueListQuery(effectiveFilters, nextCursor)
          : {
              ...toApiIssueListQuery(effectiveFilters, {
                teamId: mode === "team" ? team.id : mode === "saved-view" ? (team?.id ?? undefined) : undefined,
                assignee: mode === "my-issues" ? "me" : undefined,
                cycleId: fixedCycleId,
                cursor: nextCursor,
              }),
              ...(fixedCycleId ? { includeCompleted: true } : {}),
            };
      const result = await client.issues.list(query);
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

  const memberNameByAccountId = useMemo(() => {
    const map = new Map<string, string>();
    map.set(me.account.id, me.employee.fullName);
    for (const member of members) {
      map.set(member.accountId, formatMemberName(member));
    }
    return map;
  }, [me.account.id, me.employee.fullName, members]);

  const isTeamGrouping = mode === "team" || (mode === "saved-view" && team !== null);
  const groups = useMemo(
    () =>
      groupIssues(issues, {
        groupBy: filters.groupBy,
        isTeamGrouping,
        knownStates: states,
        memberNameByAccountId,
        currentAccountId: me.account.id,
      }),
    [issues, filters.groupBy, isTeamGrouping, states, memberNameByAccountId, me.account.id],
  );

  const flatEntries = useMemo(() => flattenGroupedIssueEntries(groups), [groups]);

  const selectedEntry = selectedIndex >= 0 && selectedIndex < flatEntries.length ? flatEntries[selectedIndex] : null;
  const selectedIssue = selectedEntry?.issue ?? null;

  useEffect(() => {
    if (!selectedEntry) return;
    const node = rowRefs.current.get(selectedEntry.rowKey);
    node?.scrollIntoView?.({ block: "nearest" });
  }, [selectedEntry]);

  const listHotkeys = useMemo(
    () => [
      {
        shortcut: "j",
        enabled: flatEntries.length > 0,
        handler: () => {
          setSelectedIndex((prev) => resolveListCursorIndex(prev, "next", flatEntries.length));
        },
      },
      {
        shortcut: "k",
        enabled: flatEntries.length > 0,
        handler: () => {
          setSelectedIndex((prev) => resolveListCursorIndex(prev, "prev", flatEntries.length));
        },
      },
      {
        shortcut: "enter",
        enabled: Boolean(selectedIssue),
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
    [flatEntries.length, selectedIssue, router],
  );

  useHotkeys(listHotkeys, { ignoreWhenModalOpen: true });

  const canWrite =
    mode === "team"
      ? canWriteTeam(team.id)
      : mode === "saved-view" && team
        ? canWriteTeam(team.id)
        : canWriteTeam() && teams.length > 0;
  const canManage = mode === "team" ? canManageTeamById(team.id) : false;
  const filtersActive =
    mode === "saved-view"
      ? hasActiveIssueFilters({
          ...effectiveFilters,
          ...(!allowTeamChange && team ? { teamId: "" } : {}),
        })
      : hasActiveIssueFilters(filters);
  const canSaveAsView = !me.support && ((mode === "team" && !cycle) || mode === "my-issues");
  const isRequests = mode === "my-requests";
  const createDefaults =
    mode === "team"
      ? { teamId: team.id, ...(cycle && cycle.status !== "COMPLETED" ? { cycleId: cycle.id } : {}) }
      : isRequests
        ? {}
        : { defaultAssignToMe: true };

  if (!canRead) {
    return (
      <div className="flex flex-col gap-5">
        {mode === "team" ? (
          (header ?? (
            <TeamHeader team={team} activeTab="list" canWrite={false} canManage={canManage} onNewIssue={() => {}} />
          ))
        ) : mode === "saved-view" ? (
          header
        ) : (
          <h1 className="text-xl font-semibold text-text-primary">Moje zadania</h1>
        )}
        <Banner
          tone="warning"
          message="Twoja rola nie obejmuje podglądu zadań. Jeśli zarządzasz zespołami, przejdź do sekcji Zespoły."
        />
        <div>
          <Button asChild variant="secondary">
            <Link href={APP_PATHS.teams}>Przejdź do zespołów</Link>
          </Button>
        </div>
      </div>
    );
  }

  const filterVariant =
    mode === "team"
      ? "team"
      : mode === "my-requests"
        ? "my-requests"
        : mode === "my-issues"
          ? "my-issues"
          : team
            ? "team"
            : "cross-team";
  const showTeamSelectInFilterBar =
    (mode === "my-issues" && teams.length > 1) || (mode === "saved-view" && allowTeamChange && teams.length > 0);
  const saveFiltersPayload =
    mode === "team"
      ? issueFiltersToSavedViewFilters(filters, { teamId: team.id })
      : issueFiltersToSavedViewFilters(filters, { assignee: "me" });

  return (
    <div className="flex flex-col gap-5">
      {mode === "team" ? (
        (header ?? (
          <TeamHeader
            team={team}
            activeTab="list"
            canWrite={canWrite}
            canManage={canManage}
            onNewIssue={() => openCreateIssue(createDefaults)}
          />
        ))
      ) : mode === "saved-view" ? (
        header
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-primary pb-4">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-xl font-semibold text-text-primary">Moje zadania</h1>
              <MyIssuesTabs active={isRequests ? "requests" : "assigned"} />
            </div>
            <p className="text-sm text-text-secondary">
              {isRequests
                ? "Sprawy zgłoszone przez Ciebie innym zespołom i to, co zespół z nimi zrobił."
                : "Zadania przypisane do Ciebie we wszystkich dostępnych zespołach."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw aria-hidden />}
              disabled={loading}
              onClick={() => setManualRefreshCount((prev) => prev + 1)}
            >
              Odśwież
            </Button>
            {canWrite ? (
              <Button
                variant="primary"
                size="sm"
                icon={<Plus aria-hidden />}
                onClick={() => openCreateIssue(createDefaults)}
              >
                {isRequests ? "Nowe zgłoszenie" : "Nowe zadanie"}
              </Button>
            ) : null}
          </div>
        </div>
      )}

      <IssueFilterBar
        variant={filterVariant}
        filters={filters}
        searchDraft={searchDraft}
        onSearchDraftChange={setSearchDraft}
        searchInputRef={searchInputRef}
        onUpdateFilters={updateFilters}
        onClearFilters={clearFilters}
        hasActiveFilters={filtersActive}
        showTeamSelect={showTeamSelectInFilterBar}
        showCycleFilter={showCycleFilter}
        showIncludeCompleted={!cycle}
        showIncludeArchived={mode !== "saved-view" && mode !== "my-requests"}
        teamMeta={teamMeta}
        teams={teams}
        todayYmd={todayYmd}
        actions={
          canSaveAsView &&
          (hasActiveIssueFilters({ ...filters, includeArchived: false }) || filters.groupBy !== "status") ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<BookmarkPlus aria-hidden />}
              onClick={() => setSaveDialogOpen(true)}
            >
              Zapisz jako widok
            </Button>
          ) : null
        }
      />

      {error ? <Banner tone="danger" message={error} onDismiss={clearError} /> : null}

      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie listy zadań">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : groups.length === 0 ? (
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={isRequests ? <Send aria-hidden /> : <ListTodo aria-hidden />}
            title={
              filtersActive
                ? isRequests
                  ? "Brak zgłoszeń pasujących do filtrów"
                  : "Brak zadań pasujących do filtrów"
                : cycle
                  ? "Brak zadań w cyklu"
                  : isRequests
                    ? "Brak otwartych zgłoszeń"
                    : "Brak aktywnych zadań"
            }
            description={
              filtersActive
                ? cycle
                  ? "Zmień lub wyczyść filtry, aby zobaczyć więcej zadań tego cyklu."
                  : "Zmień lub wyczyść filtry albo włącz opcję „Pokaż zakończone”, aby zobaczyć więcej wyników."
                : cycle
                  ? "W tym cyklu nie ma jeszcze zadań. Dodaj zadanie klawiszem C albo wybierz ten cykl w polu „Cykl” zadania."
                  : mode === "team"
                    ? "W tym zespole nie ma jeszcze otwartych zadań. Możesz utworzyć pierwsze zadanie przyciskiem powyżej lub klawiszem C."
                    : isRequests
                      ? "Gdy zauważysz sprawę dla innego zespołu, np. błąd w aplikacji, wybierz go w oknie „Nowe zadanie”, w grupie „Zgłoś do zespołu”."
                      : mode === "saved-view"
                        ? "Żadne otwarte zadanie nie spełnia kryteriów tego widoku. Możesz zmienić filtry lub włączyć opcję „Pokaż zakończone”."
                        : "Nie masz obecnie otwartych zadań przypisanych do siebie."
            }
            action={
              filtersActive ? (
                <Button variant="secondary" onClick={clearFilters}>
                  Wyczyść filtry
                </Button>
              ) : canWrite && mode !== "saved-view" ? (
                <Button variant="primary" icon={<Plus aria-hidden />} onClick={() => openCreateIssue(createDefaults)}>
                  {isRequests ? "Nowe zgłoszenie" : "Nowe zadanie"}
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div
          className="flex flex-col gap-5"
          role="region"
          aria-label={
            filters.groupBy === "none"
              ? "Lista zadań"
              : filters.groupBy === "status"
                ? "Lista zadań pogrupowana według statusów"
                : `Lista zadań pogrupowana: ${ISSUE_GROUP_BY_LABELS[filters.groupBy].toLowerCase()}`
          }
        >
          {groups.map((group) => (
            <section
              key={group.key}
              aria-labelledby={group.kind === "none" ? undefined : `group-heading-${group.key}`}
              className="flex flex-col gap-1.5"
            >
              {group.kind === "none" ? null : (
                <div className="flex items-center gap-2 px-1">
                  <IssueGroupHeaderIcon group={group} />
                  <h2 id={`group-heading-${group.key}`} className="text-sm font-semibold text-text-primary">
                    {group.label}
                  </h2>
                  <Badge tone="neutral">{group.issues.length}</Badge>
                </div>
              )}

              <div className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45">
                {group.issues.map((issue) => {
                  const rowKey = `${group.key}:${issue.id}`;
                  const isSelected = selectedEntry?.rowKey === rowKey;
                  const assigneeName = issue.assigneeAccountId
                    ? (memberNameByAccountId.get(issue.assigneeAccountId) ?? "Przypisana osoba")
                    : null;

                  return (
                    <IssueRow
                      key={rowKey}
                      issue={issue}
                      todayYmd={todayYmd}
                      companyDaysOffByDate={companyDaysOffByDate}
                      assigneeName={assigneeName}
                      isSelected={isSelected}
                      showStateIcon={filters.groupBy !== "status"}
                      showStateBadge={
                        filters.groupBy === "status" && !isTeamGrouping && issue.state.name !== group.label
                      }
                      rowRef={(node) => {
                        if (node) rowRefs.current.set(rowKey, node);
                        else rowRefs.current.delete(rowKey);
                      }}
                      onMouseEnter={() => {
                        const idx = flatEntries.findIndex((item) => item.rowKey === rowKey);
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
      )}

      {canSaveAsView ? (
        <SaveViewDialog
          open={saveDialogOpen}
          onOpenChange={setSaveDialogOpen}
          filters={saveFiltersPayload}
          layout="LIST"
          sort={filters.sort}
          team={mode === "team" ? team : null}
          canShareWithTeam={mode === "team" && canWrite}
        />
      ) : null}
    </div>
  );
}

function IssueGroupHeaderIcon({ group }: { group: IssueGroup }) {
  switch (group.kind) {
    case "assignee":
      return group.assigneeAccountId ? (
        <Avatar name={group.label} seed={group.assigneeAccountId} size="sm" />
      ) : (
        <UserRound className="size-4 shrink-0 text-text-tertiary" aria-hidden />
      );
    case "priority":
      return group.priority !== undefined ? <PriorityIcon priority={group.priority} /> : null;
    case "project":
      return group.color ? (
        <ColorDot color={group.color} />
      ) : (
        <Folder className="size-4 shrink-0 text-text-tertiary" aria-hidden />
      );
    case "cycle":
      return <RefreshCcw className="size-4 shrink-0 text-text-tertiary" aria-hidden />;
    case "label":
      return group.color ? (
        <ColorDot color={group.color} />
      ) : (
        <Tag className="size-4 shrink-0 text-text-tertiary" aria-hidden />
      );
    case "none":
      return null;
    case "status":
    default:
      return group.category && group.color ? <StateIcon category={group.category} color={group.color} /> : null;
  }
}

function MyIssuesTabs({ active }: { active: "assigned" | "requests" }) {
  const tabClass = (isActive: boolean) =>
    cn(
      "mr-press mr-no-text-shadow inline-flex h-8 items-center gap-1.5 rounded-control px-2.5 text-sm font-medium transition-colors [&_svg]:size-4",
      isActive ? "bg-bg-selected text-accent-strong" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
    );
  return (
    <nav aria-label="Widoki moich zadań" className="flex items-center gap-1">
      <Link
        href={APP_PATHS.myIssues}
        aria-current={active === "assigned" ? "page" : undefined}
        className={tabClass(active === "assigned")}
      >
        <UserRound aria-hidden />
        Przypisane do mnie
      </Link>
      <Link
        href={APP_PATHS.myRequests}
        aria-current={active === "requests" ? "page" : undefined}
        className={tabClass(active === "requests")}
      >
        <Send aria-hidden />
        Moje zgłoszenia
      </Link>
    </nav>
  );
}
