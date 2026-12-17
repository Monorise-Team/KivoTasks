"use client";

import { ApiError, type Cycle, type Team } from "@kivotasks/client";
import { Badge, Banner, Button, Card, EmptyState, Skeleton, TextField, cn, useToast } from "@monorise-team/ui";
import { ArrowLeft, ChevronRight, Kanban, ListTodo, Pencil, Plus, RefreshCcw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { APP_PATHS, findTeamByKey, formatApiError } from "../app-views";
import {
  CYCLE_STATUS_LABELS,
  CYCLE_STATUS_TONES,
  formatCycleDateRange,
  formatCycleName,
  formatCycleTimeHint,
} from "../cycle-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { ProgressHistoryChart } from "./ProgressHistoryChart";
import { TimeTotal } from "./TimeTotal";
import { ProjectProgressDisplay } from "./IssueBadges";
import { CycleIssuesList } from "./IssueListView";
import { CycleBoard } from "./TeamBoardView";

export interface CycleDetailViewProps {
  readonly teamKey: string;
  readonly cycleId: string;
  readonly activeTab: "list" | "board";
}

export function CycleDetailView({ teamKey, cycleId, activeTab }: CycleDetailViewProps) {
  const { teams, teamsLoading } = useKivoTasks();
  const team = useMemo(() => findTeamByKey(teams, teamKey), [teams, teamKey]);

  if (teamsLoading && !team) {
    return <CycleDetailSkeleton />;
  }

  if (!team) {
    return (
      <CycleNotFound teamKey={null} message="Zespół o podanym kluczu nie istnieje albo nie masz do niego dostępu." />
    );
  }

  return <CycleDetailSurface key={`${team.id}:${cycleId}`} team={team} cycleId={cycleId} activeTab={activeTab} />;
}

function CycleDetailSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie cyklu">
      <Skeleton className="h-9 w-72" />
      <Skeleton className="h-6 w-96" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

function CycleNotFound({ teamKey, message }: { teamKey: string | null; message: string }) {
  return (
    <Card surface="middle" className="p-8">
      <EmptyState
        icon={<RefreshCcw aria-hidden />}
        title="Nie znaleziono cyklu"
        description={message}
        action={
          <Button asChild variant="primary">
            <Link href={teamKey ? APP_PATHS.teamCycles(teamKey) : APP_PATHS.teams}>
              {teamKey ? "Wróć do cykli zespołu" : "Wróć do listy zespołów"}
            </Link>
          </Button>
        }
      />
    </Card>
  );
}

function CycleDetailSurface({
  team,
  cycleId,
  activeTab,
}: {
  team: Team;
  cycleId: string;
  activeTab: "list" | "board";
}) {
  const { toast } = useToast();
  const {
    client,
    todayYmd,
    canRead,
    canWriteTeam,
    markTeamWriteDenied,
    issuesRevision,
    openCreateIssue,
    setActiveCycleCreateDefaults,
  } = useKivoTasks();

  const [manualReload, setManualReload] = useState(0);
  const fetchKey = `${cycleId}#${issuesRevision}#${manualReload}`;
  const [cycleState, setCycleState] = useState<{
    readonly key: string;
    readonly cycle: Cycle | null;
    readonly error: { readonly status: number; readonly message: string } | null;
  } | null>(null);

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    client.cycles
      .get(cycleId)
      .then((cycle) => {
        if (cancelled) return;
        setCycleState({ key: fetchKey, cycle, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setCycleState({
          key: fetchKey,
          cycle: null,
          error: {
            status: error instanceof ApiError ? error.status : 500,
            message: formatApiError(error, "Nie udało się wczytać cyklu."),
          },
        });
      });
    return () => {
      cancelled = true;
    };
  }, [canRead, client, cycleId, fetchKey]);

  const settled = cycleState?.key === fetchKey ? cycleState : null;
  // Przy odświeżeniu (np. po zmianie zadania) zostawiamy poprzedni cykl, żeby widok nie migał
  const loadedCycle = cycleState?.cycle?.id === cycleId ? cycleState.cycle : (settled?.cycle ?? null);
  const cycle = loadedCycle && loadedCycle.teamId === team.id ? loadedCycle : null;
  const loading = canRead && !settled && !loadedCycle;

  const canWrite = canWriteTeam(team.id);
  const isOpen = cycle !== null && cycle.status !== "COMPLETED";

  // Klawisz C na stronie otwartego cyklu tworzy zadanie od razu w tym cyklu
  useEffect(() => {
    if (cycle && isOpen && canWrite) {
      setActiveCycleCreateDefaults({ teamId: team.id, cycleId: cycle.id });
    } else {
      setActiveCycleCreateDefaults(null);
    }
    return () => setActiveCycleCreateDefaults(null);
  }, [cycle, isOpen, canWrite, team.id, setActiveCycleCreateDefaults]);

  // Zmiana nazwy cyklu
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);

  const startRename = useCallback(() => {
    if (!cycle) return;
    setNameDraft(cycle.name ?? "");
    setNameError(null);
    setRenaming(true);
  }, [cycle]);

  const handleRename = async (event: FormEvent) => {
    event.preventDefault();
    if (!cycle || savingName) return;
    const trimmed = nameDraft.trim();
    if (trimmed.length > 80) {
      setNameError("Nazwa cyklu może mieć najwyżej 80 znaków.");
      return;
    }
    const nextName = trimmed.length > 0 ? trimmed : null;
    if (nextName === (cycle.name?.trim() || null)) {
      setRenaming(false);
      return;
    }
    setSavingName(true);
    setNameError(null);
    try {
      const updated = await client.cycles.update(cycle.id, { name: nextName });
      setCycleState({ key: fetchKey, cycle: updated, error: null });
      setRenaming(false);
      toast({
        title: nextName ? `Zmieniono nazwę na „${nextName}”` : `Przywrócono nazwę „${formatCycleName(updated)}”`,
        tone: "success",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamWriteDenied(team.id);
      }
      setNameError(formatApiError(error, "Nie udało się zmienić nazwy cyklu."));
    } finally {
      setSavingName(false);
    }
  };

  if (!canRead) {
    return <Banner tone="warning" message="Twoja rola nie obejmuje podglądu zadań w tym zespole." />;
  }

  if (loading) {
    return <CycleDetailSkeleton />;
  }

  if (!cycle) {
    const status = settled?.error?.status;
    return (
      <div className="flex flex-col gap-3">
        <CycleNotFound
          teamKey={team.key}
          message={
            status === undefined || status === 404 || loadedCycle
              ? "Ten cykl nie istnieje albo należy do innego zespołu. Przyszłe cykle znikają, gdy zespół skróci plan albo wyłączy cykle."
              : (settled?.error?.message ?? "Nie udało się wczytać cyklu.")
          }
        />
        {status !== undefined && status !== 404 ? (
          <div className="flex justify-center">
            <Button variant="secondary" size="sm" onClick={() => setManualReload((prev) => prev + 1)}>
              Spróbuj ponownie
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const tabClass = (active: boolean) =>
    cn(
      "mr-press mr-no-text-shadow inline-flex h-8 items-center gap-1.5 rounded-control px-2.5 text-sm font-medium transition-colors [&_svg]:size-4",
      active ? "bg-bg-selected text-accent-strong" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
    );
  const hint = formatCycleTimeHint(cycle, todayYmd);
  const name = formatCycleName(cycle);

  const header = (
    <div className="flex flex-col gap-3 border-b border-border-primary pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Ścieżka cyklu" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
          <Button asChild variant="ghost" size="xs" icon={<ArrowLeft aria-hidden />}>
            <Link href={APP_PATHS.teamCycles(team.key)}>
              <span className="font-mono">{team.key}</span> Cykle
            </Link>
          </Button>
          <ChevronRight className="size-3.5 text-text-tertiary" aria-hidden />
          {renaming ? (
            <form onSubmit={(event) => void handleRename(event)} className="flex flex-wrap items-start gap-2">
              <div className="w-64">
                <TextField
                  label="Nazwa cyklu"
                  value={nameDraft}
                  maxLength={80}
                  placeholder={`Cykl ${cycle.number}`}
                  hint="Zostaw puste, aby wrócić do numeru cyklu."
                  error={nameError}
                  disabled={savingName}
                  autoFocus
                  onChange={(event) => {
                    setNameDraft(event.target.value);
                    setNameError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setRenaming(false);
                    }
                  }}
                />
              </div>
              <div className="flex items-center gap-2 pt-6">
                <Button type="submit" variant="primary" size="sm" disabled={savingName}>
                  {savingName ? "Zapisywanie…" : "Zapisz"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={savingName}
                  onClick={() => setRenaming(false)}
                >
                  Anuluj
                </Button>
              </div>
            </form>
          ) : (
            <>
              <h1 className="truncate text-xl font-semibold text-text-primary">{name}</h1>
              {cycle.name?.trim() ? <span className="text-sm text-text-tertiary">Cykl {cycle.number}</span> : null}
            </>
          )}
          <Badge tone={CYCLE_STATUS_TONES[cycle.status]}>{CYCLE_STATUS_LABELS[cycle.status]}</Badge>
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          {canWrite && isOpen ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus aria-hidden />}
              onClick={() => openCreateIssue({ teamId: team.id, cycleId: cycle.id })}
            >
              Nowe zadanie
            </Button>
          ) : null}
          {canWrite && !renaming ? (
            <Button variant="secondary" size="sm" icon={<Pencil aria-hidden />} onClick={startRename}>
              Zmień nazwę
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-text-secondary">
        <span className="tabular-nums">{formatCycleDateRange(cycle, todayYmd)}</span>
        {hint ? <span>{hint}</span> : null}
        {cycle.status === "COMPLETED" && cycle.rolledOverCount ? (
          <span>Przeniesione do następnego cyklu: {cycle.rolledOverCount}</span>
        ) : null}
        <ProjectProgressDisplay progress={cycle.progress} showCounts className="w-64" />
        <TimeTotal kind="cycle" id={cycle.id} />
      </div>

      <nav aria-label={`Widoki cyklu ${name}`} className="flex items-center gap-1">
        <Link
          href={APP_PATHS.cycleDetail(team.key, cycle.id)}
          aria-current={activeTab === "list" ? "page" : undefined}
          className={tabClass(activeTab === "list")}
        >
          <ListTodo aria-hidden />
          Lista
        </Link>
        <Link
          href={APP_PATHS.cycleBoard(team.key, cycle.id)}
          aria-current={activeTab === "board" ? "page" : undefined}
          className={tabClass(activeTab === "board")}
        >
          <Kanban aria-hidden />
          Tablica
        </Link>
      </nav>

      {activeTab === "list" && cycle.status !== "UPCOMING" ? (
        <section aria-labelledby="cycle-progress-heading" className="flex flex-col gap-2">
          <h2 id="cycle-progress-heading" className="text-sm font-semibold text-text-primary">
            Przebieg cyklu
          </h2>
          <ProgressHistoryChart
            kind="cycle"
            id={cycle.id}
            label={`Przebieg cyklu ${name}`}
            padUntil={cycle.endsOn}
            height={180}
          />
        </section>
      ) : null}

      {cycle.status === "COMPLETED" ? (
        <Banner
          tone="neutral"
          message="Ten cykl jest zamknięty. Nieukończone zadania przeszły do następnego cyklu, a nowych zadań nie można już do niego dodać."
        />
      ) : null}
    </div>
  );

  return activeTab === "board" ? (
    <CycleBoard team={team} cycle={cycle} header={header} />
  ) : (
    <CycleIssuesList team={team} cycle={cycle} header={header} />
  );
}
