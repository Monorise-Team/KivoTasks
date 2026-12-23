"use client";

import type { Team } from "@kivotasks/client";
import type { IssueInsights } from "@kivotasks/contracts";
import {
  BarList,
  Banner,
  Button,
  Card,
  EmptyState,
  LineChart,
  Select,
  Skeleton,
  StatTile,
  type BarListItem,
} from "@monorise-team/ui";
import { ChartLine } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { APP_PATHS, findTeamByKey, formatApiError } from "../app-views";
import {
  INSIGHTS_BUCKET_LABELS,
  INSIGHTS_WEEKS_LABELS,
  formatChartDay,
  formatDurationHours,
  formatDurationSummary,
  formatWeekTitle,
  insightsListHref,
  parseInsightsWeeks,
} from "../insights-ui";
import { PRIORITY_FILTER_OPTIONS, formatMemberName, formatPriorityLabel } from "../issue-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { TeamHeader } from "./IssueBadges";
import { useTeamFilterMetadata } from "./IssueFilterBar";

/** Zakładka „Statystyki” zespołu (etap 4d-2, wzorem Linear Insights). */
export function TeamInsightsView({ teamKey }: { teamKey: string }) {
  const { teams, teamsLoading } = useKivoTasks();
  const team = useMemo(() => findTeamByKey(teams, teamKey), [teams, teamKey]);

  if (teamsLoading && !team) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie statystyk zespołu">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!team) {
    return (
      <Card surface="middle" className="p-8">
        <EmptyState
          icon={<ChartLine aria-hidden />}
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

  return <TeamInsightsSurface key={team.id} team={team} />;
}

function ChartCard({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <Card surface="middle" className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
        {hint ? <p className="text-xs text-text-tertiary">{hint}</p> : null}
      </div>
      {children}
    </Card>
  );
}

function TeamInsightsSurface({ team }: { team: Team }) {
  const { client, me, canWriteTeam, canManageTeamById, openCreateIssue, issuesRevision } = useKivoTasks();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const meta = useTeamFilterMetadata(team);

  const weeks = parseInsightsWeeks(searchParams.get("weeks"));
  const assignee = searchParams.get("assignee") ?? "";
  const rawPriority = searchParams.get("priority") ?? "";
  const priority = /^[0-4]$/.test(rawPriority) ? rawPriority : "";

  const fetchKey = `${team.id}#${weeks}#${assignee}#${priority}#${issuesRevision}`;
  const [state, setState] = useState<{
    readonly key: string;
    readonly insights: IssueInsights | null;
    readonly error: string | null;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.insights
      .get({
        teamId: team.id,
        weeks,
        assignee: assignee || undefined,
        priority: priority === "" ? undefined : Number(priority),
      })
      .then((insights) => {
        if (!cancelled) setState({ key: fetchKey, insights, error: null });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ key: fetchKey, insights: null, error: formatApiError(error, "Nie udało się wczytać statystyk.") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, team.id, weeks, assignee, priority, fetchKey]);

  const updateParam = (key: string, value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  const insights = state?.insights ?? null;
  const loading = !state || (state.key !== fetchKey && !insights);
  const activeFilters = { assignee: assignee || undefined, priority: priority || undefined };
  const openList = (filter: Parameters<typeof insightsListHref>[1]) =>
    router.push(insightsListHref(team.key, { ...activeFilters, ...filter }));

  const memberNames = useMemo(
    () => new Map(meta.members.map((member) => [member.accountId.toLowerCase(), formatMemberName(member)])),
    [meta.members],
  );

  const totals = useMemo(() => {
    const weekly = insights?.weekly ?? [];
    return {
      created: weekly.reduce((sum, week) => sum + week.created, 0),
      completed: weekly.reduce((sum, week) => sum + week.completed, 0),
    };
  }, [insights]);

  const stateItems: BarListItem[] = (insights?.open.byState ?? []).map((row) => ({
    key: row.stateId,
    label: row.name,
    value: row.count,
  }));
  const assigneeItems: BarListItem[] = (insights?.open.byAssignee ?? []).map((row) => ({
    key: row.accountId ?? "none",
    label: row.accountId ? (memberNames.get(row.accountId.toLowerCase()) ?? "Osoba spoza zespołu") : "Nieprzypisane",
    value: row.count,
  }));
  const priorityItems: BarListItem[] = PRIORITY_FILTER_OPTIONS.flatMap((value) => {
    const row = insights?.open.byPriority.find((entry) => entry.priority === value);
    return row ? [{ key: String(value), label: formatPriorityLabel(value), value: row.count }] : [];
  });
  const labelItems: BarListItem[] = (insights?.open.byLabel ?? []).map((row) => ({
    key: row.labelId,
    label: row.name,
    value: row.count,
  }));
  const projectItems: BarListItem[] = (insights?.open.byProject ?? []).map((row) => ({
    key: row.projectId ?? "none",
    label: row.name ?? "Bez projektu",
    value: row.count,
  }));
  // Bez zamkniętych zadań pokazujemy „Brak danych w tym okresie” zamiast pięciu pustych słupków
  const bucketItems: BarListItem[] = (insights?.cycleTime.count ? insights.cycleTime.buckets : []).map((row) => ({
    key: row.bucket,
    label: INSIGHTS_BUCKET_LABELS[row.bucket],
    value: row.count,
  }));

  const cycleTime = insights?.cycleTime;
  const leadTime = insights?.leadTime;

  return (
    <div className="flex flex-col gap-5">
      <TeamHeader
        team={team}
        activeTab="insights"
        canWrite={canWriteTeam(team.id)}
        canManage={canManageTeamById(team.id)}
        onNewIssue={() => openCreateIssue({ teamId: team.id })}
      />

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filtry statystyk">
        <div className="w-52">
          <Select
            aria-label="Okres"
            value={String(weeks)}
            onChange={(event) => updateParam("weeks", event.target.value === "12" ? "" : event.target.value)}
          >
            {Object.entries(INSIGHTS_WEEKS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-48">
          <Select
            aria-label="Filtr osoby przypisanej"
            value={assignee}
            onChange={(event) => updateParam("assignee", event.target.value)}
          >
            <option value="">Wszyscy przypisani</option>
            {me.support ? null : <option value="me">Przypisane do mnie</option>}
            <option value="none">Nieprzypisane</option>
            {meta.members.map((member) => (
              <option key={member.accountId} value={member.accountId}>
                {formatMemberName(member)}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-44">
          <Select
            aria-label="Filtr priorytetu"
            value={priority}
            onChange={(event) => updateParam("priority", event.target.value)}
          >
            <option value="">Wszystkie priorytety</option>
            {PRIORITY_FILTER_OPTIONS.map((value) => (
              <option key={value} value={String(value)}>
                {formatPriorityLabel(value)}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {state?.error ? <Banner tone="danger" message={state.error} /> : null}

      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie statystyk zespołu">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
          <Skeleton className="h-72 w-full" />
        </div>
      ) : insights ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile label="Otwarte zadania" value={insights.open.total} hint="Bez triage i archiwum" />
            <StatTile
              label="Zamknięte w okresie"
              value={totals.completed}
              hint={`Utworzone w okresie: ${totals.created}`}
            />
            <StatTile
              label="Czas realizacji"
              value={formatDurationHours(cycleTime?.medianHours ?? null)}
              hint={
                cycleTime?.count
                  ? formatDurationSummary(cycleTime.count, cycleTime.medianHours, cycleTime.p75Hours)
                  : "Od statusu w toku do zamknięcia"
              }
            />
            <StatTile
              label="Od zgłoszenia do zamknięcia"
              value={formatDurationHours(leadTime?.medianHours ?? null)}
              hint={
                leadTime?.count
                  ? formatDurationSummary(leadTime.count, leadTime.medianHours, leadTime.p75Hours)
                  : "Od utworzenia zadania do zamknięcia"
              }
            />
          </div>

          <ChartCard
            title="Utworzone i zamknięte tygodniowo"
            hint={`Tygodnie od poniedziałku, strefa czasowa firmy (${insights.range.timeZone})`}
          >
            <LineChart
              label="Zadania utworzone i zamknięte tygodniowo"
              categories={insights.weekly.map((week) => formatChartDay(week.weekStart))}
              categoryTitles={insights.weekly.map((week) => formatWeekTitle(week.weekStart))}
              series={[
                { key: "created", label: "Utworzone", values: insights.weekly.map((week) => week.created), color: 1 },
                {
                  key: "completed",
                  label: "Zamknięte",
                  values: insights.weekly.map((week) => week.completed),
                  color: 2,
                },
              ]}
            />
          </ChartCard>

          <div className="grid gap-3 lg:grid-cols-2">
            <ChartCard title="Otwarte według statusu" hint="Kliknij wiersz, żeby otworzyć listę z filtrem.">
              <BarList items={stateItems} onSelect={(key) => openList({ stateId: key })} />
            </ChartCard>
            <ChartCard title="Otwarte według osoby">
              <BarList items={assigneeItems} onSelect={(key) => openList({ assignee: key })} />
            </ChartCard>
            <ChartCard title="Otwarte według priorytetu">
              <BarList items={priorityItems} onSelect={(key) => openList({ priority: key })} />
            </ChartCard>
            <ChartCard title="Czas realizacji" hint="Zadania zamknięte w okresie, od pierwszego statusu w toku">
              <BarList items={bucketItems} />
            </ChartCard>
            <ChartCard title="Otwarte według etykiety">
              <BarList items={labelItems} onSelect={(key) => openList({ labelId: key })} />
            </ChartCard>
            <ChartCard title="Otwarte według projektu">
              <BarList items={projectItems} onSelect={(key) => openList({ projectId: key })} />
            </ChartCard>
          </div>
        </>
      ) : null}
    </div>
  );
}
