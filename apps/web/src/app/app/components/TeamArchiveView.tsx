"use client";

import { ApiError, type CompanyDayOff, type IssueListItem, type Team } from "@kivotasks/client";
import { Badge, Banner, Button, Card, EmptyState, SearchField, Skeleton, useToast } from "@monorise-team/ui";
import { Archive, ArchiveRestore, ArrowLeft, ChevronRight, Settings, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { APP_PATHS, findTeamByKey, formatApiError } from "../app-views";
import { formatArchivedSinceLabel } from "../issue-archive-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { IssueRow } from "./IssueRow";

const ARCHIVE_PAGE_LIMIT = 50;
const EMPTY_DAYS_OFF: ReadonlyMap<string, CompanyDayOff> = new Map();

export function TeamArchiveView({ teamKey }: { teamKey: string }) {
  const { teams, teamsLoading } = useKivoTasks();
  const team = useMemo(() => findTeamByKey(teams, teamKey), [teams, teamKey]);

  if (teamsLoading && !team) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie archiwum zespołu">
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

  return <TeamArchiveSurface key={team.id} team={team} />;
}

function TeamArchiveSurface({ team }: { team: Team }) {
  const { toast } = useToast();
  const { client, todayYmd, canRead, canWriteTeam, markTeamWriteDenied, registerSearchFocus, bumpIssuesRevision } =
    useKivoTasks();

  const [searchDraft, setSearchDraft] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [listState, setListState] = useState<{
    readonly key: string;
    readonly items: IssueListItem[];
    readonly nextCursor: string | null;
    readonly error: string | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [paginationError, setPaginationError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [restoringIds, setRestoringIds] = useState<Set<string>>(() => new Set());

  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    registerSearchFocus(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => registerSearchFocus(null);
  }, [registerSearchFocus]);

  useEffect(() => {
    const trimmed = searchDraft.trim();
    if (trimmed === appliedQuery) return;
    const timer = window.setTimeout(() => {
      setAppliedQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchDraft, appliedQuery]);

  const fetchKey = `${team.id}#${appliedQuery}`;

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    client.issues
      .list({
        teamId: team.id,
        archived: "only",
        ...(appliedQuery ? { q: appliedQuery } : {}),
        limit: ARCHIVE_PAGE_LIMIT,
      })
      .then((result) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          items: result.items,
          nextCursor: result.nextCursor,
          error: null,
        });
        setPaginationError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          items: [],
          nextCursor: null,
          error: formatApiError(error, "Nie udało się pobrać archiwum zadań."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, client, team.id, appliedQuery, fetchKey]);

  const settled = listState?.key === fetchKey ? listState : null;
  const loading = canRead && !settled;
  const items = settled?.items ?? [];
  const nextCursor = settled?.nextCursor ?? null;
  const error = paginationError ?? settled?.error ?? null;
  const canWrite = canWriteTeam(team.id);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setPaginationError(null);
    try {
      const result = await client.issues.list({
        teamId: team.id,
        archived: "only",
        ...(appliedQuery ? { q: appliedQuery } : {}),
        limit: ARCHIVE_PAGE_LIMIT,
        cursor: nextCursor,
      });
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
      setPaginationError(formatApiError(err, "Nie udało się wczytać kolejnych zadań z archiwum."));
    } finally {
      setLoadingMore(false);
    }
  };

  const handleUnarchive = async (issue: IssueListItem) => {
    if (!canWrite || restoringIds.has(issue.id)) return;
    setRestoringIds((prev) => {
      const next = new Set(prev);
      next.add(issue.id);
      return next;
    });
    setActionError(null);
    try {
      const restored = await client.issues.unarchive(issue.id);
      setListState((prev) => {
        if (!prev || prev.key !== fetchKey) return prev;
        return {
          ...prev,
          items: prev.items.filter((item) => item.id !== issue.id),
        };
      });
      bumpIssuesRevision();
      toast({
        title: `Przywrócono zadanie ${restored.identifier}`,
        description: restored.title,
        tone: "success",
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.code === "PERMISSION_DENIED") {
        markTeamWriteDenied(team.id);
      }
      const message = formatApiError(err, "Nie udało się przywrócić zadania.");
      setActionError(message);
      toast({
        title: `Nie udało się przywrócić zadania ${issue.identifier}`,
        description: message,
        tone: "danger",
      });
    } finally {
      setRestoringIds((prev) => {
        const next = new Set(prev);
        next.delete(issue.id);
        return next;
      });
    }
  };

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-primary pb-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        <nav
          aria-label={`Ścieżka archiwum zespołu ${team.name}`}
          className="flex flex-wrap items-center gap-1.5 text-sm"
        >
          <Button asChild variant="ghost" size="xs" icon={<ArrowLeft aria-hidden />}>
            <Link href={APP_PATHS.teamIssues(team.key)}>
              {team.key} · {team.name}
            </Link>
          </Button>
          <ChevronRight className="size-3.5 text-text-tertiary" aria-hidden />
          <Badge tone="neutral">Archiwum</Badge>
        </nav>
        <h1 className="truncate text-xl font-semibold text-text-primary">Archiwum zespołu {team.name}</h1>
      </div>

      <Button asChild variant="secondary" size="sm" icon={<Settings aria-hidden />}>
        <Link href={`${APP_PATHS.teamSettings(team.key)}?tab=archive`}>Ustawienia archiwum</Link>
      </Button>
    </div>
  );

  if (!canRead) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Banner tone="warning" message="Twoja rola nie obejmuje podglądu zadań w tym zespole." />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {header}

      <SearchField
        ref={searchInputRef}
        value={searchDraft}
        shortcut="/"
        placeholder="Szukaj w archiwum po tytule, opisie lub identyfikatorze…"
        aria-label="Szukaj w archiwum zespołu"
        onChange={(event) => setSearchDraft(event.target.value)}
      />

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

      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

      {loading ? (
        <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie zadań w archiwum">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : items.length === 0 ? (
        <Card surface="middle" className="p-8">
          {appliedQuery ? (
            <EmptyState
              icon={<Archive aria-hidden />}
              title="Brak pasujących zadań w archiwum"
              description="Zmień lub wyczyść frazę wyszukiwania, aby zobaczyć wszystkie zadania w archiwum zespołu."
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSearchDraft("");
                    setAppliedQuery("");
                  }}
                >
                  Wyczyść wyszukiwanie
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={<Archive aria-hidden />}
              title="Archiwum jest puste"
              description="Zamknięte i anulowane zadania trafiają tutaj po czasie wybranym w ustawieniach zespołu."
            />
          )}
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          <div
            className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
            role="region"
            aria-label={`Zarchiwizowane zadania zespołu ${team.name}`}
          >
            {items.map((issue) => {
              const isRestoring = restoringIds.has(issue.id);
              return (
                <IssueRow
                  key={issue.id}
                  issue={issue}
                  todayYmd={todayYmd}
                  companyDaysOffByDate={EMPTY_DAYS_OFF}
                  assigneeName={null}
                  showStateIcon
                  showStateBadge
                  hideProjectBadge
                  hideLabels
                  hideDueDate
                  hideAssignee
                  hideArchivedBadge
                  metaText={issue.archivedAt ? formatArchivedSinceLabel(issue.archivedAt) : null}
                  action={
                    canWrite ? (
                      <Button
                        variant="secondary"
                        size="xs"
                        icon={<ArchiveRestore aria-hidden />}
                        disabled={isRestoring}
                        onClick={() => void handleUnarchive(issue)}
                      >
                        {isRestoring ? "Przywracanie…" : "Przywróć"}
                      </Button>
                    ) : null
                  }
                />
              );
            })}
          </div>

          {nextCursor ? (
            <div className="flex justify-center pt-1">
              <Button variant="secondary" size="md" disabled={loadingMore} onClick={() => void handleLoadMore()}>
                {loadingMore ? "Wczytywanie…" : "Pokaż więcej"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
