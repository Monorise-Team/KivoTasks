"use client";

import {
  ApiError,
  INITIATIVE_STATUSES,
  MAX_INITIATIVE_PROJECTS,
  type InitiativeDetail,
  type InitiativeStatus,
  type ProjectPerson,
  type ProjectSummary,
  type UpdateInitiativeInput,
} from "@kivotasks/client";
import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Select,
  Separator,
  Skeleton,
  TextArea,
  TextField,
  cn,
  useToast,
} from "@monorise-team/ui";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Calendar,
  CalendarOff,
  Check,
  ChevronRight,
  FolderKanban,
  Pencil,
  Plus,
  Target,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { INITIATIVE_STATUS_LABELS } from "../initiative-ui";
import { findCompanyDayOff, formatCompanyDayOffLabel, formatDateTime } from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import { formatProjectDate } from "../project-ui";
import { InitiativeOwnerPicker } from "./InitiativeOwnerPicker";
import {
  ColorDot,
  CompanyDayOffBadge,
  InitiativeStatusBadge,
  ProjectHealthBadge,
  ProjectProgressDisplay,
  ProjectStatusBadge,
} from "./IssueBadges";
import { MarkdownContent } from "./MarkdownContent";

export interface InitiativeDetailViewProps {
  readonly initiativeId: string;
}

export function InitiativeDetailView({ initiativeId }: InitiativeDetailViewProps) {
  const { toast } = useToast();
  const {
    client,
    todayYmd,
    canRead,
    canManageInitiatives,
    initiativesRevision,
    projectsRevision,
    bumpInitiativesRevision,
  } = useKivoTasks();

  const canView = canRead || canManageInitiatives;
  const [manualReload, setManualReload] = useState(0);
  const fetchKey = `${initiativeId}#${initiativesRevision}#${projectsRevision}#${manualReload}`;

  const [detailState, setDetailState] = useState<{
    readonly key: string;
    readonly initiative: InitiativeDetail | null;
    readonly error: { readonly status: number; readonly message: string } | null;
  } | null>(null);

  const [manageDeniedForId, setManageDeniedForId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savingField, setSavingField] = useState<string | null>(null);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");

  const [descriptionDraftState, setDescriptionDraftState] = useState<{
    readonly synced: string;
    readonly value: string;
  }>({ synced: "", value: "" });
  const [descriptionPreview, setDescriptionPreview] = useState(false);

  const [availableProjectsState, setAvailableProjectsState] = useState<{
    readonly key: string;
    readonly projects: readonly ProjectSummary[];
  } | null>(null);
  const [selectedProjectToAdd, setSelectedProjectToAdd] = useState("");
  const [projectMutationBusy, setProjectMutationBusy] = useState(false);

  const [archiveConfirmMode, setArchiveConfirmMode] = useState<"archive" | "unarchive" | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);

  useEffect(() => {
    if (!canView) return;
    let cancelled = false;
    client.initiatives
      .get(initiativeId)
      .then((detail) => {
        if (cancelled) return;
        setDetailState({ key: fetchKey, initiative: detail, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const status = error instanceof ApiError ? error.status : 500;
        setDetailState({
          key: fetchKey,
          initiative: null,
          error: {
            status,
            message: formatApiError(error, "Nie udało się wczytać szczegółów inicjatywy."),
          },
        });
      });

    return () => {
      cancelled = true;
    };
  }, [canView, client, initiativeId, fetchKey]);

  const settled = detailState?.key === fetchKey ? detailState : null;
  const initiative =
    detailState?.initiative?.id === initiativeId ? detailState.initiative : (settled?.initiative ?? null);
  const loading = canView && !settled && !initiative;
  const loadError = !canView
    ? { status: 403, message: "Nie masz uprawnień do podglądu inicjatyw." }
    : (settled?.error ?? null);

  const isArchived = initiative?.archivedAt !== null;
  const canManage = Boolean(initiative && initiative.canManage && manageDeniedForId !== initiative.id);
  const canEdit = canManage && !isArchived;
  const canArchive = canManage && !isArchived;
  const canUnarchive = canManage && isArchived;

  const projectsFetchKey = `${initiativeId}#${projectsRevision}`;
  useEffect(() => {
    if (!canEdit) return;
    let cancelled = false;
    client.projects
      .list({ includeArchived: false })
      .then((result) => {
        if (cancelled) return;
        setAvailableProjectsState({
          key: projectsFetchKey,
          projects: result.projects.filter((project) => project.archivedAt === null),
        });
      })
      .catch(() => {
        if (cancelled) return;
        setAvailableProjectsState({ key: projectsFetchKey, projects: [] });
      });

    return () => {
      cancelled = true;
    };
  }, [canEdit, client, projectsFetchKey]);

  const syncedDescription = initiative?.description ?? "";
  const descriptionDraft =
    descriptionDraftState.synced === syncedDescription ? descriptionDraftState.value : syncedDescription;
  const setDescriptionDraft = (value: string) => setDescriptionDraftState({ synced: syncedDescription, value });

  const allDates = useMemo(() => {
    if (!initiative) return [];
    return [initiative.targetDate, ...initiative.projects.map((project) => project.targetDate)];
  }, [initiative]);
  const companyDaysOffByDate = useCompanyDaysOffForDates(allDates);
  const targetDateDayOff = findCompanyDayOff(initiative?.targetDate ?? null, companyDaysOffByDate);

  const unlinkedProjects = useMemo(() => {
    if (!initiative || availableProjectsState?.key !== projectsFetchKey) return [];
    const linkedIds = new Set(initiative.projects.map((project) => project.id.toLowerCase()));
    return availableProjectsState.projects
      .filter((project) => !linkedIds.has(project.id.toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name, "pl"));
  }, [initiative, availableProjectsState, projectsFetchKey]);

  const handleInitiativeUpdated = useCallback(
    (updated: InitiativeDetail) => {
      setDetailState({ key: fetchKey, initiative: updated, error: null });
    },
    [fetchKey],
  );

  const handleManageDenied = useCallback(() => {
    setManageDeniedForId(initiativeId);
  }, [initiativeId]);

  const applyInitiativePatch = useCallback(
    async (fieldName: string, patch: UpdateInitiativeInput, successToast?: string): Promise<boolean> => {
      if (!initiative) return false;
      setSavingField(fieldName);
      setActionError(null);
      try {
        const updated = await client.initiatives.update(initiative.id, patch);
        handleInitiativeUpdated(updated);
        bumpInitiativesRevision();
        if (successToast) {
          toast({ title: successToast, tone: "success" });
        }
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
          handleManageDenied();
        }
        const message = formatApiError(error, "Nie udało się zapisać zmian w inicjatywie.");
        setActionError(message);
        toast({ title: "Nie udało się zapisać zmiany", description: message, tone: "danger" });
        return false;
      } finally {
        setSavingField(null);
      }
    },
    [initiative, client, handleInitiativeUpdated, bumpInitiativesRevision, toast, handleManageDenied],
  );

  const handleSaveName = async (event: FormEvent) => {
    event.preventDefault();
    if (!initiative || !canEdit) return;
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setActionError("Nazwa inicjatywy jest wymagana.");
      return;
    }
    if (trimmed.length > 80) {
      setActionError("Nazwa inicjatywy może mieć najwyżej 80 znaków.");
      return;
    }
    if (trimmed === initiative.name) {
      setEditingName(false);
      return;
    }
    const ok = await applyInitiativePatch("name", { name: trimmed }, "Zapisano nazwę inicjatywy");
    if (ok) {
      setEditingName(false);
    }
  };

  const descriptionDirty = descriptionDraft !== syncedDescription;

  const handleSaveDescription = async () => {
    if (!initiative || !descriptionDirty) return;
    if (descriptionDraft.length > 10_000) {
      setActionError("Opis inicjatywy może mieć najwyżej 10 000 znaków.");
      return;
    }
    await applyInitiativePatch(
      "description",
      { description: descriptionDraft.trim().length > 0 ? descriptionDraft : null },
      "Zapisano opis inicjatywy",
    );
  };

  const handleDescriptionKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void handleSaveDescription();
    }
  };

  const handleOwnerChange = async (nextOwner: ProjectPerson | null) => {
    await applyInitiativePatch("owner", { ownerAccountId: nextOwner ? nextOwner.accountId : null });
  };

  const handleAddProject = async (event: FormEvent) => {
    event.preventDefault();
    if (!initiative || !canEdit || !selectedProjectToAdd || projectMutationBusy) return;
    setProjectMutationBusy(true);
    setActionError(null);
    try {
      const updated = await client.initiatives.addProject(initiative.id, { projectId: selectedProjectToAdd });
      handleInitiativeUpdated(updated);
      setSelectedProjectToAdd("");
      bumpInitiativesRevision();
      toast({ title: "Dodano projekt do inicjatywy", tone: "success" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        handleManageDenied();
      }
      const message = formatApiError(error, "Nie udało się dodać projektu do inicjatywy.");
      setActionError(message);
      toast({ title: "Nie udało się dodać projektu", description: message, tone: "danger" });
    } finally {
      setProjectMutationBusy(false);
    }
  };

  const handleRemoveProject = async (projectId: string, projectName: string) => {
    if (!initiative || !canEdit || projectMutationBusy) return;
    setProjectMutationBusy(true);
    setActionError(null);
    try {
      await client.initiatives.removeProject(initiative.id, projectId);
      const refreshed = await client.initiatives.get(initiative.id);
      handleInitiativeUpdated(refreshed);
      bumpInitiativesRevision();
      toast({ title: `Odpięto projekt „${projectName}”`, tone: "neutral" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        handleManageDenied();
      }
      const message = formatApiError(error, "Nie udało się odpiąć projektu od inicjatywy.");
      setActionError(message);
      toast({ title: "Nie udało się odpiąć projektu", description: message, tone: "danger" });
    } finally {
      setProjectMutationBusy(false);
    }
  };

  const handleConfirmArchiveAction = async () => {
    if (!initiative || !archiveConfirmMode || archiveBusy) return;
    const archived = archiveConfirmMode === "archive";
    setArchiveBusy(true);
    setActionError(null);
    try {
      const updated = await client.initiatives.update(initiative.id, { archived });
      handleInitiativeUpdated(updated);
      bumpInitiativesRevision();
      setArchiveConfirmMode(null);
      setEditingName(false);
      toast({
        title: archived ? `Zarchiwizowano inicjatywę „${updated.name}”` : `Przywrócono inicjatywę „${updated.name}”`,
        tone: archived ? "neutral" : "success",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        handleManageDenied();
      }
      const message = formatApiError(
        error,
        archived ? "Nie udało się zarchiwizować inicjatywy." : "Nie udało się przywrócić inicjatywy.",
      );
      setActionError(message);
      toast({ title: "Nie udało się zmienić stanu archiwizacji", description: message, tone: "danger" });
    } finally {
      setArchiveBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Wczytywanie inicjatywy">
        <Skeleton className="h-9 w-72" />
        <div className="grid gap-6 lg:grid-cols-[1fr_21rem]">
          <div className="flex flex-col gap-4">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
          <Skeleton className="h-80 w-full" />
        </div>
      </div>
    );
  }

  if (loadError || !initiative) {
    return (
      <div>
        <Card surface="middle" className="p-8">
          <EmptyState
            icon={<Target aria-hidden />}
            title={loadError?.status === 404 ? "Nie znaleziono inicjatywy" : "Nie udało się otworzyć inicjatywy"}
            description={loadError?.message ?? "Inicjatywa nie istnieje albo nie masz do niej dostępu."}
            action={
              loadError?.status === 404 ? (
                <Button asChild variant="primary">
                  <Link href={APP_PATHS.initiatives}>Wróć do inicjatyw</Link>
                </Button>
              ) : (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button variant="primary" onClick={() => setManualReload((prev) => prev + 1)}>
                    Spróbuj ponownie
                  </Button>
                  <Button asChild variant="secondary">
                    <Link href={APP_PATHS.initiatives}>Wróć do inicjatyw</Link>
                  </Button>
                </div>
              )
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Nagłówek inicjatywy */}
      <div className="flex flex-col gap-3 border-b border-border-primary pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Ścieżka inicjatywy" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
            <Button asChild variant="ghost" size="xs" icon={<ArrowLeft aria-hidden />}>
              <Link href={APP_PATHS.initiatives}>Inicjatywy</Link>
            </Button>
            <ChevronRight className="size-3.5 text-text-tertiary" aria-hidden />
            {editingName && canEdit ? (
              <form onSubmit={(event) => void handleSaveName(event)} className="flex flex-wrap items-center gap-1.5">
                <TextField
                  aria-label="Nazwa inicjatywy"
                  value={nameDraft}
                  maxLength={80}
                  disabled={savingField === "name"}
                  className="w-64"
                  onChange={(event) => setNameDraft(event.target.value)}
                  autoFocus
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="xs"
                  icon={<Check aria-hidden />}
                  disabled={savingField === "name"}
                >
                  Zapisz
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={savingField === "name"}
                  onClick={() => setEditingName(false)}
                >
                  Anuluj
                </Button>
              </form>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <Target className="size-4 shrink-0 text-text-tertiary" aria-hidden />
                <h1 className="truncate text-xl font-semibold text-text-primary">{initiative.name}</h1>
                {canEdit ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    iconOnly
                    aria-label="Zmień nazwę inicjatywy"
                    title="Zmień nazwę inicjatywy"
                    onClick={() => {
                      setNameDraft(initiative.name);
                      setEditingName(true);
                    }}
                  >
                    <Pencil aria-hidden />
                  </Button>
                ) : null}
              </div>
            )}
            <InitiativeStatusBadge status={initiative.status} />
            {initiative.health ? <ProjectHealthBadge health={initiative.health} /> : null}
            {isArchived ? <Badge tone="warning">Zarchiwizowana</Badge> : null}
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            {canArchive ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<Archive aria-hidden />}
                disabled={archiveBusy}
                onClick={() => setArchiveConfirmMode("archive")}
              >
                Archiwizuj
              </Button>
            ) : null}

            {canUnarchive ? (
              <Button
                variant="primary"
                size="sm"
                icon={<ArchiveRestore aria-hidden />}
                disabled={archiveBusy}
                onClick={() => setArchiveConfirmMode("unarchive")}
              >
                {archiveBusy ? "Przywracanie…" : "Przywróć"}
              </Button>
            ) : null}
          </div>
        </div>

        {/* Podsumowanie w nagłówku: właściciel, termin, postęp i stan */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-text-secondary">
          <div className="flex items-center gap-1.5">
            <span className="text-text-tertiary">Właściciel:</span>
            {initiative.owner ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-text-primary">
                <Avatar name={initiative.owner.name} seed={initiative.owner.accountId} size="sm" />
                <span>{initiative.owner.name}</span>
              </span>
            ) : (
              <span className="text-text-tertiary">Brak</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-text-tertiary">Termin:</span>
            {initiative.targetDate ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 font-medium tabular-nums",
                  targetDateDayOff ? "text-warning" : "text-text-primary",
                )}
                title={
                  targetDateDayOff
                    ? `Data docelowa: ${initiative.targetDate}. ${formatCompanyDayOffLabel(targetDateDayOff)}`
                    : `Data docelowa: ${initiative.targetDate}`
                }
              >
                {targetDateDayOff ? (
                  <CalendarOff className="size-3.5 shrink-0" aria-hidden />
                ) : (
                  <Calendar className="size-3.5 shrink-0 text-text-tertiary" aria-hidden />
                )}
                <span>{formatProjectDate(initiative.targetDate, todayYmd)}</span>
              </span>
            ) : (
              <span className="text-text-tertiary">Brak</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-text-tertiary">Postęp:</span>
            <ProjectProgressDisplay progress={initiative.progress} showCounts className="w-44" />
          </div>
        </div>
      </div>

      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

      {isArchived ? (
        <Banner
          tone="warning"
          message="Ta inicjatywa jest zarchiwizowana i działa w trybie tylko do odczytu."
          action={
            canUnarchive
              ? {
                  label: archiveBusy ? "Przywracanie…" : "Przywróć",
                  onClick: () => setArchiveConfirmMode("unarchive"),
                }
              : undefined
          }
        />
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
        {/* Główna kolumna treści */}
        <div className="flex min-w-0 flex-col gap-6">
          {/* Opis inicjatywy */}
          <section aria-labelledby="initiative-desc-heading" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="initiative-desc-heading"
                className="text-xs font-semibold tracking-wider text-text-tertiary uppercase"
              >
                Opis
              </h2>
              <div className="flex items-center gap-2">
                {savingField === "description" ? (
                  <span className="text-xs text-text-tertiary">Zapisywanie…</span>
                ) : null}
                {canEdit && (descriptionPreview || descriptionDraft.trim().length > 0) ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setDescriptionPreview((prev) => !prev)}
                  >
                    {descriptionPreview ? "Edytuj" : "Podgląd"}
                  </Button>
                ) : null}
              </div>
            </div>

            {canEdit ? (
              <div className="flex flex-col gap-2">
                {descriptionPreview ? (
                  <div className="rounded-card border border-border-primary bg-bg-secondary/45 p-4">
                    {descriptionDraft.trim().length > 0 ? (
                      <MarkdownContent body={descriptionDraft} />
                    ) : (
                      <p className="text-sm text-text-tertiary">Brak opisu.</p>
                    )}
                  </div>
                ) : (
                  <TextArea
                    aria-label="Opis inicjatywy"
                    placeholder="Dodaj opis inicjatywy, cel biznesowy i najważniejsze założenia (obsługiwany Markdown)…"
                    value={descriptionDraft}
                    rows={5}
                    maxLength={10_000}
                    disabled={savingField === "description"}
                    onChange={(event) => setDescriptionDraft(event.target.value)}
                    onKeyDown={handleDescriptionKeyDown}
                  />
                )}
                {descriptionDirty ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-text-tertiary">Naciśnij ⌘+Enter lub Ctrl+Enter, aby zapisać.</span>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={savingField === "description"}
                        onClick={() => {
                          setDescriptionDraft(syncedDescription);
                          setDescriptionPreview(false);
                        }}
                      >
                        Anuluj
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={savingField === "description"}
                        onClick={() => void handleSaveDescription()}
                      >
                        {savingField === "description" ? "Zapisywanie…" : "Zapisz opis"}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : initiative.description ? (
              <div className="rounded-card border border-border-primary bg-bg-secondary/45 p-4">
                <MarkdownContent body={initiative.description} />
              </div>
            ) : (
              <p className="text-sm text-text-tertiary">Brak opisu inicjatywy.</p>
            )}
          </section>

          <Separator />

          {/* Projekty w inicjatywie */}
          <section aria-labelledby="initiative-projects-heading" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderKanban className="size-4 text-text-tertiary" aria-hidden />
                <h2 id="initiative-projects-heading" className="text-sm font-semibold text-text-primary">
                  Projekty
                </h2>
                <Badge tone="neutral">{initiative.projects.length}</Badge>
              </div>
            </div>

            {canEdit ? (
              initiative.projects.length >= MAX_INITIATIVE_PROJECTS ? (
                <p className="text-xs text-text-tertiary">
                  Inicjatywa osiągnęła limit {MAX_INITIATIVE_PROJECTS} projektów.
                </p>
              ) : (
                <form onSubmit={(event) => void handleAddProject(event)} className="flex flex-wrap items-center gap-2">
                  <div className="min-w-56 flex-1">
                    <Select
                      aria-label="Dodaj projekt do inicjatywy"
                      value={selectedProjectToAdd}
                      disabled={projectMutationBusy || unlinkedProjects.length === 0}
                      onChange={(event) => setSelectedProjectToAdd(event.target.value)}
                    >
                      <option value="">
                        {unlinkedProjects.length === 0
                          ? "Wszystkie aktywne projekty są już przypisane"
                          : "Wybierz projekt do dodania…"}
                      </option>
                      {unlinkedProjects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Button
                    type="submit"
                    variant="secondary"
                    size="sm"
                    icon={<Plus aria-hidden />}
                    disabled={projectMutationBusy || !selectedProjectToAdd}
                  >
                    Dodaj projekt
                  </Button>
                </form>
              )
            ) : null}

            {initiative.projects.length === 0 ? (
              <p className="text-sm text-text-tertiary">Ta inicjatywa nie ma jeszcze przypisanych projektów.</p>
            ) : (
              <div className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45">
                {initiative.projects.map((project) => {
                  const projectDayOff = findCompanyDayOff(project.targetDate, companyDaysOffByDate);
                  return (
                    <div
                      key={project.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-row-hover"
                    >
                      <div className="flex min-w-48 flex-1 flex-wrap items-center gap-2.5">
                        <span className="flex max-w-full shrink-0 items-center gap-2.5">
                          <ColorDot color={project.color} className="size-2.5 shrink-0" />
                          <Link
                            href={APP_PATHS.projectDetail(project.id)}
                            className="min-w-0 truncate text-sm font-medium text-text-primary hover:text-link hover:underline"
                          >
                            {project.name}
                          </Link>
                        </span>
                        <ProjectStatusBadge status={project.status} />
                        {project.health ? <ProjectHealthBadge health={project.health} /> : null}
                        {project.targetDate ? (
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 text-xs tabular-nums",
                              projectDayOff ? "font-medium text-warning" : "text-text-tertiary",
                            )}
                          >
                            {projectDayOff ? (
                              <CalendarOff className="size-3 shrink-0" aria-hidden />
                            ) : (
                              <Calendar className="size-3 shrink-0" aria-hidden />
                            )}
                            <span>{formatProjectDate(project.targetDate, todayYmd)}</span>
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-3">
                        <ProjectProgressDisplay progress={project.progress} showCounts className="w-44" />
                        {canEdit ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            iconOnly
                            disabled={projectMutationBusy}
                            aria-label={`Odepnij projekt ${project.name}`}
                            title="Odepnij projekt"
                            onClick={() => void handleRemoveProject(project.id, project.name)}
                          >
                            <X aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Panel właściwości po prawej */}
        <Card surface="middle" className="flex flex-col gap-4 p-4">
          <h2 className="text-xs font-semibold tracking-wider text-text-tertiary uppercase">Właściwości inicjatywy</h2>

          {/* Postęp */}
          <div className="flex flex-col gap-1.5">
            <span className="text-sm text-text-secondary">Postęp</span>
            <ProjectProgressDisplay progress={initiative.progress} showCounts />
            {initiative.progress.canceled > 0 ? (
              <p className="text-xs text-text-tertiary">
                Anulowane zadania ({initiative.progress.canceled}) nie są wliczane do postępu.
              </p>
            ) : null}
          </div>

          {/* Stan */}
          <div className="flex flex-col gap-1.5">
            <span className="text-sm text-text-secondary">Stan</span>
            <div>
              {initiative.health ? (
                <ProjectHealthBadge health={initiative.health} />
              ) : (
                <span className="text-sm text-text-tertiary">Brak danych</span>
              )}
            </div>
          </div>

          {/* Status */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="initiative-status-select" className="text-sm text-text-secondary">
              Status
            </label>
            {canEdit ? (
              <Select
                id="initiative-status-select"
                value={initiative.status}
                disabled={savingField === "status"}
                onChange={(event) =>
                  void applyInitiativePatch("status", { status: event.target.value as InitiativeStatus })
                }
              >
                {INITIATIVE_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {INITIATIVE_STATUS_LABELS[status]}
                  </option>
                ))}
              </Select>
            ) : (
              <div>
                <InitiativeStatusBadge status={initiative.status} />
              </div>
            )}
          </div>

          {/* Właściciel */}
          <div className="flex flex-col gap-1.5">
            {canEdit ? (
              <InitiativeOwnerPicker
                value={initiative.owner}
                disabled={savingField === "owner"}
                onChange={(nextOwner) => void handleOwnerChange(nextOwner)}
              />
            ) : (
              <>
                <span className="text-sm text-text-secondary">Właściciel</span>
                {initiative.owner ? (
                  <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
                    <Avatar name={initiative.owner.name} seed={initiative.owner.accountId} size="sm" />
                    <span className="truncate">{initiative.owner.name}</span>
                  </div>
                ) : (
                  <p className="text-sm text-text-tertiary">Brak</p>
                )}
              </>
            )}
          </div>

          {/* Data docelowa */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="initiative-target-date" className="text-sm text-text-secondary">
                Data docelowa
              </label>
              {canEdit && initiative.targetDate ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={savingField === "targetDate"}
                  onClick={() => void applyInitiativePatch("targetDate", { targetDate: null })}
                >
                  Wyczyść
                </Button>
              ) : null}
            </div>
            {canEdit ? (
              <TextField
                id="initiative-target-date"
                type="date"
                value={initiative.targetDate ?? ""}
                disabled={savingField === "targetDate"}
                onChange={(event) =>
                  void applyInitiativePatch("targetDate", { targetDate: event.target.value || null })
                }
              />
            ) : (
              <p className="text-sm font-medium text-text-primary">
                {initiative.targetDate ? formatProjectDate(initiative.targetDate, todayYmd) : "Brak"}
              </p>
            )}
            {targetDateDayOff ? <CompanyDayOffBadge dayOff={targetDateDayOff} /> : null}
          </div>

          <Separator />

          {/* Znaczniki czasu */}
          <dl className="flex flex-col gap-1.5 text-xs text-text-tertiary">
            <div className="flex justify-between gap-2">
              <dt>Utworzono</dt>
              <dd className="text-text-secondary tabular-nums">{formatDateTime(initiative.createdAt)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Zmieniono</dt>
              <dd className="text-text-secondary tabular-nums">{formatDateTime(initiative.updatedAt)}</dd>
            </div>
            {initiative.archivedAt ? (
              <div className="flex justify-between gap-2">
                <dt>Zarchiwizowano</dt>
                <dd className="text-text-secondary tabular-nums">{formatDateTime(initiative.archivedAt)}</dd>
              </div>
            ) : null}
          </dl>
        </Card>
      </div>

      {/* Potwierdzenie archiwizacji lub przywrócenia */}
      <ConfirmDialog
        open={archiveConfirmMode !== null}
        onOpenChange={(open) => {
          if (!open && !archiveBusy) setArchiveConfirmMode(null);
        }}
        title={
          archiveConfirmMode === "archive"
            ? `Zarchiwizować inicjatywę „${initiative.name}”?`
            : `Przywrócić inicjatywę „${initiative.name}”?`
        }
        description={
          archiveConfirmMode === "archive"
            ? "Zarchiwizowana inicjatywa zniknie z domyślnej listy i przejdzie w tryb tylko do odczytu. Powiązane projekty pozostaną aktywne."
            : "Przywrócona inicjatywa pojawi się ponownie na liście i odzyska możliwość edycji."
        }
        confirmLabel={archiveConfirmMode === "archive" ? "Archiwizuj inicjatywę" : "Przywróć inicjatywę"}
        onConfirm={() => void handleConfirmArchiveAction()}
      />
    </div>
  );
}
