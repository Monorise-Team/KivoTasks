"use client";

import { PROJECT_STATUSES, type ProjectStatus, type ProjectSummary } from "@kivotasks/client";
import { Avatar, Badge, Banner, Button, Card, Checkbox, EmptyState, Select, Skeleton, cn } from "@monorise-team/ui";
import { Calendar, CalendarOff, FolderKanban, Plus, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { findCompanyDayOff, formatCompanyDayOffLabel } from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import {
  DEFAULT_PROJECT_LIST_FILTERS,
  PROJECT_STATUS_LABELS,
  formatProjectDate,
  hasActiveProjectFilters,
  parseProjectListFilters,
  serializeProjectListFilters,
  toApiProjectListQuery,
  type ProjectListFilters,
} from "../project-ui";
import { ColorDot, ProjectProgressDisplay, ProjectsHeader, ProjectStatusBadge } from "./IssueBadges";

export function ProjectsListView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { client, me, teams, todayYmd, canRead, canManageProjects, projectsRevision, openCreateProject } =
    useKivoTasks();

  const filters = useMemo(() => parseProjectListFilters(searchParams), [searchParams]);
  const apiQuery = useMemo(() => toApiProjectListQuery(filters), [filters]);
  const [manualRefreshCount, setManualRefreshCount] = useState(0);

  const fetchKey = useMemo(
    () => `${JSON.stringify(apiQuery)}#${projectsRevision}#${manualRefreshCount}`,
    [apiQuery, projectsRevision, manualRefreshCount],
  );

  const [listState, setListState] = useState<{
    readonly key: string;
    readonly projects: readonly ProjectSummary[];
    readonly error: string | null;
  } | null>(null);

  const updateFilters = useCallback(
    (patch: Partial<ProjectListFilters>) => {
      const next: ProjectListFilters = { ...filters, ...patch };
      const serialized = serializeProjectListFilters(next);
      const basePath = pathname === "/app" ? "/" : pathname.startsWith("/app/") ? pathname.slice(4) : pathname;
      router.replace(serialized ? `${basePath}?${serialized}` : basePath, { scroll: false });
    },
    [filters, pathname, router],
  );

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    client.projects
      .list(apiQuery)
      .then((result) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          projects: result.projects,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setListState({
          key: fetchKey,
          projects: [],
          error: formatApiError(error, "Nie udało się pobrać listy projektów."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, client, apiQuery, fetchKey]);

  const settled = listState?.key === fetchKey ? listState : null;
  const loading = canRead && !settled;
  const projects = useMemo(() => settled?.projects ?? [], [settled]);
  const error = settled?.error ?? null;

  const targetDates = useMemo(() => projects.map((project) => project.targetDate), [projects]);
  const companyDaysOffByDate = useCompanyDaysOffForDates(targetDates);

  const filtersActive = hasActiveProjectFilters(filters);
  const filtersQuery = useMemo(() => serializeProjectListFilters(filters), [filters]);

  if (!canRead) {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-primary pb-4">
          <h1 className="text-xl font-semibold text-text-primary">Projekty</h1>
        </div>
        <Banner
          tone="warning"
          message="Twoja rola nie obejmuje podglądu zadań i projektów. Jeśli zarządzasz zespołami, przejdź do sekcji Zespoły."
        />
        <div>
          <Button asChild variant="secondary">
            <Link href={APP_PATHS.teams}>Przejdź do zespołów</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <ProjectsHeader
        activeTab="list"
        filtersQuery={filtersQuery}
        loading={loading}
        canManageProjects={canManageProjects}
        onRefresh={() => setManualRefreshCount((prev) => prev + 1)}
        onNewProject={openCreateProject}
      />

      {/* Pasek filtrów */}
      <div className="flex flex-wrap items-center gap-2 rounded-card border border-border-primary bg-bg-secondary/50 p-3.5">
        {me.support ? null : (
          <div
            role="group"
            aria-label="Zakres projektów"
            className="inline-flex shrink-0 items-center rounded-control border border-border-primary bg-bg-tertiary/60 p-0.5"
          >
            <Button
              type="button"
              variant={!filters.sharedWithMe ? "secondary" : "ghost"}
              size="xs"
              aria-pressed={!filters.sharedWithMe}
              onClick={() => updateFilters({ sharedWithMe: false })}
            >
              Wszystkie
            </Button>
            <Button
              type="button"
              variant={filters.sharedWithMe ? "secondary" : "ghost"}
              size="xs"
              aria-pressed={filters.sharedWithMe}
              onClick={() => updateFilters({ sharedWithMe: true, teamId: "" })}
            >
              Udostępnione mi
            </Button>
          </div>
        )}

        <div className="w-44">
          <Select
            aria-label="Filtr statusu projektu"
            value={filters.status}
            onChange={(event) => updateFilters({ status: event.target.value as ProjectStatus | "" })}
          >
            <option value="">Wszystkie statusy</option>
            {PROJECT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {PROJECT_STATUS_LABELS[status]}
              </option>
            ))}
          </Select>
        </div>

        {teams.length > 0 && !filters.sharedWithMe ? (
          <div className="w-52">
            <Select
              aria-label="Filtr zespołu"
              value={filters.teamId}
              onChange={(event) => updateFilters({ teamId: event.target.value })}
            >
              <option value="">Wszystkie zespoły</option>
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.key} · {team.name}
                </option>
              ))}
            </Select>
          </div>
        ) : null}

        <div className="flex items-center px-1">
          <Checkbox
            label="Pokaż zarchiwizowane"
            checked={filters.includeArchived}
            onCheckedChange={(checked) => updateFilters({ includeArchived: checked === true })}
          />
        </div>

        {filtersActive ? (
          <Button
            variant="ghost"
            size="sm"
            icon={<X aria-hidden />}
            onClick={() => updateFilters({ ...DEFAULT_PROJECT_LIST_FILTERS, sharedWithMe: filters.sharedWithMe })}
          >
            Wyczyść filtry
          </Button>
        ) : null}
      </div>

      {error ? (
        <Banner
          tone="danger"
          message={error}
          onDismiss={() => setListState((prev) => (prev ? { ...prev, error: null } : prev))}
        />
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie listy projektów">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : projects.length === 0 ? (
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<FolderKanban aria-hidden />}
            title={
              filtersActive
                ? "Brak projektów pasujących do filtrów"
                : filters.sharedWithMe
                  ? "Brak udostępnionych projektów"
                  : "Brak projektów"
            }
            description={
              filtersActive
                ? "Zmień lub wyczyść filtry albo włącz opcję „Pokaż zarchiwizowane”, aby zobaczyć więcej wyników."
                : filters.sharedWithMe
                  ? "Gdy ktoś udostępni Ci projekt jako gościowi, pojawi się on na tej liście."
                  : canManageProjects
                    ? "Utwórz pierwszy projekt, aby połączyć zadania zespołów, wyznaczyć kamienie milowe i publikować aktualizacje."
                    : "W dostępnych dla Ciebie zespołach nie ma jeszcze żadnych aktywnych projektów."
            }
            action={
              filtersActive ? (
                <Button
                  variant="secondary"
                  onClick={() => updateFilters({ ...DEFAULT_PROJECT_LIST_FILTERS, sharedWithMe: filters.sharedWithMe })}
                >
                  Wyczyść filtry
                </Button>
              ) : !filters.sharedWithMe && canManageProjects ? (
                <Button variant="primary" icon={<Plus aria-hidden />} onClick={openCreateProject}>
                  Nowy projekt
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div
          className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
          role="region"
          aria-label="Lista projektów"
        >
          {/* Nagłówek kolumn na większych ekranach */}
          <div className="hidden grid-cols-[minmax(0,2fr)_7.5rem_minmax(0,1fr)_8rem_5.5rem_9.5rem] items-center gap-3 bg-bg-tertiary/45 px-4 py-2 text-xs font-medium text-text-tertiary xl:grid">
            <span>Projekt</span>
            <span>Status</span>
            <span>Prowadzący</span>
            <span>Zespoły</span>
            <span>Termin</span>
            <span>Postęp</span>
          </div>

          {projects.map((project) => {
            const targetDayOff = findCompanyDayOff(project.targetDate, companyDaysOffByDate);
            const targetDayOffLabel = targetDayOff ? formatCompanyDayOffLabel(targetDayOff) : null;
            const targetTitle = project.targetDate
              ? targetDayOffLabel
                ? `Data docelowa: ${project.targetDate}. ${targetDayOffLabel}`
                : `Data docelowa: ${project.targetDate}`
              : undefined;

            return (
              <div
                key={project.id}
                className={cn(
                  "flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-row-hover xl:grid xl:grid-cols-[minmax(0,2fr)_7.5rem_minmax(0,1fr)_8rem_5.5rem_9.5rem] xl:gap-x-3",
                  project.archivedAt !== null && "opacity-75",
                )}
              >
                {/* Kolor + nazwa */}
                <div className="flex min-w-0 basis-full items-center gap-2.5 xl:basis-auto">
                  <ColorDot color={project.color} className="size-2.5" />
                  <Link
                    href={APP_PATHS.projectDetail(project.id)}
                    className="min-w-0 truncate text-sm font-medium text-text-primary hover:text-link hover:underline"
                  >
                    {project.name}
                  </Link>
                  {project.viewerAccess === "GUEST" ? (
                    <Badge tone="accent" className="shrink-0">
                      Gość
                    </Badge>
                  ) : null}
                  {project.archivedAt !== null ? (
                    <Badge tone="neutral" className="shrink-0">
                      Zarchiwizowany
                    </Badge>
                  ) : null}
                </div>

                {/* Status */}
                <div className="flex items-center">
                  <ProjectStatusBadge status={project.status} />
                </div>

                {/* Osoba prowadząca */}
                <div className="flex min-w-0 items-center gap-1.5 text-xs text-text-secondary">
                  {project.lead ? (
                    <>
                      <Avatar name={project.lead.name} seed={project.lead.accountId} size="sm" />
                      <span className="truncate" title={project.lead.name}>
                        {project.lead.name}
                      </span>
                    </>
                  ) : (
                    <span className="text-text-tertiary">Brak</span>
                  )}
                </div>

                {/* Zespoły */}
                <div className="flex flex-wrap items-center gap-1">
                  {project.teams.map((team) => (
                    <Badge key={team.id} tone="neutral" className="px-1.5 font-mono text-[11px]" title={team.name}>
                      {team.key}
                    </Badge>
                  ))}
                </div>

                {/* Data docelowa */}
                <div className="flex items-center">
                  {project.targetDate ? (
                    <span
                      title={targetTitle}
                      aria-label={targetDayOffLabel ? targetTitle : undefined}
                      className={cn(
                        "inline-flex items-center gap-1 text-xs tabular-nums",
                        targetDayOff ? "font-medium text-warning" : "text-text-secondary",
                      )}
                    >
                      {targetDayOff ? (
                        <CalendarOff className="size-3.5 shrink-0" aria-hidden />
                      ) : (
                        <Calendar className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
                      )}
                      <span>{formatProjectDate(project.targetDate, todayYmd)}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-text-tertiary">Brak</span>
                  )}
                </div>

                {/* Postęp */}
                <ProjectProgressDisplay progress={project.progress} className="w-40 xl:w-auto" />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
