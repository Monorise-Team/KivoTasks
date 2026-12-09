"use client";

import { ApiError, type InitiativeSummary, type ProjectDetail } from "@kivotasks/client";
import { Badge, Banner, Button, Card, ConfirmDialog, EmptyState, Skeleton, cn, useToast } from "@monorise-team/ui";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ChevronRight,
  FolderKanban,
  LayoutDashboard,
  ListTodo,
  Pencil,
  Plus,
  Share2,
  Target,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";
import { resolveProjectPermissions } from "../project-ui";
import { ColorDot, ProjectStatusBadge } from "./IssueBadges";
import { ProjectFormDialog } from "./ProjectFormDialog";
import { ProjectIssuesTab } from "./ProjectIssuesTab";
import { ProjectOverviewTab } from "./ProjectOverviewTab";
import { ProjectShareDialog } from "./ProjectShareDialog";

export interface ProjectDetailViewProps {
  readonly projectId: string;
  readonly activeTab: "overview" | "issues";
}

export function ProjectDetailView({ projectId, activeTab }: ProjectDetailViewProps) {
  const { toast } = useToast();
  const {
    client,
    me,
    teams,
    canRead,
    canWriteTeam,
    projectsRevision,
    initiativesRevision,
    issuesRevision,
    bumpProjectsRevision,
    openCreateIssue,
    setActiveProjectCreateDefaults,
  } = useKivoTasks();

  const [manualReload, setManualReload] = useState(0);
  const fetchKey = `${projectId}#${projectsRevision}#${issuesRevision}#${manualReload}`;

  const [detailState, setDetailState] = useState<{
    readonly key: string;
    readonly project: ProjectDetail | null;
    readonly error: { readonly status: number; readonly message: string } | null;
  } | null>(null);

  const [manageDeniedForProjectId, setManageDeniedForProjectId] = useState<string | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [linkedInitiativesState, setLinkedInitiativesState] = useState<{
    readonly key: string;
    readonly initiatives: readonly InitiativeSummary[];
  } | null>(null);

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    client.projects
      .get(projectId)
      .then((detail) => {
        if (cancelled) return;
        setDetailState({ key: fetchKey, project: detail, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const status = error instanceof ApiError ? error.status : 500;
        setDetailState({
          key: fetchKey,
          project: null,
          error: {
            status,
            message: formatApiError(error, "Nie udało się wczytać szczegółów projektu."),
          },
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, client, projectId, fetchKey]);

  const settled = detailState?.key === fetchKey ? detailState : null;
  const project = detailState?.project?.id === projectId ? detailState.project : (settled?.project ?? null);
  const loading = canRead && !settled && !project;
  const loadError = !canRead
    ? { status: 403, message: "Nie masz uprawnień do podglądu projektów." }
    : (settled?.error ?? null);

  const linkedInitiativesFetchKey = `${projectId}#${initiativesRevision}`;
  useEffect(() => {
    if (!canRead || !project) return;
    let cancelled = false;
    const targetId = project.id.toLowerCase();
    client.initiatives
      .list()
      .then((result) => {
        if (cancelled) return;
        const matched = result.initiatives.filter((item) =>
          item.projectIds.some((id) => id.toLowerCase() === targetId),
        );
        setLinkedInitiativesState({ key: linkedInitiativesFetchKey, initiatives: matched });
      })
      .catch(() => {
        if (cancelled) return;
        setLinkedInitiativesState({ key: linkedInitiativesFetchKey, initiatives: [] });
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, project, client, linkedInitiativesFetchKey]);

  const linkedInitiatives =
    linkedInitiativesState?.key === linkedInitiativesFetchKey ? linkedInitiativesState.initiatives : [];

  const handleProjectUpdated = useCallback(
    (updated: ProjectDetail) => {
      setDetailState({ key: fetchKey, project: updated, error: null });
    },
    [fetchKey],
  );

  const handleManageDenied = useCallback(() => {
    setManageDeniedForProjectId(projectId);
  }, [projectId]);

  const permissions = useMemo(
    () =>
      project
        ? resolveProjectPermissions(project, me.account.id, me.capabilities, {
            manageDenied: manageDeniedForProjectId === project.id,
          })
        : null,
    [project, me.account.id, me.capabilities, manageDeniedForProjectId],
  );

  const readableTeamIds = useMemo(() => new Set(teams.map((team) => team.id)), [teams]);
  const firstWritableTeamId = useMemo(
    () =>
      project && project.viewerAccess !== "GUEST"
        ? (project.teams.find((team) => readableTeamIds.has(team.id) && canWriteTeam(team.id))?.id ?? null)
        : null,
    [project, readableTeamIds, canWriteTeam],
  );

  useEffect(() => {
    if (project && project.viewerAccess !== "GUEST" && project.archivedAt === null && firstWritableTeamId) {
      setActiveProjectCreateDefaults({ teamId: firstWritableTeamId, projectId: project.id });
    } else {
      setActiveProjectCreateDefaults(null);
    }
    return () => {
      setActiveProjectCreateDefaults(null);
    };
  }, [project, firstWritableTeamId, setActiveProjectCreateDefaults]);

  const handleToggleArchive = async (archived: boolean) => {
    if (!project || archiveBusy) return;
    setArchiveBusy(true);
    setHeaderError(null);
    try {
      const updated = await client.projects.update(project.id, { archived });
      handleProjectUpdated(updated);
      bumpProjectsRevision();
      setArchiveConfirmOpen(false);
      toast({
        title: archived ? `Zarchiwizowano projekt „${updated.name}”` : `Przywrócono projekt „${updated.name}”`,
        tone: archived ? "neutral" : "success",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        handleManageDenied();
      }
      const message = formatApiError(
        error,
        archived ? "Nie udało się zarchiwizować projektu." : "Nie udało się przywrócić projektu.",
      );
      setHeaderError(message);
      toast({ title: "Nie udało się zmienić stanu archiwizacji", description: message, tone: "danger" });
    } finally {
      setArchiveBusy(false);
    }
  };

  if (loading) {
    return (
      <div
        className={cn("flex flex-col gap-4", activeTab === "issues" && "mx-auto w-full max-w-6xl")}
        aria-busy="true"
        aria-label="Wczytywanie projektu"
      >
        <Skeleton className="h-9 w-72" />
        <div className="grid gap-6 lg:grid-cols-[1fr_21rem]">
          <div className="flex flex-col gap-4">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
          <Skeleton className="h-96 w-full" />
        </div>
      </div>
    );
  }

  if (loadError || !project || !permissions) {
    return (
      <div className={cn(activeTab === "issues" && "mx-auto w-full max-w-6xl")}>
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<FolderKanban aria-hidden />}
            title={loadError?.status === 404 ? "Nie znaleziono projektu" : "Nie udało się otworzyć projektu"}
            description={loadError?.message ?? "Projekt nie istnieje albo nie masz dostępu do żadnego z jego zespołów."}
            action={
              <Button asChild variant="primary">
                <Link href={APP_PATHS.projects}>Wróć do projektów</Link>
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  const tabClass = (active: boolean) =>
    cn(
      "mr-press mr-no-text-shadow inline-flex h-8 items-center gap-1.5 rounded-control px-2.5 text-sm font-medium transition-colors [&_svg]:size-4",
      active ? "bg-bg-selected text-accent-strong" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary",
    );

  return (
    <div className="flex flex-col gap-5">
      {/* Nagłówek projektu i zakładki */}
      <div
        className={cn(
          "flex flex-col gap-3 border-b border-border-primary pb-4",
          activeTab === "issues" && "mx-auto w-full max-w-6xl",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Ścieżka projektu" className="flex flex-wrap items-center gap-1.5 text-sm">
            <Button asChild variant="ghost" size="xs" icon={<ArrowLeft aria-hidden />}>
              <Link href={permissions.isGuest ? APP_PATHS.sharedProjects : APP_PATHS.projects}>
                {permissions.isGuest ? "Udostępnione mi" : "Projekty"}
              </Link>
            </Button>
            <ChevronRight className="size-3.5 text-text-tertiary" aria-hidden />
            <div className="flex min-w-0 items-center gap-2">
              <ColorDot color={project.color} className="size-3" />
              <h1 className="truncate text-xl font-semibold text-text-primary">{project.name}</h1>
            </div>
            <ProjectStatusBadge status={project.status} />
            {permissions.isGuest ? <Badge tone="accent">Gość</Badge> : null}
            {permissions.isArchived ? <Badge tone="warning">Zarchiwizowany</Badge> : null}
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            {activeTab === "issues" && !permissions.isGuest && !permissions.isArchived && firstWritableTeamId ? (
              <Button
                variant="primary"
                size="sm"
                icon={<Plus aria-hidden />}
                onClick={() => openCreateIssue({ teamId: firstWritableTeamId, projectId: project.id })}
              >
                Nowe zadanie
              </Button>
            ) : null}

            {permissions.canViewGuests ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Share2 aria-hidden />}
                onClick={() => setShareDialogOpen(true)}
              >
                Udostępnij
              </Button>
            ) : null}

            {permissions.canEditProperties ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<Pencil aria-hidden />}
                onClick={() => setEditDialogOpen(true)}
              >
                Edytuj
              </Button>
            ) : null}

            {permissions.canArchive ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<Archive aria-hidden />}
                disabled={archiveBusy}
                onClick={() => setArchiveConfirmOpen(true)}
              >
                Archiwizuj
              </Button>
            ) : null}

            {permissions.canUnarchive ? (
              <Button
                variant="primary"
                size="sm"
                icon={<ArchiveRestore aria-hidden />}
                disabled={archiveBusy}
                onClick={() => void handleToggleArchive(false)}
              >
                {archiveBusy ? "Przywracanie…" : "Przywróć"}
              </Button>
            ) : null}
          </div>
        </div>

        {linkedInitiatives.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-secondary">
            <Target className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
            <span>Inicjatywy:</span>
            {linkedInitiatives.map((initiative, index) => (
              <span key={initiative.id} className="inline-flex items-center gap-1.5">
                {index > 0 ? <span className="text-text-tertiary">,</span> : null}
                <Link
                  href={APP_PATHS.initiativeDetail(initiative.id)}
                  className="font-medium text-text-primary hover:text-link hover:underline"
                >
                  {initiative.name}
                </Link>
              </span>
            ))}
          </div>
        ) : null}

        <nav aria-label={`Sekcje projektu ${project.name}`} className="flex items-center gap-1">
          <Link
            href={APP_PATHS.projectDetail(project.id)}
            aria-current={activeTab === "overview" ? "page" : undefined}
            className={tabClass(activeTab === "overview")}
          >
            <LayoutDashboard aria-hidden />
            Przegląd
          </Link>
          <Link
            href={APP_PATHS.projectIssues(project.id)}
            aria-current={activeTab === "issues" ? "page" : undefined}
            className={tabClass(activeTab === "issues")}
          >
            <ListTodo aria-hidden />
            Zadania
            <Badge tone="neutral">{project.progress.total}</Badge>
          </Link>
        </nav>
      </div>

      {headerError ? (
        <div className={cn(activeTab === "issues" && "mx-auto w-full max-w-6xl")}>
          <Banner tone="danger" message={headerError} onDismiss={() => setHeaderError(null)} />
        </div>
      ) : null}

      {permissions.isArchived ? (
        <div className={cn(activeTab === "issues" && "mx-auto w-full max-w-6xl")}>
          <Banner
            tone="warning"
            message="Ten projekt jest zarchiwizowany i działa w trybie tylko do odczytu."
            action={
              permissions.canUnarchive
                ? {
                    label: archiveBusy ? "Przywracanie…" : "Przywróć",
                    onClick: () => void handleToggleArchive(false),
                  }
                : undefined
            }
          />
        </div>
      ) : null}

      {activeTab === "overview" ? (
        <ProjectOverviewTab
          project={project}
          permissions={permissions}
          onProjectUpdated={handleProjectUpdated}
          onManageDenied={handleManageDenied}
        />
      ) : (
        <ProjectIssuesTab project={project} onIssuesMutated={() => setManualReload((prev) => prev + 1)} />
      )}

      <ProjectFormDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        mode="edit"
        project={project}
        canManageTeams={permissions.canManageTeams}
        onSaved={handleProjectUpdated}
      />

      {permissions.canViewGuests ? (
        <ProjectShareDialog
          open={shareDialogOpen}
          onOpenChange={setShareDialogOpen}
          project={project}
          canManageGuests={permissions.canManageGuests}
          onManageDenied={handleManageDenied}
        />
      ) : null}

      <ConfirmDialog
        open={archiveConfirmOpen}
        onOpenChange={setArchiveConfirmOpen}
        title={`Zarchiwizować projekt „${project.name}”?`}
        description="Zarchiwizowany projekt zniknie z domyślnej listy i przejdzie w tryb tylko do odczytu. W każdej chwili możesz go przywrócić."
        confirmLabel="Archiwizuj projekt"
        onConfirm={() => void handleToggleArchive(true)}
      />
    </div>
  );
}
