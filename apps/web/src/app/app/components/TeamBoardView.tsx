"use client";

import { ApiError, type Cycle, type IssueListItem, type Team } from "@kivotasks/client";
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Skeleton,
  cn,
  useToast,
} from "@monorise-team/ui";
import { ArrowDown, ArrowRightLeft, ArrowUp, BookmarkPlus, Check, Plus, Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { APP_PATHS, findTeamByKey, formatApiError } from "../app-views";
import {
  applyBoardMove,
  buildBoardColumns,
  computeBoardMove,
  computeBoardMoveToStateEnd,
  computeKeyboardBoardStep,
  resolveDropSiblingIndex,
  type BoardMovePlan,
} from "../board-logic";
import {
  DEFAULT_ISSUE_LIST_FILTERS,
  formatMemberName,
  hasActiveIssueFilters,
  parseIssueListFilters,
  serializeIssueListFilters,
  toApiIssueListQuery,
  type IssueListFilters,
} from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import { issueFiltersToSavedViewFilters } from "../saved-views-ui";
import { BoardCard } from "./BoardCard";
import { StateIcon, TeamHeader } from "./IssueBadges";
import { IssueFilterBar, useTeamFilterMetadata } from "./IssueFilterBar";
import { SaveViewDialog } from "./SavedViewDialogs";

export function TeamBoardView({ teamKey }: { teamKey: string }) {
  const { teams, teamsLoading } = useKivoTasks();
  const team = useMemo(() => findTeamByKey(teams, teamKey), [teams, teamKey]);

  if (teamsLoading && !team) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie tablicy zespołu">
        <Skeleton className="h-10 w-72" />
        <div className="flex gap-3 overflow-x-auto pb-2">
          {[0, 1, 2, 3].map((idx) => (
            <Skeleton key={idx} className="h-96 w-72 shrink-0" />
          ))}
        </div>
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

  return <TeamBoardSurface key={team.id} team={team} />;
}

interface DropIndicator {
  readonly stateId: string;
  readonly slotIndex: number;
}

/** Tablica jednego cyklu (strona cyklu): tablica zespołu zawężona do zadań cyklu, z nagłówkiem cyklu. */
export function CycleBoard({ team, cycle, header }: { team: Team; cycle: Cycle; header: ReactNode }) {
  return <TeamBoardSurface key={`${team.id}:${cycle.id}`} team={team} cycle={cycle} header={header} />;
}

/** Tablica zapisanego widoku z filtrami kontrolowanymi z URL widoku i własnym nagłówkiem. */
export function SavedViewBoard({
  team,
  filters,
  onUpdateFilters,
  onClearFilters,
  header,
}: {
  team: Team;
  filters: IssueListFilters;
  onUpdateFilters: (patch: Partial<IssueListFilters>) => void;
  onClearFilters: () => void;
  header: ReactNode;
}) {
  return (
    <TeamBoardSurface
      key={`saved-view:${team.id}`}
      team={team}
      header={header}
      controlledFilters={filters}
      onUpdateControlledFilters={onUpdateFilters}
      onClearControlledFilters={onClearFilters}
    />
  );
}

function TeamBoardSurface({
  team,
  cycle,
  header,
  controlledFilters,
  onUpdateControlledFilters,
  onClearControlledFilters,
}: {
  team: Team;
  cycle?: Cycle;
  header?: ReactNode;
  controlledFilters?: IssueListFilters;
  onUpdateControlledFilters?: (patch: Partial<IssueListFilters>) => void;
  onClearControlledFilters?: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const {
    client,
    me,
    todayYmd,
    canRead,
    canWriteTeam,
    canManageTeamById,
    markTeamWriteDenied,
    issuesRevision,
    openCreateIssue,
    registerSearchFocus,
  } = useKivoTasks();

  const isControlled = Boolean(controlledFilters);
  const urlFilters = useMemo(() => parseIssueListFilters(searchParams), [searchParams]);
  const filters = controlledFilters ?? urlFilters;

  const [issues, setIssues] = useState<IssueListItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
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

  // Stan przeciągania i operacji w toku
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());

  const searchInputRef = useRef<HTMLInputElement>(null);

  const canWrite = canWriteTeam(team.id);
  const canManage = canManageTeamById(team.id);
  const fixedCycleId = cycle?.id;
  // Nowe zadanie ze strony otwartego cyklu trafia od razu do tego cyklu
  const cycleDefaults = cycle && cycle.status !== "COMPLETED" ? { cycleId: cycle.id } : {};
  const showCycleFilter = team.cyclesEnabled && !cycle;

  const teamMeta = useTeamFilterMetadata(team, { loadCycles: showCycleFilter });
  const { states, members, statesError } = teamMeta;

  const updateFilters = useCallback(
    (patch: Partial<IssueListFilters>) => {
      if (isControlled) {
        onUpdateControlledFilters?.(patch);
        return;
      }
      const next: IssueListFilters = { ...filters, ...patch };
      const serialized = serializeIssueListFilters(next);
      const basePath = pathname === "/app" ? "/" : pathname.startsWith("/app/") ? pathname.slice(4) : pathname;
      router.replace(serialized ? `${basePath}?${serialized}` : basePath, { scroll: false });
    },
    [isControlled, onUpdateControlledFilters, filters, pathname, router],
  );

  const clearFilters = useCallback(() => {
    setSearchDraft("");
    if (isControlled) {
      onClearControlledFilters?.();
      return;
    }
    updateFilters({ ...DEFAULT_ISSUE_LIST_FILTERS, sort: filters.sort });
  }, [setSearchDraft, isControlled, onClearControlledFilters, updateFilters, filters.sort]);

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

  const buildQuery = useCallback(
    (cursor?: string) => ({
      ...toApiIssueListQuery(
        { ...filters, includeArchived: false },
        {
          teamId: team.id,
          cycleId: fixedCycleId,
          limit: 100,
          cursor,
        },
      ),
      sort: "manual" as const,
      ...(fixedCycleId ? { includeCompleted: true } : {}),
    }),
    [filters, team.id, fixedCycleId],
  );

  const boardFetchKey = useMemo(
    () => `${JSON.stringify(buildQuery())}#${issuesRevision}`,
    [buildQuery, issuesRevision],
  );

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    client.issues
      .list(buildQuery())
      .then((result) => {
        if (cancelled) return;
        setIssues(result.items);
        setNextCursor(result.nextCursor);
        setError(null);
        setLoadedKey(boardFetchKey);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(formatApiError(err, "Nie udało się pobrać zadań dla tablicy."));
        setLoadedKey(boardFetchKey);
      });
    return () => {
      cancelled = true;
    };
  }, [canRead, client, buildQuery, boardFetchKey]);

  const loading = canRead && loadedKey !== boardFetchKey;

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const result = await client.issues.list(buildQuery(nextCursor));
      setIssues((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        return [...prev, ...result.items.filter((item) => !seen.has(item.id))];
      });
      setNextCursor(result.nextCursor);
    } catch (err) {
      setError(formatApiError(err, "Nie udało się wczytać kolejnych zadań."));
    } finally {
      setLoadingMore(false);
    }
  };

  const columns = useMemo(() => buildBoardColumns(states, issues), [states, issues]);
  const issueDueDates = useMemo(() => issues.map((item) => item.dueDate), [issues]);
  const companyDaysOffByDate = useCompanyDaysOffForDates(issueDueDates);

  const memberNameByAccountId = useMemo(() => {
    const map = new Map<string, string>();
    map.set(me.account.id, me.employee.fullName);
    for (const member of members) {
      map.set(member.accountId, formatMemberName(member));
    }
    return map;
  }, [me.account.id, me.employee.fullName, members]);

  const executeMove = useCallback(
    async (plan: BoardMovePlan | null) => {
      if (!plan || !canWrite) return;
      const previous = issues.find((item) => item.id === plan.issueId);
      if (!previous) return;

      setMoveError(null);
      setIssues((prev) => applyBoardMove(prev, plan, states));
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.add(plan.issueId);
        return next;
      });

      try {
        const updated = await client.issues.update(plan.issueId, plan.patch);
        setIssues((prev) =>
          prev.map((item) =>
            item.id === updated.id
              ? {
                  ...item,
                  stateId: updated.stateId,
                  state: updated.state,
                  sortOrder: updated.sortOrder,
                  startedAt: updated.startedAt,
                  completedAt: updated.completedAt,
                  canceledAt: updated.canceledAt,
                  updatedAt: updated.updatedAt,
                }
              : item,
          ),
        );
      } catch (err) {
        // Wycofanie optymistycznej zmiany dla przenoszonego zadania
        setIssues((prev) => prev.map((item) => (item.id === previous.id ? previous : item)));
        if (err instanceof ApiError && err.status === 403 && err.code === "PERMISSION_DENIED") {
          markTeamWriteDenied(team.id);
        }
        const message = formatApiError(err, "Nie udało się przenieść zadania.");
        setMoveError(message);
        toast({
          title: `Nie udało się przenieść zadania ${previous.identifier}`,
          description: message,
          tone: "danger",
        });
      } finally {
        setPendingIds((prev) => {
          const next = new Set(prev);
          next.delete(plan.issueId);
          return next;
        });
      }
    },
    [canWrite, issues, states, client, markTeamWriteDenied, team.id, toast],
  );

  const handleCardDragStart = (event: DragEvent<HTMLDivElement>, issueId: string) => {
    if (!canWrite || pendingIds.has(issueId)) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", issueId);
    setDraggingId(issueId);
  };

  const handleDragEnd = () => {
    setDraggingId(null);
    setDropIndicator(null);
  };

  const handleCardDragOver = (event: DragEvent<HTMLDivElement>, stateId: string, cardIndex: number) => {
    if (!canWrite || !draggingId) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const isBottomHalf = event.clientY > rect.top + rect.height / 2;
    const slotIndex = isBottomHalf ? cardIndex + 1 : cardIndex;
    setDropIndicator((prev) =>
      prev && prev.stateId === stateId && prev.slotIndex === slotIndex ? prev : { stateId, slotIndex },
    );
  };

  const handleColumnDragOver = (event: DragEvent<HTMLElement>, stateId: string, columnLength: number) => {
    if (!canWrite || !draggingId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropIndicator((prev) =>
      prev && prev.stateId === stateId && prev.slotIndex === columnLength ? prev : { stateId, slotIndex: columnLength },
    );
  };

  const handleDropOnColumn = (
    event: DragEvent<HTMLElement>,
    stateId: string,
    columnIssues: readonly IssueListItem[],
  ) => {
    event.preventDefault();
    if (!canWrite) return;
    const issueId = draggingId || event.dataTransfer.getData("text/plain");
    const rawSlot = dropIndicator && dropIndicator.stateId === stateId ? dropIndicator.slotIndex : columnIssues.length;

    setDraggingId(null);
    setDropIndicator(null);
    if (!issueId) return;

    const siblingIndex = resolveDropSiblingIndex(columnIssues, issueId, rawSlot);
    const plan = computeBoardMove(issues, issueId, stateId, siblingIndex);
    void executeMove(plan);
  };

  const filtersActive = hasActiveIssueFilters({
    ...filters,
    includeArchived: false,
    ...(isControlled ? { teamId: "" } : {}),
  });
  const canSaveAsView = !me.support && !isControlled && !cycle;
  const boardError = error ?? statesError;

  if (!canRead) {
    return (
      <div className="flex flex-col gap-5">
        {header ?? (
          <TeamHeader team={team} activeTab="board" canWrite={false} canManage={canManage} onNewIssue={() => {}} />
        )}
        <Banner tone="warning" message="Twoja rola nie obejmuje podglądu zadań w tym zespole." />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {header ?? (
        <TeamHeader
          team={team}
          activeTab="board"
          canWrite={canWrite}
          canManage={canManage}
          onNewIssue={() => openCreateIssue({ teamId: team.id })}
        />
      )}

      <IssueFilterBar
        variant="team"
        filters={filters}
        searchDraft={searchDraft}
        onSearchDraftChange={setSearchDraft}
        searchInputRef={searchInputRef}
        onUpdateFilters={updateFilters}
        onClearFilters={clearFilters}
        hasActiveFilters={filtersActive}
        showSort={false}
        showGroupBy={false}
        showCycleFilter={showCycleFilter}
        showIncludeCompleted={!cycle}
        searchPlaceholder="Filtruj karty na tablicy…"
        searchAriaLabel="Filtruj karty na tablicy"
        teamMeta={teamMeta}
        todayYmd={todayYmd}
        actions={
          canSaveAsView && filtersActive ? (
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

      {boardError ? <Banner tone="danger" message={boardError} onDismiss={() => setError(null)} /> : null}
      {moveError ? <Banner tone="danger" message={moveError} onDismiss={() => setMoveError(null)} /> : null}

      {loading && states.length === 0 ? (
        <div className="flex gap-3 overflow-x-auto pb-2" aria-busy="true" aria-label="Wczytywanie tablicy">
          {[0, 1, 2, 3].map((idx) => (
            <Skeleton key={idx} className="h-96 w-72 shrink-0" />
          ))}
        </div>
      ) : (
        <div
          className="flex min-h-0 flex-1 items-start gap-3 overflow-x-auto pb-4"
          role="region"
          aria-label={`Tablica zadań zespołu ${team.name}`}
        >
          {columns.map((column) => {
            const isColumnDropTarget = dropIndicator?.stateId === column.state.id;
            return (
              <section
                key={column.state.id}
                aria-labelledby={`board-col-${column.state.id}`}
                onDragOver={(event) => handleColumnDragOver(event, column.state.id, column.issues.length)}
                onDrop={(event) => handleDropOnColumn(event, column.state.id, column.issues)}
                className={cn(
                  "flex w-76 shrink-0 flex-col gap-2 rounded-card border bg-bg-secondary/50 p-3 transition-colors",
                  isColumnDropTarget ? "border-accent bg-bg-selected/40" : "border-border-primary",
                )}
              >
                <div className="flex items-center justify-between gap-2 px-1 pb-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <StateIcon category={column.state.category} color={column.state.color} />
                    <h2
                      id={`board-col-${column.state.id}`}
                      className="truncate text-sm font-semibold text-text-primary"
                    >
                      {column.state.name}
                    </h2>
                    <Badge tone="neutral">{column.issues.length}</Badge>
                  </div>
                  {canWrite ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      aria-label={`Dodaj zadanie w statusie ${column.state.name}`}
                      onClick={() => openCreateIssue({ teamId: team.id, stateId: column.state.id, ...cycleDefaults })}
                    >
                      <Plus aria-hidden />
                    </Button>
                  ) : null}
                </div>

                <div className="flex min-h-24 flex-col gap-2">
                  {column.issues.length === 0 ? (
                    <div
                      className={cn(
                        "flex min-h-20 items-center justify-center rounded-row border border-dashed px-3 py-4 text-center text-xs text-text-tertiary",
                        isColumnDropTarget ? "border-accent text-accent-strong" : "border-border-secondary",
                      )}
                    >
                      {isColumnDropTarget ? "Upuść tutaj" : "Brak zadań w tym statusie"}
                    </div>
                  ) : (
                    column.issues.map((issue, cardIndex) => {
                      const isDragging = draggingId === issue.id;
                      const isPending = pendingIds.has(issue.id);
                      const showTopLine =
                        dropIndicator?.stateId === column.state.id && dropIndicator.slotIndex === cardIndex;
                      const showBottomLine =
                        dropIndicator?.stateId === column.state.id &&
                        dropIndicator.slotIndex === cardIndex + 1 &&
                        cardIndex === column.issues.length - 1;
                      const assigneeName = issue.assigneeAccountId
                        ? (memberNameByAccountId.get(issue.assigneeAccountId) ?? "Przypisana osoba")
                        : null;

                      const actionMenu = canWrite ? (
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
                            <MenuLabel>Przenieś do…</MenuLabel>
                            {columns.map((targetCol) => {
                              const isCurrent = targetCol.state.id === issue.stateId;
                              return (
                                <MenuItem
                                  key={targetCol.state.id}
                                  disabled={isCurrent}
                                  icon={
                                    isCurrent ? (
                                      <Check aria-hidden />
                                    ) : (
                                      <StateIcon category={targetCol.state.category} color={targetCol.state.color} />
                                    )
                                  }
                                  onSelect={() => {
                                    const plan = computeBoardMoveToStateEnd(issues, issue.id, targetCol.state.id);
                                    void executeMove(plan);
                                  }}
                                >
                                  {targetCol.state.name}
                                </MenuItem>
                              );
                            })}
                            <MenuSeparator />
                            <MenuLabel>Kolejność w kolumnie</MenuLabel>
                            <MenuItem
                              disabled={cardIndex === 0}
                              icon={<ArrowUp aria-hidden />}
                              onSelect={() => {
                                const plan = computeKeyboardBoardStep(issues, issue.id, "up");
                                void executeMove(plan);
                              }}
                            >
                              Przenieś wyżej
                            </MenuItem>
                            <MenuItem
                              disabled={cardIndex === column.issues.length - 1}
                              icon={<ArrowDown aria-hidden />}
                              onSelect={() => {
                                const plan = computeKeyboardBoardStep(issues, issue.id, "down");
                                void executeMove(plan);
                              }}
                            >
                              Przenieś niżej
                            </MenuItem>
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
                          isDragging={isDragging}
                          isPending={isPending}
                          showTopLine={showTopLine}
                          showBottomLine={showBottomLine}
                          actionMenu={actionMenu}
                          onDragStart={(event) => handleCardDragStart(event, issue.id)}
                          onDragEnd={handleDragEnd}
                          onDragOver={(event) => handleCardDragOver(event, column.state.id, cardIndex)}
                          onDrop={(event) => {
                            event.stopPropagation();
                            handleDropOnColumn(event, column.state.id, column.issues);
                          }}
                        />
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {nextCursor ? (
        <div className="flex justify-center pt-1">
          <Button variant="secondary" size="sm" disabled={loadingMore} onClick={() => void handleLoadMore()}>
            {loadingMore ? "Wczytywanie…" : "Wczytaj więcej zadań"}
          </Button>
        </div>
      ) : null}

      {canSaveAsView ? (
        <SaveViewDialog
          open={saveDialogOpen}
          onOpenChange={setSaveDialogOpen}
          filters={issueFiltersToSavedViewFilters(filters, { teamId: team.id })}
          layout="BOARD"
          sort="manual"
          team={team}
          canShareWithTeam={canWrite}
        />
      ) : null}
    </div>
  );
}
