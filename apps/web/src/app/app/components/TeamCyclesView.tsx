"use client";

import type { Cycle, Team } from "@kivotasks/client";
import { Badge, Banner, Button, Card, EmptyState, Skeleton } from "@monorise-team/ui";
import { ChevronRight, RefreshCcw, Settings, Users } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { APP_PATHS, findTeamByKey, formatApiError } from "../app-views";
import {
  CYCLE_STATUS_LABELS,
  CYCLE_STATUS_TONES,
  formatCycleDateRange,
  formatCycleName,
  formatCycleTimeHint,
} from "../cycle-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { ProjectProgressDisplay, TeamHeader } from "./IssueBadges";

const COMPLETED_PAGE_SIZE = 10;

export function TeamCyclesView({ teamKey }: { teamKey: string }) {
  const { teams, teamsLoading } = useKivoTasks();
  const team = useMemo(() => findTeamByKey(teams, teamKey), [teams, teamKey]);

  if (teamsLoading && !team) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie cykli zespołu">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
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

  return <TeamCyclesSurface key={team.id} team={team} />;
}

function TeamCyclesSurface({ team }: { team: Team }) {
  const { client, todayYmd, canRead, canWriteTeam, canManageTeamById, openCreateIssue, issuesRevision } =
    useKivoTasks();

  const canWrite = canWriteTeam(team.id);
  const canManage = canManageTeamById(team.id);
  const fetchKey = `${team.id}#${team.cyclesEnabled}#${issuesRevision}`;

  const [cyclesState, setCyclesState] = useState<{
    readonly key: string;
    readonly active: readonly Cycle[];
    readonly completed: readonly Cycle[];
    readonly nextCursor: string | null;
    readonly error: string | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  useEffect(() => {
    if (!canRead || !team.cyclesEnabled) return;
    let cancelled = false;
    Promise.all([
      client.cycles.list(team.id, { status: "active" }),
      client.cycles.list(team.id, { status: "completed", limit: COMPLETED_PAGE_SIZE }),
    ])
      .then(([active, completed]) => {
        if (cancelled) return;
        setCyclesState({
          key: fetchKey,
          active: active.items,
          completed: completed.items,
          nextCursor: completed.nextCursor,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setCyclesState({
          key: fetchKey,
          active: [],
          completed: [],
          nextCursor: null,
          error: formatApiError(error, "Nie udało się pobrać cykli zespołu."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [canRead, client, team.id, team.cyclesEnabled, fetchKey]);

  const current = cyclesState?.key === fetchKey ? cyclesState : null;
  const loading = canRead && team.cyclesEnabled && !current;

  const handleLoadMore = useCallback(async () => {
    if (!current?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const page = await client.cycles.list(team.id, {
        status: "completed",
        limit: COMPLETED_PAGE_SIZE,
        cursor: current.nextCursor,
      });
      setCyclesState((prev) =>
        prev && prev.key === current.key
          ? { ...prev, completed: [...prev.completed, ...page.items], nextCursor: page.nextCursor }
          : prev,
      );
    } catch (error) {
      setLoadMoreError(formatApiError(error, "Nie udało się wczytać starszych cykli."));
    } finally {
      setLoadingMore(false);
    }
  }, [client, current, loadingMore, team.id]);

  const header = (
    <TeamHeader
      team={team}
      activeTab="cycles"
      canWrite={canWrite}
      canManage={canManage}
      onNewIssue={() => openCreateIssue({ teamId: team.id })}
    />
  );

  if (!canRead) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Banner tone="warning" message="Twoja rola nie obejmuje podglądu zadań w tym zespole." />
      </div>
    );
  }

  if (!team.cyclesEnabled) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<RefreshCcw aria-hidden />}
            title="Cykle są wyłączone"
            description={
              canManage
                ? "Cykle dzielą pracę zespołu na krótkie, powtarzalne okresy, np. po 2 tygodnie. Włącz je w ustawieniach zespołu."
                : "Cykle dzielą pracę zespołu na krótkie, powtarzalne okresy. Włączyć je może administrator zespołu."
            }
            action={
              canManage ? (
                <Button asChild variant="primary" icon={<Settings aria-hidden />}>
                  <Link href={`${APP_PATHS.teamSettings(team.key)}?tab=cycles`}>Ustawienia cykli</Link>
                </Button>
              ) : undefined
            }
          />
        </Card>
      </div>
    );
  }

  const currentCycles = current?.active.filter((cycle) => cycle.status === "CURRENT") ?? [];
  const upcomingCycles = current?.active.filter((cycle) => cycle.status === "UPCOMING") ?? [];
  const completedCycles = current?.completed ?? [];

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {header}

      {current?.error ? <Banner tone="danger" message={current.error} /> : null}

      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie cykli">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : (
        <>
          <CycleSection title="Bieżący cykl" count={currentCycles.length}>
            {currentCycles.length === 0 ? (
              <p className="px-1 text-sm text-text-secondary">
                Teraz nie trwa żaden cykl. Następny zacznie się w dniu startu ustawionym dla zespołu.
              </p>
            ) : (
              <CycleRows cycles={currentCycles} teamKey={team.key} todayYmd={todayYmd} />
            )}
          </CycleSection>

          <CycleSection title="Przyszłe cykle" count={upcomingCycles.length}>
            {upcomingCycles.length === 0 ? (
              <p className="px-1 text-sm text-text-secondary">Brak zaplanowanych cykli.</p>
            ) : (
              <CycleRows cycles={upcomingCycles} teamKey={team.key} todayYmd={todayYmd} />
            )}
          </CycleSection>

          <CycleSection title="Zamknięte cykle" count={completedCycles.length > 0 ? completedCycles.length : null}>
            {completedCycles.length === 0 ? (
              <p className="px-1 text-sm text-text-secondary">
                Tu pojawią się zakończone cykle z podsumowaniem: ile zadań ukończono i ile przeszło dalej.
              </p>
            ) : (
              <CycleRows cycles={completedCycles} teamKey={team.key} todayYmd={todayYmd} />
            )}
            {loadMoreError ? <Banner tone="danger" message={loadMoreError} /> : null}
            {current?.nextCursor ? (
              <div className="flex justify-center">
                <Button variant="secondary" size="sm" disabled={loadingMore} onClick={() => void handleLoadMore()}>
                  {loadingMore ? "Wczytywanie…" : "Pokaż starsze cykle"}
                </Button>
              </div>
            ) : null}
          </CycleSection>

          {canManage ? (
            <p className="px-1 text-xs text-text-tertiary">
              Długość cykli, dzień startu i liczbę przyszłych cykli zmienisz w{" "}
              <Link
                href={`${APP_PATHS.teamSettings(team.key)}?tab=cycles`}
                className="font-medium text-accent-strong hover:underline"
              >
                ustawieniach zespołu
              </Link>
              .
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function CycleSection({ title, count, children }: { title: string; count: number | null; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5" aria-label={title}>
      <div className="flex items-center gap-2 px-1">
        <h2 className="text-base font-semibold text-text-primary">{title}</h2>
        {count !== null && count > 0 ? <Badge tone="neutral">{count}</Badge> : null}
      </div>
      {children}
    </section>
  );
}

function CycleRows({ cycles, teamKey, todayYmd }: { cycles: readonly Cycle[]; teamKey: string; todayYmd: string }) {
  return (
    <div
      className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
      role="list"
    >
      {cycles.map((cycle) => (
        <CycleRow key={cycle.id} cycle={cycle} teamKey={teamKey} todayYmd={todayYmd} />
      ))}
    </div>
  );
}

function CycleRow({ cycle, teamKey, todayYmd }: { cycle: Cycle; teamKey: string; todayYmd: string }) {
  const hint = formatCycleTimeHint(cycle, todayYmd);
  const name = formatCycleName(cycle);
  const hasCustomName = Boolean(cycle.name?.trim());

  return (
    <div role="listitem">
      <Link
        href={APP_PATHS.cycleDetail(teamKey, cycle.id)}
        className="group grid gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-bg-hover sm:grid-cols-[minmax(0,1fr)_14rem_auto] sm:items-center"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate text-sm font-semibold text-text-primary">{name}</span>
            {hasCustomName ? <span className="text-xs text-text-tertiary">Cykl {cycle.number}</span> : null}
            <Badge tone={CYCLE_STATUS_TONES[cycle.status]}>{CYCLE_STATUS_LABELS[cycle.status]}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
            <span className="tabular-nums">{formatCycleDateRange(cycle, todayYmd)}</span>
            {hint ? <span>{hint}</span> : null}
            {cycle.status === "COMPLETED" && cycle.rolledOverCount ? (
              <span>Przeniesione dalej: {cycle.rolledOverCount}</span>
            ) : null}
          </div>
        </div>
        <ProjectProgressDisplay progress={cycle.progress} showCounts />
        <ChevronRight
          className="hidden size-4 text-text-tertiary transition-colors group-hover:text-text-secondary sm:block"
          aria-hidden
        />
      </Link>
    </div>
  );
}
