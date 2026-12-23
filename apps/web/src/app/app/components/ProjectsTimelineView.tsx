"use client";

import {
  ApiError,
  PROJECT_STATUSES,
  type InitiativeSummary,
  type ProjectStatus,
  type ProjectSummary,
  type ProjectTimelineMilestone,
} from "@kivotasks/client";
import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  Dialog,
  EmptyState,
  Select,
  Skeleton,
  TextField,
  Tooltip,
  cn,
  useToast,
} from "@monorise-team/ui";
import { Calendar, ExternalLink, Flag, FolderKanban, Plus, Target, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { groupProjectsByInitiative } from "../initiative-ui";
import { findCompanyDayOff, formatCompanyDayOffLabel, todayDateOnlyString } from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import {
  DEFAULT_PROJECT_LIST_FILTERS,
  PROJECT_STATUS_LABELS,
  canEditProjectSummary,
  formatProjectDate,
  formatProjectProgressLabel,
  formatProjectProgressPercent,
  hasActiveProjectFilters,
  parseProjectListFilters,
  serializeProjectListFilters,
  toApiProjectListQuery,
  validateProjectDates,
  type ProjectListFilters,
} from "../project-ui";
import {
  DEFAULT_TIMELINE_SCALE,
  TIMELINE_PIXELS_PER_DAY,
  TIMELINE_SCALES,
  TIMELINE_SCALE_LABELS,
  applyMilestoneDrag,
  applyProjectDrag,
  computeProjectBarLayout,
  computeTimelineTicks,
  computeTimelineWindow,
  computeTodayScrollLeft,
  dateToX,
  deltaXToDays,
  formatTimelineDateRange,
  getTimelineBarColorStyle,
  partitionTimelineProjects,
  xToDateYmd,
  type TimelineDragMode,
  type TimelineScale,
} from "../timeline-ui";
import { ColorDot, CompanyDayOffBadge, InitiativeStatusBadge, ProjectsHeader, ProjectStatusBadge } from "./IssueBadges";

const LEFT_COLUMN_WIDTH_PX = 256;
const DRAG_THRESHOLD_PX = 4;

type ActiveDrag =
  | {
      readonly kind: "project";
      readonly projectId: string;
      readonly mode: TimelineDragMode;
      readonly pointerId: number;
      readonly startClientX: number;
      readonly initialStartDate: string | null;
      readonly initialTargetDate: string | null;
      readonly deltaDays: number;
      readonly moved: boolean;
    }
  | {
      readonly kind: "milestone";
      readonly projectId: string;
      readonly milestoneId: string;
      readonly milestoneName: string;
      readonly pointerId: number;
      readonly startClientX: number;
      readonly initialTargetDate: string;
      readonly deltaDays: number;
      readonly moved: boolean;
    };

type DateEditorTarget =
  | { readonly kind: "project"; readonly project: ProjectSummary }
  | {
      readonly kind: "milestone";
      readonly project: ProjectSummary;
      readonly milestone: ProjectTimelineMilestone;
    };

export function ProjectsTimelineView() {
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
    canManageProjects,
    projectsRevision,
    initiativesRevision,
    openCreateProject,
  } = useKivoTasks();

  const effectiveTodayYmd = todayYmd || todayDateOnlyString();
  const filters = useMemo(() => parseProjectListFilters(searchParams), [searchParams]);
  const filtersQuery = useMemo(() => serializeProjectListFilters(filters), [filters]);
  const groupByInitiative = searchParams.get("group") === "initiatives";
  const apiQuery = useMemo(() => ({ ...toApiProjectListQuery(filters), includeMilestones: true }), [filters]);

  const [scale, setScale] = useState<TimelineScale>(DEFAULT_TIMELINE_SCALE);
  const [manualRefreshCount, setManualRefreshCount] = useState(0);
  const [deniedProjectIds, setDeniedProjectIds] = useState<ReadonlySet<string>>(() => new Set());
  const [editorTarget, setEditorTarget] = useState<DateEditorTarget | null>(null);

  const fetchKey = useMemo(
    () => `${JSON.stringify(apiQuery)}#${projectsRevision}#${manualRefreshCount}`,
    [apiQuery, projectsRevision, manualRefreshCount],
  );
  const initiativesFetchKey = useMemo(
    () =>
      groupByInitiative
        ? `${filters.includeArchived}#${initiativesRevision}#${projectsRevision}#${manualRefreshCount}`
        : "",
    [groupByInitiative, filters.includeArchived, initiativesRevision, projectsRevision, manualRefreshCount],
  );

  const [listState, setListState] = useState<{
    readonly key: string;
    readonly projects: readonly ProjectSummary[];
    readonly error: string | null;
  } | null>(null);
  const [initiativesState, setInitiativesState] = useState<{
    readonly key: string;
    readonly initiatives: readonly InitiativeSummary[];
    readonly error: string | null;
  } | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const initialScrolledRef = useRef(false);
  const pendingAnchorDateRef = useRef<string | null>(null);
  const activeDragRef = useRef<ActiveDrag | null>(null);
  const capturedElementRef = useRef<HTMLElement | null>(null);
  const suppressClickRef = useRef(false);
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);

  const replaceTimelineUrl = useCallback(
    (nextFilters: ProjectListFilters, nextGroupByInitiative: boolean) => {
      const params = new URLSearchParams(serializeProjectListFilters(nextFilters));
      if (nextGroupByInitiative) {
        params.set("group", "initiatives");
      }
      const serialized = params.toString();
      const basePath = pathname === "/app" ? "/" : pathname.startsWith("/app/") ? pathname.slice(4) : pathname;
      router.replace(serialized ? `${basePath}?${serialized}` : basePath, { scroll: false });
    },
    [pathname, router],
  );

  const updateFilters = useCallback(
    (patch: Partial<ProjectListFilters>) => {
      replaceTimelineUrl({ ...filters, ...patch }, groupByInitiative);
    },
    [filters, groupByInitiative, replaceTimelineUrl],
  );

  const setGroupByInitiative = useCallback(
    (enabled: boolean) => {
      replaceTimelineUrl(filters, enabled);
    },
    [filters, replaceTimelineUrl],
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
          error: formatApiError(error, "Nie udało się pobrać projektów do osi czasu."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, client, apiQuery, fetchKey]);

  useEffect(() => {
    if (!canRead || !initiativesFetchKey) return;
    let cancelled = false;
    client.initiatives
      .list(filters.includeArchived ? { includeArchived: true } : undefined)
      .then((result) => {
        if (cancelled) return;
        setInitiativesState({
          key: initiativesFetchKey,
          initiatives: result.initiatives,
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setInitiativesState({
          key: initiativesFetchKey,
          initiatives: [],
          error: formatApiError(err, "Nie udało się pobrać inicjatyw do grupowania na osi czasu."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, client, initiativesFetchKey, filters.includeArchived]);

  const settled = listState?.key === fetchKey ? listState : null;
  const settledInitiatives =
    initiativesFetchKey && initiativesState?.key === initiativesFetchKey ? initiativesState : null;
  const loading = canRead && (!settled || (Boolean(initiativesFetchKey) && !settledInitiatives));
  const projects = useMemo(() => settled?.projects ?? [], [settled]);
  const initiatives = useMemo(() => settledInitiatives?.initiatives ?? [], [settledInitiatives]);
  const error = settled?.error ?? null;
  const initiativesError = settledInitiatives?.error ?? null;
  const filtersActive = hasActiveProjectFilters(filters);

  const { dated: datedProjects, undated: undatedProjects } = useMemo(
    () => partitionTimelineProjects(projects),
    [projects],
  );

  const initiativeGroups = useMemo(
    () =>
      groupByInitiative
        ? groupProjectsByInitiative(datedProjects, initiatives, { includeArchived: filters.includeArchived })
        : [],
    [groupByInitiative, datedProjects, initiatives, filters.includeArchived],
  );

  const initiativeTargetDates = useMemo(
    () => initiativeGroups.map((group) => group.initiative?.targetDate ?? null),
    [initiativeGroups],
  );

  const allDatesForDaysOff = useMemo(() => {
    const dates: (string | null | undefined)[] = [...initiativeTargetDates];
    for (const project of projects) {
      dates.push(project.startDate, project.targetDate);
      if (project.milestones) {
        for (const milestone of project.milestones) {
          dates.push(milestone.targetDate);
        }
      }
    }
    return dates;
  }, [projects, initiativeTargetDates]);
  const companyDaysOffByDate = useCompanyDaysOffForDates(allDatesForDaysOff);

  const timelineWindow = useMemo(
    () => computeTimelineWindow(datedProjects, effectiveTodayYmd, scale, initiativeTargetDates),
    [datedProjects, effectiveTodayYmd, scale, initiativeTargetDates],
  );
  const ticks = useMemo(() => computeTimelineTicks(timelineWindow, scale), [timelineWindow, scale]);
  const pxPerDay = TIMELINE_PIXELS_PER_DAY[scale];
  const todayLineLeft = useMemo(
    () => dateToX(effectiveTodayYmd, timelineWindow.startDay, scale) + Math.floor(pxPerDay / 2),
    [effectiveTodayYmd, timelineWindow.startDay, scale, pxPerDay],
  );

  const scrollToDate = useCallback(
    (ymd: string, behavior: ScrollBehavior = "smooth") => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const viewportWidth = Math.max(200, container.clientWidth - LEFT_COLUMN_WIDTH_PX);
      const targetLeft = computeTodayScrollLeft(ymd, timelineWindow.startDay, scale, viewportWidth);
      container.scrollTo({ left: targetLeft, behavior });
    },
    [timelineWindow.startDay, scale],
  );

  const handleScaleChange = useCallback(
    (nextScale: TimelineScale) => {
      if (nextScale === scale) return;
      const container = scrollContainerRef.current;
      if (container) {
        const viewportWidth = Math.max(200, container.clientWidth - LEFT_COLUMN_WIDTH_PX);
        const anchorX = container.scrollLeft + viewportWidth / 3;
        pendingAnchorDateRef.current = xToDateYmd(anchorX, timelineWindow.startDay, scale);
      }
      setScale(nextScale);
    },
    [scale, timelineWindow.startDay],
  );

  // Pierwsze przewinięcie po załadowaniu projektów ustawia „dziś” blisko lewej jednej trzeciej
  useEffect(() => {
    if (loading || datedProjects.length === 0) return;
    if (pendingAnchorDateRef.current) {
      const anchor = pendingAnchorDateRef.current;
      pendingAnchorDateRef.current = null;
      const frame = window.requestAnimationFrame(() => scrollToDate(anchor, "instant"));
      return () => window.cancelAnimationFrame(frame);
    }
    if (!initialScrolledRef.current) {
      initialScrolledRef.current = true;
      const frame = window.requestAnimationFrame(() => scrollToDate(effectiveTodayYmd, "instant"));
      return () => window.cancelAnimationFrame(frame);
    }
    return undefined;
  }, [loading, datedProjects.length, effectiveTodayYmd, scrollToDate]);

  const canEditProject = useCallback(
    (project: ProjectSummary) =>
      canEditProjectSummary(project, me.account.id, me.capabilities, {
        manageDenied: deniedProjectIds.has(project.id),
      }),
    [me.account.id, me.capabilities, deniedProjectIds],
  );

  const markProjectManageDenied = useCallback((projectId: string) => {
    setDeniedProjectIds((prev) => {
      if (prev.has(projectId)) return prev;
      const next = new Set(prev);
      next.add(projectId);
      return next;
    });
  }, []);

  const patchProjectInState = useCallback((projectId: string, updater: (project: ProjectSummary) => ProjectSummary) => {
    setListState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        projects: prev.projects.map((project) => (project.id === projectId ? updater(project) : project)),
      };
    });
  }, []);

  const saveProjectDates = useCallback(
    async (
      project: ProjectSummary,
      nextDates: { readonly startDate: string | null; readonly targetDate: string | null },
    ): Promise<boolean> => {
      const prevStartDate = project.startDate;
      const prevTargetDate = project.targetDate;
      if (nextDates.startDate === prevStartDate && nextDates.targetDate === prevTargetDate) {
        return true;
      }

      patchProjectInState(project.id, (current) => ({
        ...current,
        startDate: nextDates.startDate,
        targetDate: nextDates.targetDate,
      }));

      try {
        const updated = await client.projects.update(project.id, {
          startDate: nextDates.startDate,
          targetDate: nextDates.targetDate,
        });
        patchProjectInState(project.id, (current) => ({
          ...current,
          startDate: updated.startDate,
          targetDate: updated.targetDate,
          updatedAt: updated.updatedAt,
        }));
        return true;
      } catch (err) {
        patchProjectInState(project.id, (current) => ({
          ...current,
          startDate: prevStartDate,
          targetDate: prevTargetDate,
        }));
        if (err instanceof ApiError && err.status === 403 && err.code === "PERMISSION_DENIED") {
          markProjectManageDenied(project.id);
        }
        toast({
          title: `Nie udało się zapisać dat projektu „${project.name}”`,
          description: formatApiError(err, "Zmiana terminu została cofnięta."),
          tone: "danger",
        });
        return false;
      }
    },
    [client, patchProjectInState, markProjectManageDenied, toast],
  );

  const saveMilestoneDate = useCallback(
    async (
      project: ProjectSummary,
      milestone: ProjectTimelineMilestone,
      nextTargetDate: string | null,
    ): Promise<boolean> => {
      const prevTargetDate = milestone.targetDate;
      if (nextTargetDate === prevTargetDate) return true;

      patchProjectInState(project.id, (current) => ({
        ...current,
        milestones: (current.milestones ?? []).map((item) =>
          item.id === milestone.id ? { ...item, targetDate: nextTargetDate } : item,
        ),
      }));

      try {
        const updated = await client.projects.updateMilestone(project.id, milestone.id, {
          targetDate: nextTargetDate,
        });
        patchProjectInState(project.id, (current) => ({
          ...current,
          milestones: (current.milestones ?? []).map((item) =>
            item.id === milestone.id ? { ...item, targetDate: updated.targetDate, name: updated.name } : item,
          ),
        }));
        return true;
      } catch (err) {
        patchProjectInState(project.id, (current) => ({
          ...current,
          milestones: (current.milestones ?? []).map((item) =>
            item.id === milestone.id ? { ...item, targetDate: prevTargetDate } : item,
          ),
        }));
        if (err instanceof ApiError && err.status === 403 && err.code === "PERMISSION_DENIED") {
          markProjectManageDenied(project.id);
        }
        toast({
          title: `Nie udało się zapisać terminu kamienia „${milestone.name}”`,
          description: formatApiError(err, "Zmiana terminu została cofnięta."),
          tone: "danger",
        });
        return false;
      }
    },
    [client, patchProjectInState, markProjectManageDenied, toast],
  );

  const cancelActiveDrag = useCallback(() => {
    const current = activeDragRef.current;
    const capturedEl = capturedElementRef.current;
    if (current && capturedEl) {
      try {
        if (capturedEl.hasPointerCapture(current.pointerId)) {
          capturedEl.releasePointerCapture(current.pointerId);
        }
      } catch {
        // Ignorujemy brak aktywnego przechwycenia wskaźnika
      }
    }
    capturedElementRef.current = null;
    activeDragRef.current = null;
    setActiveDrag(null);
  }, []);

  // Klawisz Escape przerywa przeciąganie bez zapisywania
  useEffect(() => {
    if (!activeDrag) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelActiveDrag();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeDrag, cancelActiveDrag]);

  const startProjectDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, project: ProjectSummary, mode: TimelineDragMode) => {
      if (event.button !== 0 || !canEditProject(project)) return;
      event.stopPropagation();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // W środowiskach bez wsparcia setPointerCapture kontynuujemy bez błędu
      }
      const nextDrag: ActiveDrag = {
        kind: "project",
        projectId: project.id,
        mode,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        initialStartDate: project.startDate,
        initialTargetDate: project.targetDate,
        deltaDays: 0,
        moved: false,
      };
      capturedElementRef.current = event.currentTarget;
      activeDragRef.current = nextDrag;
      setActiveDrag(nextDrag);
    },
    [canEditProject],
  );

  const startMilestoneDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, project: ProjectSummary, milestone: ProjectTimelineMilestone) => {
      if (event.button !== 0 || !milestone.targetDate || !canEditProject(project)) return;
      event.stopPropagation();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Jak wyżej
      }
      const nextDrag: ActiveDrag = {
        kind: "milestone",
        projectId: project.id,
        milestoneId: milestone.id,
        milestoneName: milestone.name,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        initialTargetDate: milestone.targetDate,
        deltaDays: 0,
        moved: false,
      };
      capturedElementRef.current = event.currentTarget;
      activeDragRef.current = nextDrag;
      setActiveDrag(nextDrag);
    },
    [canEditProject],
  );

  const handleDragPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const current = activeDragRef.current;
      if (!current || current.pointerId !== event.pointerId) return;
      const dx = event.clientX - current.startClientX;
      const moved = current.moved || Math.abs(dx) >= DRAG_THRESHOLD_PX;
      if (!moved) return;
      const deltaDays = deltaXToDays(dx, scale);
      if (moved === current.moved && deltaDays === current.deltaDays) return;
      const updated: ActiveDrag = { ...current, moved, deltaDays };
      activeDragRef.current = updated;
      setActiveDrag(updated);
    },
    [scale],
  );

  const handleDragPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>, project: ProjectSummary, milestone?: ProjectTimelineMilestone) => {
      const current = activeDragRef.current;
      if (!current || current.pointerId !== event.pointerId) return;
      event.stopPropagation();
      cancelActiveDrag();

      if (!current.moved) {
        return;
      }

      // Przeciągnięcie nie powinno jednocześnie otworzyć okna dat z następującego zdarzenia click
      suppressClickRef.current = true;
      window.requestAnimationFrame(() => {
        suppressClickRef.current = false;
      });

      if (current.deltaDays === 0) return;

      if (current.kind === "project") {
        const nextDates = applyProjectDrag(
          { startDate: current.initialStartDate, targetDate: current.initialTargetDate },
          current.mode,
          current.deltaDays,
        );
        void saveProjectDates(project, nextDates);
      } else if (milestone) {
        const nextDate = applyMilestoneDrag(current.initialTargetDate, current.deltaDays);
        void saveMilestoneDate(project, milestone, nextDate);
      }
    },
    [cancelActiveDrag, saveProjectDates, saveMilestoneDate],
  );

  const handleOpenProjectEditor = useCallback((project: ProjectSummary) => {
    if (suppressClickRef.current) return;
    setEditorTarget({ kind: "project", project });
  }, []);

  const handleOpenMilestoneEditor = useCallback((project: ProjectSummary, milestone: ProjectTimelineMilestone) => {
    if (suppressClickRef.current) return;
    setEditorTarget({ kind: "milestone", project, milestone });
  }, []);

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
        activeTab="timeline"
        filtersQuery={filtersQuery}
        loading={loading}
        canManageProjects={canManageProjects}
        onRefresh={() => setManualRefreshCount((prev) => prev + 1)}
        onNewProject={openCreateProject}
      />

      {/* Pasek filtrów i sterowania osią czasu */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border-primary bg-bg-secondary/50 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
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

          <div className="flex items-center px-1">
            <Checkbox
              label="Według inicjatyw"
              checked={groupByInitiative}
              onCheckedChange={(checked) => setGroupByInitiative(checked === true)}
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

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<Calendar aria-hidden />}
            disabled={loading || datedProjects.length === 0}
            onClick={() => scrollToDate(effectiveTodayYmd, "smooth")}
          >
            Dziś
          </Button>

          <div
            role="group"
            aria-label="Skala osi czasu"
            className="inline-flex items-center rounded-control border border-border-primary bg-bg-tertiary/70 p-0.5"
          >
            {TIMELINE_SCALES.map((option) => {
              const active = scale === option;
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleScaleChange(option)}
                  className={cn(
                    "mr-press mr-no-text-shadow h-7 rounded-control px-2.5 text-xs font-medium transition-colors",
                    active
                      ? "bg-bg-selected text-accent-strong shadow-xs"
                      : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
                  )}
                >
                  {TIMELINE_SCALE_LABELS[option]}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {error ? (
        <Banner
          tone="danger"
          message={error}
          action={{
            label: "Spróbuj ponownie",
            onClick: () => setManualRefreshCount((prev) => prev + 1),
          }}
          onDismiss={() => setListState((prev) => (prev ? { ...prev, error: null } : prev))}
        />
      ) : null}

      {initiativesError ? (
        <Banner
          tone="warning"
          message={initiativesError}
          onDismiss={() => setInitiativesState((prev) => (prev ? { ...prev, error: null } : prev))}
        />
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie osi czasu projektów">
          <Skeleton className="h-12 w-full" />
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
                  ? "Gdy ktoś udostępni Ci projekt jako gościowi, pojawi się on na osi czasu."
                  : canManageProjects
                    ? "Utwórz pierwszy projekt i dodaj daty, aby zaplanować harmonogram prac na osi czasu."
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
        <div className="flex flex-col gap-5">
          {datedProjects.length > 0 ? (
            <div
              ref={scrollContainerRef}
              className="relative max-h-[calc(100vh-18rem)] overflow-auto rounded-card border border-border-primary bg-bg-secondary/45"
              role="region"
              aria-label="Oś czasu projektów"
            >
              <div style={{ width: `${LEFT_COLUMN_WIDTH_PX + timelineWindow.totalWidth}px` }}>
                {/* Przyklejony nagłówek ze skalą czasu */}
                <div className="sticky top-0 z-30 flex border-b border-border-primary bg-bg-primary">
                  <div
                    className="sticky left-0 z-40 flex shrink-0 items-end border-r border-border-primary bg-bg-primary px-4 pb-2 text-xs font-medium text-text-tertiary"
                    style={{ width: `${LEFT_COLUMN_WIDTH_PX}px` }}
                  >
                    Projekt
                  </div>

                  <div className="relative shrink-0" style={{ width: `${timelineWindow.totalWidth}px` }}>
                    {/* Górny rząd etykiet */}
                    <div className="relative h-7 border-b border-border-secondary">
                      {ticks.primary.map((tick) => (
                        <div
                          key={tick.key}
                          style={{ left: `${tick.left}px`, width: `${tick.width}px` }}
                          className={cn(
                            "absolute inset-y-0 flex items-center overflow-hidden border-l px-2 text-xs font-semibold text-text-secondary",
                            tick.isYearBoundary ? "border-border-primary" : "border-border-secondary",
                          )}
                        >
                          <span className="truncate">{tick.label}</span>
                        </div>
                      ))}
                    </div>

                    {/* Dolny rząd etykiet */}
                    <div className="relative h-7">
                      {ticks.secondary.map((tick) => (
                        <div
                          key={tick.key}
                          style={{ left: `${tick.left}px`, width: `${tick.width}px` }}
                          className={cn(
                            "absolute inset-y-0 flex items-center overflow-hidden border-l px-2 text-[11px] text-text-tertiary tabular-nums",
                            tick.isYearBoundary ? "border-border-primary font-medium" : "border-border-secondary/80",
                          )}
                        >
                          <span className="truncate">{tick.label}</span>
                        </div>
                      ))}
                    </div>

                    {/* Znacznik „Dziś” w nagłówku */}
                    <div
                      style={{ left: `${todayLineLeft}px` }}
                      className="pointer-events-none absolute top-0 bottom-0 z-10"
                    >
                      <span className="absolute top-1.5 -translate-x-1/2 rounded-control bg-accent px-1.5 py-0.5 text-[10px] leading-none font-semibold text-accent-fg shadow-xs">
                        Dziś
                      </span>
                    </div>
                  </div>
                </div>

                {/* Wiersze projektów z datami (płaskie lub zgrupowane według inicjatyw) */}
                <div className="divide-y divide-border-secondary">
                  {(() => {
                    const renderProjectRow = (project: ProjectSummary, rowKey: string, indented = false) => {
                      const editable = canEditProject(project);
                      const projectDrag =
                        activeDrag?.kind === "project" && activeDrag.projectId === project.id && activeDrag.moved
                          ? activeDrag
                          : null;
                      const displayDates = projectDrag
                        ? applyProjectDrag(
                            { startDate: projectDrag.initialStartDate, targetDate: projectDrag.initialTargetDate },
                            projectDrag.mode,
                            projectDrag.deltaDays,
                          )
                        : { startDate: project.startDate, targetDate: project.targetDate };

                      const bar = computeProjectBarLayout(
                        displayDates,
                        effectiveTodayYmd,
                        timelineWindow.startDay,
                        scale,
                      );
                      const colorStyle = getTimelineBarColorStyle(project.color);
                      const dateRangeLabel = formatTimelineDateRange(
                        displayDates.startDate,
                        displayDates.targetDate,
                        effectiveTodayYmd,
                      );
                      const datedMilestones = (project.milestones ?? []).filter(
                        (milestone): milestone is ProjectTimelineMilestone & { targetDate: string } =>
                          milestone.targetDate !== null,
                      );

                      const handleBarKeyDown = (event: KeyboardEvent<HTMLElement>) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setEditorTarget({ kind: "project", project });
                        }
                      };

                      return (
                        <div
                          key={rowKey}
                          className={cn(
                            "group/row flex h-14 transition-colors hover:bg-row-hover/60",
                            project.archivedAt !== null && "opacity-75",
                          )}
                        >
                          {/* Stała lewa kolumna z nazwą projektu i osobą prowadzącą */}
                          <div
                            className={cn(
                              "sticky left-0 z-20 flex shrink-0 flex-col justify-center gap-0.5 border-r border-border-primary bg-bg-primary pr-4",
                              indented ? "pl-7" : "pl-4",
                            )}
                            style={{ width: `${LEFT_COLUMN_WIDTH_PX}px` }}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <ColorDot color={project.color} className="size-2.5" />
                              <Link
                                href={APP_PATHS.projectDetail(project.id)}
                                className="min-w-0 truncate text-sm font-medium text-text-primary hover:text-link hover:underline"
                                title={project.name}
                              >
                                {project.name}
                              </Link>
                              {project.viewerAccess === "GUEST" ? (
                                <Badge tone="accent" className="shrink-0 text-[10px]">
                                  Gość
                                </Badge>
                              ) : null}
                              {project.archivedAt !== null ? (
                                <Badge tone="neutral" className="shrink-0 text-[10px]">
                                  Archiwum
                                </Badge>
                              ) : null}
                            </div>
                            <div className="flex min-w-0 items-center gap-1.5 pl-4 text-xs text-text-tertiary">
                              {project.lead ? (
                                <>
                                  <Avatar
                                    name={project.lead.name}
                                    seed={project.lead.accountId}
                                    size="sm"
                                    className="size-4 text-[9px]"
                                  />
                                  <span className="truncate">{project.lead.name}</span>
                                </>
                              ) : (
                                <span>Bez prowadzącego</span>
                              )}
                            </div>
                          </div>

                          {/* Obszar osi czasu po prawej */}
                          <div className="relative shrink-0" style={{ width: `${timelineWindow.totalWidth}px` }}>
                            {/* Pionowe linie siatki */}
                            {ticks.secondary.map((tick) => (
                              <div
                                key={tick.key}
                                style={{ left: `${tick.left}px` }}
                                className={cn(
                                  "pointer-events-none absolute inset-y-0 border-l",
                                  tick.isYearBoundary ? "border-border-primary/80" : "border-border-secondary/50",
                                )}
                              />
                            ))}

                            {/* Pionowa linia „Dziś” */}
                            <div
                              style={{ left: `${todayLineLeft}px` }}
                              className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-accent/80"
                            />

                            {/* Pasek lub znacznik projektu */}
                            {bar ? (
                              bar.kind === "target-only" ? (
                                <div
                                  style={{ left: `${bar.left + Math.floor(pxPerDay / 2)}px` }}
                                  className="absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
                                >
                                  {projectDrag ? (
                                    <div className="pointer-events-none absolute -top-7 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-control border border-border-primary bg-bg-primary px-2 py-0.5 text-[11px] font-medium text-text-primary shadow-sm tabular-nums">
                                      {dateRangeLabel}
                                    </div>
                                  ) : null}
                                  <Tooltip
                                    content={`${project.name} · ${dateRangeLabel} · ${formatProjectProgressLabel(project.progress)}`}
                                  >
                                    <button
                                      type="button"
                                      aria-label={
                                        editable
                                          ? `${project.name}, ${dateRangeLabel}. Otwórz edycję dat projektu`
                                          : `${project.name}, ${dateRangeLabel}. Podgląd dat projektu`
                                      }
                                      onPointerDown={(event) => startProjectDrag(event, project, "move")}
                                      onPointerMove={handleDragPointerMove}
                                      onPointerUp={(event) => handleDragPointerUp(event, project)}
                                      onPointerCancel={cancelActiveDrag}
                                      onClick={() => handleOpenProjectEditor(project)}
                                      onKeyDown={handleBarKeyDown}
                                      className={cn(
                                        "flex h-6 w-3.5 items-center justify-center rounded-full border-2 shadow-xs transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                                        colorStyle.marker,
                                        editable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
                                        projectDrag && "scale-110 ring-2 ring-accent/50",
                                      )}
                                    />
                                  </Tooltip>
                                </div>
                              ) : (
                                <div
                                  style={{
                                    left: `${bar.left}px`,
                                    width: `${Math.max(bar.width, 16)}px`,
                                  }}
                                  className="absolute top-1/2 z-10 -translate-y-1/2"
                                >
                                  {projectDrag ? (
                                    <div className="pointer-events-none absolute -top-7 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-control border border-border-primary bg-bg-primary px-2 py-0.5 text-[11px] font-medium text-text-primary shadow-sm tabular-nums">
                                      {dateRangeLabel}
                                    </div>
                                  ) : null}

                                  <div
                                    role="button"
                                    tabIndex={0}
                                    aria-label={
                                      editable
                                        ? `${project.name}, ${dateRangeLabel}. ${formatProjectProgressLabel(project.progress)}. Otwórz edycję dat projektu`
                                        : `${project.name}, ${dateRangeLabel}. ${formatProjectProgressLabel(project.progress)}. Podgląd dat projektu`
                                    }
                                    title={`${project.name} · ${dateRangeLabel} · ${formatProjectProgressPercent(project.progress)}`}
                                    onPointerDown={(event) => startProjectDrag(event, project, "move")}
                                    onPointerMove={handleDragPointerMove}
                                    onPointerUp={(event) => handleDragPointerUp(event, project)}
                                    onPointerCancel={cancelActiveDrag}
                                    onClick={() => handleOpenProjectEditor(project)}
                                    onKeyDown={handleBarKeyDown}
                                    style={
                                      bar.kind === "start-only"
                                        ? {
                                            maskImage: "linear-gradient(to right, black 70%, transparent 100%)",
                                            WebkitMaskImage: "linear-gradient(to right, black 70%, transparent 100%)",
                                          }
                                        : undefined
                                    }
                                    className={cn(
                                      "group/bar relative flex h-7 select-none items-center overflow-hidden border transition-shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                                      bar.kind === "start-only" ? "rounded-l-control border-r-0" : "rounded-control",
                                      colorStyle.track,
                                      editable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
                                      projectDrag && "ring-2 ring-accent/60 shadow-sm",
                                    )}
                                  >
                                    {/* Ciemniejsze wypełnienie postępu projektu */}
                                    {project.progress.percent > 0 ? (
                                      <div
                                        aria-hidden
                                        style={{ width: `${project.progress.percent}%` }}
                                        className={cn(
                                          "pointer-events-none absolute inset-y-0 left-0",
                                          colorStyle.progress,
                                        )}
                                      />
                                    ) : null}

                                    {/* Nazwa i procent postępu widoczne na szerszych paskach */}
                                    {bar.width >= 88 ? (
                                      <div className="pointer-events-none relative z-10 flex w-full items-center justify-between gap-2 px-2.5 text-xs">
                                        <span className="truncate font-medium">{project.name}</span>
                                        {bar.width >= 140 ? (
                                          <span className="shrink-0 text-[11px] opacity-80 tabular-nums">
                                            {formatProjectProgressPercent(project.progress)}
                                          </span>
                                        ) : null}
                                      </div>
                                    ) : null}

                                    {/* Uchwyt lewej krawędzi (data rozpoczęcia) */}
                                    {editable && displayDates.startDate ? (
                                      <div
                                        aria-label={`Zmień datę rozpoczęcia projektu ${project.name}`}
                                        onPointerDown={(event) => startProjectDrag(event, project, "resize-start")}
                                        onPointerMove={handleDragPointerMove}
                                        onPointerUp={(event) => handleDragPointerUp(event, project)}
                                        onPointerCancel={cancelActiveDrag}
                                        onClick={(event) => event.stopPropagation()}
                                        className="absolute inset-y-0 left-0 z-20 flex w-2.5 cursor-ew-resize items-center justify-center opacity-0 transition-opacity group-hover/bar:opacity-100"
                                      >
                                        <span className="h-3.5 w-0.5 rounded-full bg-text-primary/60" aria-hidden />
                                      </div>
                                    ) : null}

                                    {/* Uchwyt prawej krawędzi (data docelowa) */}
                                    {editable && displayDates.targetDate ? (
                                      <div
                                        aria-label={`Zmień datę docelową projektu ${project.name}`}
                                        onPointerDown={(event) => startProjectDrag(event, project, "resize-end")}
                                        onPointerMove={handleDragPointerMove}
                                        onPointerUp={(event) => handleDragPointerUp(event, project)}
                                        onPointerCancel={cancelActiveDrag}
                                        onClick={(event) => event.stopPropagation()}
                                        className="absolute inset-y-0 right-0 z-20 flex w-2.5 cursor-ew-resize items-center justify-center opacity-0 transition-opacity group-hover/bar:opacity-100"
                                      >
                                        <span className="h-3.5 w-0.5 rounded-full bg-text-primary/60" aria-hidden />
                                      </div>
                                    ) : null}
                                  </div>
                                </div>
                              )
                            ) : null}

                            {/* Romby kamieni milowych z datą docelową */}
                            {datedMilestones.map((milestone) => {
                              const milestoneDrag =
                                activeDrag?.kind === "milestone" &&
                                activeDrag.projectId === project.id &&
                                activeDrag.milestoneId === milestone.id &&
                                activeDrag.moved
                                  ? activeDrag
                                  : null;
                              const displayTargetDate = milestoneDrag
                                ? applyMilestoneDrag(milestoneDrag.initialTargetDate, milestoneDrag.deltaDays)
                                : milestone.targetDate;
                              const milestoneLeft =
                                dateToX(displayTargetDate, timelineWindow.startDay, scale) + Math.floor(pxPerDay / 2);
                              const formattedDate = formatProjectDate(displayTargetDate, effectiveTodayYmd);
                              const dayOff = findCompanyDayOff(displayTargetDate, companyDaysOffByDate);
                              const tooltipText = dayOff
                                ? `${milestone.name} · ${formattedDate} (${formatCompanyDayOffLabel(dayOff)})`
                                : `${milestone.name} · ${formattedDate}`;

                              return (
                                <div
                                  key={milestone.id}
                                  style={{ left: `${milestoneLeft}px` }}
                                  className="absolute top-1/2 z-20 -translate-x-1/2 -translate-y-1/2"
                                >
                                  {milestoneDrag ? (
                                    <div className="pointer-events-none absolute -top-7 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-control border border-border-primary bg-bg-primary px-2 py-0.5 text-[11px] font-medium text-text-primary shadow-sm tabular-nums">
                                      {milestone.name} · {formattedDate}
                                    </div>
                                  ) : null}
                                  <Tooltip content={tooltipText}>
                                    <button
                                      type="button"
                                      aria-label={`Kamień milowy ${milestone.name}, termin ${formattedDate}`}
                                      onPointerDown={(event) => startMilestoneDrag(event, project, milestone)}
                                      onPointerMove={handleDragPointerMove}
                                      onPointerUp={(event) => handleDragPointerUp(event, project, milestone)}
                                      onPointerCancel={cancelActiveDrag}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        handleOpenMilestoneEditor(project, milestone);
                                      }}
                                      className={cn(
                                        "flex size-5 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                                        editable ? "cursor-grab active:cursor-grabbing" : "cursor-default",
                                      )}
                                    >
                                      <span
                                        aria-hidden
                                        className={cn(
                                          "block size-2.5 rotate-45 border-2 shadow-xs transition-transform",
                                          colorStyle.diamond,
                                          milestoneDrag && "scale-125 ring-2 ring-accent/50",
                                        )}
                                      />
                                    </button>
                                  </Tooltip>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    };

                    if (!groupByInitiative) {
                      return datedProjects.map((project) => renderProjectRow(project, project.id));
                    }

                    return initiativeGroups.flatMap((group) => {
                      const initiative = group.initiative;
                      const initiativeTargetX = initiative?.targetDate
                        ? dateToX(initiative.targetDate, timelineWindow.startDay, scale) + Math.floor(pxPerDay / 2)
                        : null;
                      const initiativeFormattedDate = initiative?.targetDate
                        ? formatProjectDate(initiative.targetDate, effectiveTodayYmd)
                        : null;
                      const initiativeDayOff = findCompanyDayOff(initiative?.targetDate ?? null, companyDaysOffByDate);
                      const initiativeTooltip =
                        initiative && initiativeFormattedDate
                          ? initiativeDayOff
                            ? `${initiative.name} · Termin: ${initiativeFormattedDate} (${formatCompanyDayOffLabel(initiativeDayOff)})`
                            : `${initiative.name} · Termin: ${initiativeFormattedDate}`
                          : null;

                      const headerRow = (
                        <div key={`group:${group.key}`} className="flex h-10 bg-bg-tertiary/35">
                          <div
                            className="sticky left-0 z-20 flex shrink-0 items-center justify-between gap-2 border-r border-border-primary bg-bg-tertiary px-4"
                            style={{ width: `${LEFT_COLUMN_WIDTH_PX}px` }}
                          >
                            {initiative ? (
                              <div className="flex min-w-0 items-center gap-1.5">
                                <Target className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
                                <Link
                                  href={APP_PATHS.initiativeDetail(initiative.id)}
                                  className="min-w-0 truncate text-xs font-semibold text-text-primary hover:text-link hover:underline"
                                  title={initiative.name}
                                >
                                  {initiative.name}
                                </Link>
                              </div>
                            ) : (
                              <span className="truncate text-xs font-semibold tracking-wide text-text-secondary uppercase">
                                {group.label}
                              </span>
                            )}

                            <div className="flex shrink-0 items-center gap-1">
                              {initiative ? (
                                <>
                                  <InitiativeStatusBadge status={initiative.status} className="text-[10px]" />
                                  {initiative.archivedAt !== null ? (
                                    <Badge tone="neutral" className="text-[10px]">
                                      Archiwum
                                    </Badge>
                                  ) : null}
                                </>
                              ) : (
                                <Badge tone="neutral" className="text-[10px]">
                                  {group.projects.length}
                                </Badge>
                              )}
                            </div>
                          </div>

                          <div className="relative shrink-0" style={{ width: `${timelineWindow.totalWidth}px` }}>
                            {ticks.secondary.map((tick) => (
                              <div
                                key={tick.key}
                                style={{ left: `${tick.left}px` }}
                                className={cn(
                                  "pointer-events-none absolute inset-y-0 border-l",
                                  tick.isYearBoundary ? "border-border-primary/80" : "border-border-secondary/50",
                                )}
                              />
                            ))}

                            <div
                              style={{ left: `${todayLineLeft}px` }}
                              className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-accent/80"
                            />

                            {initiativeTargetX !== null && initiativeTooltip && initiativeFormattedDate ? (
                              <div
                                style={{ left: `${initiativeTargetX}px` }}
                                className="absolute inset-y-0 z-20 flex items-center"
                              >
                                <Tooltip content={initiativeTooltip}>
                                  <span
                                    tabIndex={0}
                                    aria-label={initiativeTooltip}
                                    className="inline-flex -translate-x-1/2 items-center gap-1 rounded-control border border-accent/50 bg-bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-accent-strong shadow-xs tabular-nums"
                                  >
                                    <Flag className="size-2.5 shrink-0" aria-hidden />
                                    <span>{initiativeFormattedDate}</span>
                                  </span>
                                </Tooltip>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );

                      return [
                        headerRow,
                        ...group.projects.map((project) =>
                          renderProjectRow(project, `${group.key}:${project.id}`, true),
                        ),
                      ];
                    });
                  })()}
                </div>
              </div>
            </div>
          ) : null}

          {/* Sekcja projektów bez ustawionych dat */}
          {undatedProjects.length > 0 ? (
            <section
              aria-label="Projekty bez dat"
              className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 bg-bg-tertiary/45 px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold tracking-wide text-text-secondary uppercase">Bez dat</h2>
                  <Badge tone="neutral">{undatedProjects.length}</Badge>
                </div>
                <p className="text-xs text-text-tertiary">
                  Przeciąganie na osi czasu jest dostępne po ustawieniu daty rozpoczęcia lub docelowej w projekcie.
                </p>
              </div>

              {undatedProjects.map((project) => {
                const editable = canEditProject(project);
                return (
                  <div
                    key={project.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-row-hover",
                      project.archivedAt !== null && "opacity-75",
                    )}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                      <ColorDot color={project.color} className="size-2.5" />
                      <Link
                        href={APP_PATHS.projectDetail(project.id)}
                        className="min-w-0 truncate text-sm font-medium text-text-primary hover:text-link hover:underline"
                      >
                        {project.name}
                      </Link>
                      <ProjectStatusBadge status={project.status} />
                      {project.viewerAccess === "GUEST" ? <Badge tone="accent">Gość</Badge> : null}
                      {project.archivedAt !== null ? <Badge tone="neutral">Zarchiwizowany</Badge> : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-1.5 text-xs text-text-secondary">
                        {project.lead ? (
                          <>
                            <Avatar name={project.lead.name} seed={project.lead.accountId} size="sm" />
                            <span>{project.lead.name}</span>
                          </>
                        ) : (
                          <span className="text-text-tertiary">Bez prowadzącego</span>
                        )}
                      </div>

                      {editable ? (
                        <Button
                          variant="secondary"
                          size="xs"
                          icon={<Calendar aria-hidden />}
                          onClick={() => setEditorTarget({ kind: "project", project })}
                        >
                          Ustaw daty
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </section>
          ) : null}
        </div>
      )}

      {/* Okno edycji dat (klawiaturowa alternatywa dla przeciągania) */}
      <TimelineDateEditorDialog
        target={editorTarget}
        canEdit={editorTarget ? canEditProject(editorTarget.project) : false}
        onClose={() => setEditorTarget(null)}
        onSaveProject={saveProjectDates}
        onSaveMilestone={saveMilestoneDate}
      />
    </div>
  );
}

function TimelineDateEditorDialog({
  target,
  canEdit,
  onClose,
  onSaveProject,
  onSaveMilestone,
}: {
  readonly target: DateEditorTarget | null;
  readonly canEdit: boolean;
  readonly onClose: () => void;
  readonly onSaveProject: (
    project: ProjectSummary,
    nextDates: { readonly startDate: string | null; readonly targetDate: string | null },
  ) => Promise<boolean>;
  readonly onSaveMilestone: (
    project: ProjectSummary,
    milestone: ProjectTimelineMilestone,
    nextTargetDate: string | null,
  ) => Promise<boolean>;
}) {
  const targetKey = target
    ? target.kind === "project"
      ? `project:${target.project.id}:${target.project.startDate ?? ""}:${target.project.targetDate ?? ""}`
      : `milestone:${target.project.id}:${target.milestone.id}:${target.milestone.targetDate ?? ""}`
    : "";

  const [draftState, setDraftState] = useState<{
    readonly key: string;
    readonly startDate: string;
    readonly targetDate: string;
    readonly validationError: string | null;
  }>({
    key: "",
    startDate: "",
    targetDate: "",
    validationError: null,
  });
  const [saving, setSaving] = useState(false);

  const initialStart = target?.kind === "project" ? (target.project.startDate ?? "") : "";
  const initialTarget = target
    ? target.kind === "project"
      ? (target.project.targetDate ?? "")
      : (target.milestone.targetDate ?? "")
    : "";

  const startDate = draftState.key === targetKey ? draftState.startDate : initialStart;
  const targetDate = draftState.key === targetKey ? draftState.targetDate : initialTarget;
  const validationError = draftState.key === targetKey ? draftState.validationError : null;

  const setDraft = (patch: Partial<{ startDate: string; targetDate: string; validationError: string | null }>) => {
    setDraftState({
      key: targetKey,
      startDate: patch.startDate ?? startDate,
      targetDate: patch.targetDate ?? targetDate,
      validationError: patch.validationError !== undefined ? patch.validationError : validationError,
    });
  };

  const daysOffMap = useCompanyDaysOffForDates([startDate || null, targetDate || null]);
  const startDayOff = findCompanyDayOff(startDate || null, daysOffMap);
  const targetDayOff = findCompanyDayOff(targetDate || null, daysOffMap);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!target || !canEdit || saving) return;

    if (target.kind === "project") {
      const dateError = validateProjectDates(startDate, targetDate);
      if (dateError) {
        setDraft({ validationError: dateError });
        return;
      }
      setSaving(true);
      const ok = await onSaveProject(target.project, {
        startDate: startDate || null,
        targetDate: targetDate || null,
      });
      setSaving(false);
      if (ok) onClose();
    } else {
      setSaving(true);
      const ok = await onSaveMilestone(target.project, target.milestone, targetDate || null);
      setSaving(false);
      if (ok) onClose();
    }
  };

  if (!target) return null;

  const isProject = target.kind === "project";
  const project = target.project;

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      className="max-w-sm"
      title={
        <span className="flex items-center gap-2">
          {isProject ? (
            <ColorDot color={project.color} className="size-2.5" />
          ) : (
            <Flag className="size-4 shrink-0 text-text-secondary" aria-hidden />
          )}
          <span className="truncate">{isProject ? project.name : target.milestone.name}</span>
        </span>
      }
      description={
        isProject
          ? canEdit
            ? "Zmień datę rozpoczęcia lub datę docelową projektu."
            : project.viewerAccess === "GUEST"
              ? "Masz dostęp gościa do tego projektu. Daty są tylko do odczytu."
              : project.archivedAt !== null
                ? "Zarchiwizowany projekt jest tylko do odczytu."
                : "Tylko osoba prowadząca lub zarządzająca projektami może zmieniać daty."
          : canEdit
            ? `Kamień milowy w projekcie „${project.name}”.`
            : `Podgląd kamienia milowego w projekcie „${project.name}”.`
      }
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button asChild variant="ghost" size="sm" icon={<ExternalLink aria-hidden />}>
            <Link href={APP_PATHS.projectDetail(project.id)} onClick={onClose}>
              Otwórz projekt
            </Link>
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" disabled={saving} onClick={onClose}>
              Zamknij
            </Button>
            {canEdit ? (
              <Button type="submit" form="timeline-date-editor-form" variant="primary" size="sm" disabled={saving}>
                {saving ? "Zapisywanie…" : "Zapisz"}
              </Button>
            ) : null}
          </div>
        </div>
      }
    >
      <form
        id="timeline-date-editor-form"
        onSubmit={(event) => void handleSubmit(event)}
        className="flex flex-col gap-3"
      >
        {isProject ? (
          <div className="flex flex-col gap-1.5">
            <TextField
              type="date"
              label="Data rozpoczęcia"
              value={startDate}
              disabled={!canEdit || saving}
              onChange={(event) => setDraft({ startDate: event.target.value, validationError: null })}
            />
            {startDayOff ? <CompanyDayOffBadge dayOff={startDayOff} /> : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <TextField
            type="date"
            label="Data docelowa"
            value={targetDate}
            min={isProject && startDate ? startDate : undefined}
            disabled={!canEdit || saving}
            error={validationError ?? undefined}
            onChange={(event) => setDraft({ targetDate: event.target.value, validationError: null })}
          />
          {targetDayOff ? <CompanyDayOffBadge dayOff={targetDayOff} /> : null}
        </div>
      </form>
    </Dialog>
  );
}
