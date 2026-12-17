"use client";

import {
  ApiError,
  PROJECT_HEALTHS,
  PROJECT_STATUSES,
  type ColorToken,
  type ProjectDetail,
  type ProjectHealth,
  type ProjectMilestone,
  type ProjectStatus,
  type ProjectUpdate,
  type TeamMember,
  type UpdateProjectInput,
} from "@kivotasks/client";
import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Dialog,
  Select,
  Separator,
  Skeleton,
  TextArea,
  TextField,
  cn,
  useToast,
} from "@monorise-team/ui";
import { Calendar, CalendarOff, Flag, MessageSquarePlus, Pencil, Plus, Trash2, UserPlus, Users, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import {
  COLOR_TOKEN_LABELS,
  findCompanyDayOff,
  formatCompanyDayOffHint,
  formatCompanyDayOffLabel,
  formatDateTime,
  formatMemberOptionLabel,
} from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import {
  PROJECT_HEALTH_LABELS,
  PROJECT_STATUS_LABELS,
  formatProjectDate,
  isAccountProjectLead,
  mergeTeamMembers,
  sortProjectMilestones,
  validateMilestoneForm,
  validateProjectDates,
  type MilestoneFormValidationErrors,
  type ProjectUiPermissions,
} from "../project-ui";
import {
  ColorDot,
  ColorPicker,
  CompanyDayOffBadge,
  MemberAbsenceBadge,
  ProjectHealthBadge,
  ProjectProgressDisplay,
  ProjectStatusBadge,
} from "./IssueBadges";
import { MarkdownContent } from "./MarkdownContent";
import { MarkdownField } from "./MarkdownField";
import { ProgressHistoryChart } from "./ProgressHistoryChart";
import { TimeTotal } from "./TimeTotal";

export interface ProjectOverviewTabProps {
  readonly project: ProjectDetail;
  readonly permissions: ProjectUiPermissions;
  readonly onProjectUpdated: (updated: ProjectDetail) => void;
  readonly onManageDenied: () => void;
}

export function ProjectOverviewTab({
  project,
  permissions,
  onProjectUpdated,
  onManageDenied,
}: ProjectOverviewTabProps) {
  const { toast } = useToast();
  const { client, teams, todayYmd, bumpProjectsRevision } = useKivoTasks();

  const [actionError, setActionError] = useState<string | null>(null);
  const [savingField, setSavingField] = useState<string | null>(null);

  // Edycja opisu (synchronizowana z project.description)
  const [descriptionDraftState, setDescriptionDraftState] = useState<{
    readonly synced: string;
    readonly value: string;
  }>({
    synced: project.description ?? "",
    value: project.description ?? "",
  });
  const descriptionDraft =
    descriptionDraftState.synced === (project.description ?? "")
      ? descriptionDraftState.value
      : (project.description ?? "");
  const setDescriptionDraft = (value: string) => setDescriptionDraftState({ synced: project.description ?? "", value });
  const [descriptionPreview, setDescriptionPreview] = useState(false);

  // Członkowie zespołów projektu (dla wyboru osoby prowadzącej i dodawania członków)
  const readableTeamIdSet = useMemo(() => new Set(teams.map((team) => team.id)), [teams]);
  const projectTeamIds = useMemo(
    () =>
      permissions.isGuest
        ? []
        : project.teams
            .map((team) => team.id)
            .filter((id) => readableTeamIdSet.has(id))
            .sort(),
    [permissions.isGuest, project.teams, readableTeamIdSet],
  );
  const membersFetchKey = projectTeamIds.join(",");
  const [teamMembersState, setTeamMembersState] = useState<{
    readonly key: string;
    readonly members: readonly TeamMember[];
  } | null>(null);

  useEffect(() => {
    if (projectTeamIds.length === 0) return;
    let cancelled = false;
    Promise.allSettled(projectTeamIds.map((teamId) => client.teams.members(teamId))).then((results) => {
      if (cancelled) return;
      const lists: (readonly TeamMember[])[] = [];
      for (const res of results) {
        if (res.status === "fulfilled") {
          lists.push(res.value.members);
        }
      }
      setTeamMembersState({ key: membersFetchKey, members: mergeTeamMembers(lists) });
    });
    return () => {
      cancelled = true;
    };
  }, [client, projectTeamIds, membersFetchKey]);

  const teamMembers = useMemo(
    () => (membersFetchKey && teamMembersState?.key === membersFetchKey ? teamMembersState.members : []),
    [membersFetchKey, teamMembersState],
  );

  // Edycja zespołów w panelu bocznym
  const [editingTeams, setEditingTeams] = useState(false);
  const [teamSelectionDraft, setTeamSelectionDraft] = useState<string[]>([]);

  // Dodawanie członka projektu
  const [selectedNewMemberId, setSelectedNewMemberId] = useState("");
  const [memberBusy, setMemberBusy] = useState(false);

  // Kamienie milowe
  const [milestoneDialogState, setMilestoneDialogState] = useState<
    { readonly mode: "create" } | { readonly mode: "edit"; readonly milestone: ProjectMilestone } | null
  >(null);
  const [milestoneToDelete, setMilestoneToDelete] = useState<ProjectMilestone | null>(null);
  const [milestoneDeleteBusy, setMilestoneDeleteBusy] = useState(false);

  // Dni wolne firmy dla dat projektu i kamieni
  const allDates = useMemo(
    () => [project.startDate, project.targetDate, ...project.milestones.map((m) => m.targetDate)],
    [project.startDate, project.targetDate, project.milestones],
  );
  const companyDaysOffByDate = useCompanyDaysOffForDates(allDates);
  const startDateDayOff = findCompanyDayOff(project.startDate, companyDaysOffByDate);
  const targetDateDayOff = findCompanyDayOff(project.targetDate, companyDaysOffByDate);

  const orderedMilestones = useMemo(() => sortProjectMilestones(project.milestones), [project.milestones]);

  const memberIdsInProject = useMemo(
    () => new Set(project.members.map((member) => member.accountId.toLowerCase())),
    [project.members],
  );
  const availableMembersToAdd = useMemo(
    () => teamMembers.filter((member) => !memberIdsInProject.has(member.accountId.toLowerCase())),
    [teamMembers, memberIdsInProject],
  );

  const leadMemberInfo = useMemo(() => {
    if (!project.lead) return null;
    const leadId = project.lead.accountId.toLowerCase();
    return teamMembers.find((member) => member.accountId.toLowerCase() === leadId) ?? null;
  }, [project.lead, teamMembers]);

  const allTeamOptions = useMemo(() => {
    const byId = new Map<string, { id: string; key: string; name: string; archived: boolean }>();
    for (const team of teams) {
      byId.set(team.id, { id: team.id, key: team.key, name: team.name, archived: team.archivedAt !== null });
    }
    for (const team of project.teams) {
      if (!byId.has(team.id)) {
        byId.set(team.id, { id: team.id, key: team.key, name: team.name, archived: true });
      }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, "pl") || a.key.localeCompare(b.key));
  }, [teams, project.teams]);

  const applyProjectPatch = useCallback(
    async (fieldName: string, patch: UpdateProjectInput, successToast?: string): Promise<boolean> => {
      setSavingField(fieldName);
      setActionError(null);
      try {
        const updated = await client.projects.update(project.id, patch);
        onProjectUpdated(updated);
        bumpProjectsRevision();
        if (successToast) {
          toast({ title: successToast, tone: "success" });
        }
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
          onManageDenied();
        }
        const message = formatApiError(error, "Nie udało się zapisać zmian w projekcie.");
        setActionError(message);
        toast({ title: "Nie udało się zapisać zmiany", description: message, tone: "danger" });
        return false;
      } finally {
        setSavingField(null);
      }
    },
    [client, project.id, onProjectUpdated, bumpProjectsRevision, toast, onManageDenied],
  );

  const descriptionDirty = descriptionDraft !== (project.description ?? "");

  const handleSaveDescription = async () => {
    if (!descriptionDirty) return;
    if (descriptionDraft.length > 10_000) {
      setActionError("Opis projektu może mieć najwyżej 10 000 znaków.");
      return;
    }
    await applyProjectPatch(
      "description",
      { description: descriptionDraft.trim().length > 0 ? descriptionDraft : null },
      "Zapisano opis projektu",
    );
  };

  const handleDescriptionKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void handleSaveDescription();
    }
  };

  const handleDateChange = async (field: "startDate" | "targetDate", nextValue: string) => {
    const nextStart = field === "startDate" ? nextValue : (project.startDate ?? "");
    const nextTarget = field === "targetDate" ? nextValue : (project.targetDate ?? "");
    const validationError = validateProjectDates(nextStart, nextTarget);
    if (validationError) {
      setActionError(validationError);
      return;
    }
    await applyProjectPatch(field, { [field]: nextValue || null });
  };

  const handleOpenTeamsEditor = () => {
    setTeamSelectionDraft(project.teams.map((team) => team.id));
    setEditingTeams(true);
    setActionError(null);
  };

  const handleSaveTeams = async () => {
    if (teamSelectionDraft.length === 0) {
      setActionError("Projekt musi mieć przypisany co najmniej jeden zespół.");
      return;
    }
    const ok = await applyProjectPatch("teams", { teamIds: teamSelectionDraft }, "Zapisano zespoły projektu");
    if (ok) {
      setEditingTeams(false);
    }
  };

  const handleAddMember = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedNewMemberId || memberBusy) return;
    setMemberBusy(true);
    setActionError(null);
    try {
      const result = await client.projects.addMember(project.id, { accountId: selectedNewMemberId });
      onProjectUpdated({ ...project, members: result.members });
      setSelectedNewMemberId("");
      toast({ title: "Dodano osobę do projektu", tone: "success" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        onManageDenied();
      }
      const message = formatApiError(error, "Nie udało się dodać osoby do projektu.");
      setActionError(message);
      toast({ title: "Nie udało się dodać osoby", description: message, tone: "danger" });
    } finally {
      setMemberBusy(false);
    }
  };

  const handleRemoveMember = async (accountId: string, name: string) => {
    if (memberBusy) return;
    setMemberBusy(true);
    setActionError(null);
    try {
      await client.projects.removeMember(project.id, accountId);
      onProjectUpdated({
        ...project,
        members: project.members.filter((member) => member.accountId.toLowerCase() !== accountId.toLowerCase()),
      });
      toast({ title: `Usunięto osobę ${name} z projektu`, tone: "neutral" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        onManageDenied();
      }
      const message = formatApiError(error, "Nie udało się usunąć osoby z projektu.");
      setActionError(message);
      toast({ title: "Nie udało się usunąć osoby", description: message, tone: "danger" });
    } finally {
      setMemberBusy(false);
    }
  };

  const handleMilestoneSaved = (saved: ProjectMilestone) => {
    const exists = project.milestones.some((item) => item.id === saved.id);
    const nextMilestones = exists
      ? project.milestones.map((item) => (item.id === saved.id ? saved : item))
      : [...project.milestones, saved];
    onProjectUpdated({ ...project, milestones: nextMilestones });
    setMilestoneDialogState(null);
  };

  const handleDeleteMilestone = async () => {
    if (!milestoneToDelete || milestoneDeleteBusy) return;
    setMilestoneDeleteBusy(true);
    setActionError(null);
    try {
      await client.projects.deleteMilestone(project.id, milestoneToDelete.id);
      onProjectUpdated({
        ...project,
        milestones: project.milestones.filter((item) => item.id !== milestoneToDelete.id),
      });
      toast({
        title: `Usunięto kamień milowy „${milestoneToDelete.name}”`,
        description: "Zadania przypisane do tego kamienia milowego pozostały w projekcie bez kamienia.",
        tone: "neutral",
      });
      setMilestoneToDelete(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        onManageDenied();
      }
      const message = formatApiError(error, "Nie udało się usunąć kamienia milowego.");
      setActionError(message);
      toast({ title: "Nie udało się usunąć kamienia milowego", description: message, tone: "danger" });
    } finally {
      setMilestoneDeleteBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
        {/* Główna kolumna treści */}
        <div className="flex min-w-0 flex-col gap-6">
          {/* Opis projektu */}
          <section aria-labelledby="project-desc-heading" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="project-desc-heading"
                className="text-xs font-semibold tracking-wider text-text-tertiary uppercase"
              >
                Opis
              </h2>
              <div className="flex items-center gap-2">
                {savingField === "description" ? (
                  <span className="text-xs text-text-tertiary">Zapisywanie…</span>
                ) : null}
                {permissions.canEditProperties && (descriptionPreview || descriptionDraft.trim().length > 0) ? (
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

            {permissions.canEditProperties ? (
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
                    aria-label="Opis projektu"
                    placeholder="Dodaj opis projektu, cele i założenia (obsługiwany Markdown)…"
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
                          setDescriptionDraft(project.description ?? "");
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
            ) : project.description ? (
              <div className="rounded-card border border-border-primary bg-bg-secondary/45 p-4">
                <MarkdownContent body={project.description} />
              </div>
            ) : (
              <p className="text-sm text-text-tertiary">Brak opisu projektu.</p>
            )}
          </section>

          <Separator />

          {/* Kamienie milowe */}
          <section aria-labelledby="project-milestones-heading" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Flag className="size-4 text-text-tertiary" aria-hidden />
                <h2 id="project-milestones-heading" className="text-sm font-semibold text-text-primary">
                  Kamienie milowe
                </h2>
                <Badge tone="neutral">{orderedMilestones.length}</Badge>
              </div>
              {permissions.canManageMilestones ? (
                <Button
                  variant="secondary"
                  size="xs"
                  icon={<Plus aria-hidden />}
                  onClick={() => setMilestoneDialogState({ mode: "create" })}
                >
                  Dodaj kamień milowy
                </Button>
              ) : null}
            </div>

            {orderedMilestones.length === 0 ? (
              <p className="text-sm text-text-tertiary">Ten projekt nie ma jeszcze kamieni milowych.</p>
            ) : (
              <div className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45">
                {orderedMilestones.map((milestone) => {
                  const dayOff = findCompanyDayOff(milestone.targetDate, companyDaysOffByDate);
                  const dayOffLabel = dayOff ? formatCompanyDayOffLabel(dayOff) : null;
                  const targetTitle = milestone.targetDate
                    ? dayOffLabel
                      ? `Data docelowa: ${milestone.targetDate}. ${dayOffLabel}`
                      : `Data docelowa: ${milestone.targetDate}`
                    : undefined;

                  return (
                    <div key={milestone.id} className="flex flex-col gap-2.5 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              href={`${APP_PATHS.projectIssues(project.id)}?projectMilestoneId=${encodeURIComponent(milestone.id)}`}
                              className="text-sm font-semibold text-text-primary hover:text-link hover:underline"
                            >
                              {milestone.name}
                            </Link>
                            {milestone.targetDate ? (
                              <span
                                title={targetTitle}
                                aria-label={dayOffLabel ? targetTitle : undefined}
                                className={cn(
                                  "inline-flex items-center gap-1 text-xs tabular-nums",
                                  dayOff ? "font-medium text-warning" : "text-text-tertiary",
                                )}
                              >
                                {dayOff ? (
                                  <CalendarOff className="size-3 shrink-0" aria-hidden />
                                ) : (
                                  <Calendar className="size-3 shrink-0" aria-hidden />
                                )}
                                <span>{formatProjectDate(milestone.targetDate, todayYmd)}</span>
                              </span>
                            ) : null}
                          </div>
                          {milestone.description ? (
                            <p className="mt-1 text-xs leading-relaxed text-text-secondary">{milestone.description}</p>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {permissions.canManageMilestones ? (
                            <>
                              <Button
                                variant="ghost"
                                size="xs"
                                iconOnly
                                aria-label={`Edytuj kamień milowy ${milestone.name}`}
                                title="Edytuj kamień milowy"
                                onClick={() => setMilestoneDialogState({ mode: "edit", milestone })}
                              >
                                <Pencil aria-hidden />
                              </Button>
                              <Button
                                variant="ghost"
                                size="xs"
                                iconOnly
                                aria-label={`Usuń kamień milowy ${milestone.name}`}
                                title="Usuń kamień milowy"
                                className="text-danger hover:text-danger"
                                onClick={() => setMilestoneToDelete(milestone)}
                              >
                                <Trash2 aria-hidden />
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <ProjectProgressDisplay progress={milestone.progress} showCounts className="max-w-sm" />
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <Separator />

          {/* Aktualizacje projektu */}
          <section aria-labelledby="project-progress-heading" className="flex flex-col gap-2">
            <h2 id="project-progress-heading" className="text-sm font-semibold text-text-primary">
              Przebieg projektu
            </h2>
            <ProgressHistoryChart
              kind="project"
              id={project.id}
              label={`Przebieg projektu ${project.name}`}
              padUntil={project.completedAt || project.canceledAt ? undefined : (project.targetDate ?? undefined)}
            />
          </section>

          <ProjectUpdatesSection
            project={project}
            permissions={permissions}
            onLatestUpdateChanged={(latestUpdate) => onProjectUpdated({ ...project, latestUpdate })}
            onManageDenied={onManageDenied}
          />
        </div>

        {/* Panel właściwości po prawej */}
        <Card surface="middle" className="flex flex-col gap-4 p-4">
          <h2 className="text-xs font-semibold tracking-wider text-text-tertiary uppercase">Właściwości projektu</h2>

          {/* Postęp */}
          <div className="flex flex-col gap-1.5">
            <span className="text-sm text-text-secondary">Postęp</span>
            <ProjectProgressDisplay progress={project.progress} showCounts />
            {project.progress.canceled > 0 ? (
              <p className="text-xs text-text-tertiary">
                Anulowane zadania ({project.progress.canceled}) nie są wliczane do postępu.
              </p>
            ) : null}
          </div>

          {/* Czas pracy (K-09): suma tylko dla zespołów projektu, bez gości */}
          {project.viewerAccess === "TEAM" ? <TimeTotal kind="project" id={project.id} /> : null}

          {/* Status */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="project-status-select" className="text-sm text-text-secondary">
              Status
            </label>
            {permissions.canEditProperties ? (
              <Select
                id="project-status-select"
                value={project.status}
                disabled={savingField === "status"}
                onChange={(event) => void applyProjectPatch("status", { status: event.target.value as ProjectStatus })}
              >
                {PROJECT_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {PROJECT_STATUS_LABELS[status]}
                  </option>
                ))}
              </Select>
            ) : (
              <div>
                <ProjectStatusBadge status={project.status} />
              </div>
            )}
          </div>

          {/* Osoba prowadząca */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="project-lead-select" className="text-sm text-text-secondary">
              Osoba prowadząca
            </label>
            {permissions.canEditProperties ? (
              <Select
                id="project-lead-select"
                value={project.lead?.accountId ?? ""}
                disabled={savingField === "lead"}
                onChange={(event) =>
                  void applyProjectPatch("lead", {
                    leadAccountId: event.target.value || null,
                  })
                }
              >
                <option value="">Brak</option>
                {project.lead && !leadMemberInfo ? (
                  <option value={project.lead.accountId}>{project.lead.name}</option>
                ) : null}
                {teamMembers.map((member) => (
                  <option key={member.accountId} value={member.accountId}>
                    {formatMemberOptionLabel(member)}
                  </option>
                ))}
              </Select>
            ) : project.lead ? (
              <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
                <Avatar name={project.lead.name} seed={project.lead.accountId} size="sm" />
                <span className="truncate">{project.lead.name}</span>
              </div>
            ) : (
              <p className="text-sm text-text-tertiary">Brak</p>
            )}
            {leadMemberInfo?.absence ? (
              <div>
                <MemberAbsenceBadge absence={leadMemberInfo.absence} />
              </div>
            ) : null}
          </div>

          {/* Data rozpoczęcia */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="project-start-date" className="text-sm text-text-secondary">
                Data rozpoczęcia
              </label>
              {permissions.canEditProperties && project.startDate ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={savingField === "startDate"}
                  onClick={() => void handleDateChange("startDate", "")}
                >
                  Wyczyść
                </Button>
              ) : null}
            </div>
            {permissions.canEditProperties ? (
              <TextField
                id="project-start-date"
                type="date"
                value={project.startDate ?? ""}
                disabled={savingField === "startDate"}
                onChange={(event) => void handleDateChange("startDate", event.target.value)}
              />
            ) : (
              <p className="text-sm font-medium text-text-primary">
                {project.startDate ? formatProjectDate(project.startDate, todayYmd) : "Brak"}
              </p>
            )}
            {startDateDayOff ? <CompanyDayOffBadge dayOff={startDateDayOff} /> : null}
          </div>

          {/* Data docelowa */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="project-target-date" className="text-sm text-text-secondary">
                Data docelowa
              </label>
              {permissions.canEditProperties && project.targetDate ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={savingField === "targetDate"}
                  onClick={() => void handleDateChange("targetDate", "")}
                >
                  Wyczyść
                </Button>
              ) : null}
            </div>
            {permissions.canEditProperties ? (
              <TextField
                id="project-target-date"
                type="date"
                value={project.targetDate ?? ""}
                disabled={savingField === "targetDate"}
                onChange={(event) => void handleDateChange("targetDate", event.target.value)}
              />
            ) : (
              <p className="text-sm font-medium text-text-primary">
                {project.targetDate ? formatProjectDate(project.targetDate, todayYmd) : "Brak"}
              </p>
            )}
            {targetDateDayOff ? <CompanyDayOffBadge dayOff={targetDateDayOff} /> : null}
          </div>

          {/* Kolor */}
          <div className="flex flex-col gap-1.5">
            <span className="text-sm text-text-secondary">Kolor</span>
            {permissions.canEditProperties ? (
              <ColorPicker
                value={project.color}
                disabled={savingField === "color"}
                ariaLabel="Kolor projektu"
                onChange={(color: ColorToken) => {
                  if (color !== project.color) {
                    void applyProjectPatch("color", { color });
                  }
                }}
              />
            ) : (
              <div className="flex items-center gap-2 text-sm text-text-primary">
                <ColorDot color={project.color} />
                <span>{COLOR_TOKEN_LABELS[project.color]}</span>
              </div>
            )}
          </div>

          <Separator />

          {/* Zespoły */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-text-secondary">Zespoły</span>
              {permissions.canManageTeams && !editingTeams ? (
                <Button variant="ghost" size="xs" onClick={handleOpenTeamsEditor}>
                  Zmień
                </Button>
              ) : null}
            </div>

            {editingTeams && permissions.canManageTeams ? (
              <div className="flex flex-col gap-2.5 rounded-row border border-border-primary bg-bg-secondary p-3">
                <div className="flex flex-col gap-1.5" role="group" aria-label="Wybierz zespoły projektu">
                  {allTeamOptions.map((team) => {
                    const checked = teamSelectionDraft.includes(team.id);
                    return (
                      <Checkbox
                        key={team.id}
                        label={`${team.key} · ${team.name}${team.archived ? " (zarchiwizowany)" : ""}`}
                        checked={checked}
                        disabled={savingField === "teams"}
                        onCheckedChange={() => {
                          setTeamSelectionDraft((prev) =>
                            prev.includes(team.id) ? prev.filter((id) => id !== team.id) : [...prev, team.id],
                          );
                        }}
                      />
                    );
                  })}
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={savingField === "teams"}
                    onClick={() => setEditingTeams(false)}
                  >
                    Anuluj
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="xs"
                    disabled={savingField === "teams" || teamSelectionDraft.length === 0}
                    onClick={() => void handleSaveTeams()}
                  >
                    {savingField === "teams" ? "Zapisywanie…" : "Zapisz"}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {project.teams.map((team) =>
                  !permissions.isGuest && readableTeamIdSet.has(team.id) ? (
                    <Link
                      key={team.id}
                      href={APP_PATHS.teamIssues(team.key)}
                      className="inline-flex items-center gap-1.5 rounded-control border border-border-primary bg-bg-tertiary/70 px-2 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-bg-hover"
                    >
                      <span className="font-mono text-[11px] text-text-secondary">{team.key}</span>
                      <span className="truncate">{team.name}</span>
                    </Link>
                  ) : (
                    <span
                      key={team.id}
                      className="inline-flex items-center gap-1.5 rounded-control border border-border-primary bg-bg-tertiary/70 px-2 py-1 text-xs font-medium text-text-primary"
                    >
                      <span className="font-mono text-[11px] text-text-secondary">{team.key}</span>
                      <span className="truncate">{team.name}</span>
                    </span>
                  ),
                )}
              </div>
            )}
          </div>

          <Separator />

          {/* Członkowie projektu */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-1.5">
              <Users className="size-3.5 text-text-tertiary" aria-hidden />
              <span className="text-sm text-text-secondary">Członkowie</span>
              <Badge tone="neutral">{project.members.length}</Badge>
            </div>

            {project.members.length === 0 ? (
              <p className="text-xs text-text-tertiary">Brak przypisanych członków projektu.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {project.members.map((member) => {
                  const isLead = isAccountProjectLead(project, member.accountId);
                  return (
                    <li
                      key={member.accountId}
                      className="flex items-center justify-between gap-2 rounded-row bg-bg-tertiary/40 px-2.5 py-1.5 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Avatar name={member.name} seed={member.accountId} size="sm" />
                        <span className="truncate font-medium text-text-primary">{member.name}</span>
                        {isLead ? (
                          <Badge tone="accent" className="shrink-0">
                            Prowadzący
                          </Badge>
                        ) : null}
                      </div>
                      {permissions.canManageMembers && !isLead ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          disabled={memberBusy}
                          aria-label={`Usuń osobę ${member.name} z projektu`}
                          title="Usuń z projektu"
                          onClick={() => void handleRemoveMember(member.accountId, member.name)}
                        >
                          <X aria-hidden />
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}

            {permissions.canManageMembers ? (
              availableMembersToAdd.length > 0 ? (
                <form onSubmit={(event) => void handleAddMember(event)} className="flex items-end gap-1.5">
                  <div className="min-w-0 flex-1">
                    <Select
                      aria-label="Dodaj członka projektu"
                      value={selectedNewMemberId}
                      disabled={memberBusy}
                      onChange={(event) => setSelectedNewMemberId(event.target.value)}
                    >
                      <option value="">Wybierz osobę do dodania…</option>
                      {availableMembersToAdd.map((member) => (
                        <option key={member.accountId} value={member.accountId}>
                          {formatMemberOptionLabel(member)}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Button
                    type="submit"
                    variant="secondary"
                    size="sm"
                    icon={<UserPlus aria-hidden />}
                    disabled={memberBusy || !selectedNewMemberId}
                  >
                    Dodaj
                  </Button>
                </form>
              ) : (
                <p className="text-xs text-text-tertiary">Wszyscy członkowie widocznych zespołów są już w projekcie.</p>
              )
            ) : null}
          </div>

          <Separator />

          {/* Znaczniki czasu */}
          <dl className="flex flex-col gap-1.5 text-xs text-text-tertiary">
            <div className="flex justify-between gap-2">
              <dt>Utworzono</dt>
              <dd className="text-text-secondary tabular-nums">{formatDateTime(project.createdAt)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Zmieniono</dt>
              <dd className="text-text-secondary tabular-nums">{formatDateTime(project.updatedAt)}</dd>
            </div>
            {project.startedAt ? (
              <div className="flex justify-between gap-2">
                <dt>Rozpoczęto</dt>
                <dd className="text-text-secondary tabular-nums">{formatDateTime(project.startedAt)}</dd>
              </div>
            ) : null}
            {project.completedAt ? (
              <div className="flex justify-between gap-2">
                <dt>Ukończono</dt>
                <dd className="text-text-secondary tabular-nums">{formatDateTime(project.completedAt)}</dd>
              </div>
            ) : null}
            {project.canceledAt ? (
              <div className="flex justify-between gap-2">
                <dt>Anulowano</dt>
                <dd className="text-text-secondary tabular-nums">{formatDateTime(project.canceledAt)}</dd>
              </div>
            ) : null}
            {project.archivedAt ? (
              <div className="flex justify-between gap-2">
                <dt>Zarchiwizowano</dt>
                <dd className="text-text-secondary tabular-nums">{formatDateTime(project.archivedAt)}</dd>
              </div>
            ) : null}
          </dl>
        </Card>
      </div>

      {/* Okno dodawania / edycji kamienia milowego */}
      <MilestoneFormDialog
        projectId={project.id}
        state={milestoneDialogState}
        onClose={() => setMilestoneDialogState(null)}
        onSaved={handleMilestoneSaved}
        onManageDenied={onManageDenied}
      />

      {/* Potwierdzenie usunięcia kamienia milowego */}
      <ConfirmDialog
        open={milestoneToDelete !== null}
        onOpenChange={(open) => {
          if (!open) setMilestoneToDelete(null);
        }}
        title={milestoneToDelete ? `Usunąć kamień milowy „${milestoneToDelete.name}”?` : "Usunąć kamień milowy?"}
        description="Zadania przypisane do tego kamienia milowego nie zostaną usunięte, ale stracą powiązanie z kamieniem milowym."
        confirmLabel="Usuń kamień milowy"
        danger
        onConfirm={() => void handleDeleteMilestone()}
      />
    </div>
  );
}

// ── Okno kamienia milowego ───────────────────────────────────────────────────

function MilestoneFormDialog({
  projectId,
  state,
  onClose,
  onSaved,
  onManageDenied,
}: {
  readonly projectId: string;
  readonly state: { readonly mode: "create" } | { readonly mode: "edit"; readonly milestone: ProjectMilestone } | null;
  readonly onClose: () => void;
  readonly onSaved: (milestone: ProjectMilestone) => void;
  readonly onManageDenied: () => void;
}) {
  const isCreate = state?.mode === "create";
  const editingMilestone = state?.mode === "edit" ? state.milestone : undefined;

  return (
    <Dialog
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={isCreate ? "Nowy kamień milowy" : "Edytuj kamień milowy"}
      description="Kamień milowy pozwala zgrupować zadania projektu wokół konkretnego etapu i terminu."
      className="max-w-md"
    >
      {state ? (
        <MilestoneFormBody
          key={editingMilestone?.id ?? "new"}
          projectId={projectId}
          milestone={editingMilestone}
          onClose={onClose}
          onSaved={onSaved}
          onManageDenied={onManageDenied}
        />
      ) : null}
    </Dialog>
  );
}

function MilestoneFormBody({
  projectId,
  milestone,
  onClose,
  onSaved,
  onManageDenied,
}: {
  readonly projectId: string;
  readonly milestone?: ProjectMilestone;
  readonly onClose: () => void;
  readonly onSaved: (milestone: ProjectMilestone) => void;
  readonly onManageDenied: () => void;
}) {
  const { client } = useKivoTasks();
  const { toast } = useToast();

  const [name, setName] = useState(milestone?.name ?? "");
  const [description, setDescription] = useState(milestone?.description ?? "");
  const [targetDate, setTargetDate] = useState(milestone?.targetDate ?? "");
  const [fieldErrors, setFieldErrors] = useState<MilestoneFormValidationErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const companyDaysOffByDate = useCompanyDaysOffForDates([targetDate]);
  const targetDayOff = findCompanyDayOff(targetDate, companyDaysOffByDate);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const errors = validateMilestoneForm({ name, description });
    if (errors.name || errors.description) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    setSubmitError(null);
    setSubmitting(true);

    try {
      const payload = {
        name: name.trim(),
        description: description.trim().length > 0 ? description.trim() : null,
        targetDate: targetDate || null,
      };
      const saved = milestone
        ? await client.projects.updateMilestone(projectId, milestone.id, payload)
        : await client.projects.createMilestone(projectId, payload);
      onSaved(saved);
      toast({
        title: milestone ? `Zapisano kamień milowy „${saved.name}”` : `Dodano kamień milowy „${saved.name}”`,
        tone: "success",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        onManageDenied();
      }
      setSubmitError(formatApiError(error, "Nie udało się zapisać kamienia milowego."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      {submitError ? <Banner tone="danger" message={submitError} /> : null}

      <TextField
        label="Nazwa kamienia milowego"
        placeholder="Np. Odbiór budynku"
        value={name}
        maxLength={80}
        error={fieldErrors.name}
        disabled={submitting}
        onChange={(event) => {
          setName(event.target.value);
          if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }));
        }}
        required
      />

      <TextArea
        label="Opis"
        placeholder="Krótki opis zakresu lub kryteriów odbioru (opcjonalnie)."
        value={description}
        rows={3}
        maxLength={2_000}
        error={fieldErrors.description}
        disabled={submitting}
        onChange={(event) => {
          setDescription(event.target.value);
          if (fieldErrors.description) setFieldErrors((prev) => ({ ...prev, description: undefined }));
        }}
      />

      <TextField
        label="Data docelowa"
        type="date"
        value={targetDate}
        disabled={submitting}
        aria-describedby={targetDayOff ? "milestone-target-day-off-hint" : undefined}
        onChange={(event) => setTargetDate(event.target.value)}
      />

      {targetDayOff ? (
        <p id="milestone-target-day-off-hint" className="-mt-2 text-xs text-warning" role="status">
          {formatCompanyDayOffHint(targetDayOff)}
        </p>
      ) : null}

      <div className="flex justify-end gap-2 border-t border-border-secondary pt-3">
        <Button type="button" variant="secondary" disabled={submitting} onClick={onClose}>
          Anuluj
        </Button>
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting ? "Zapisywanie…" : milestone ? "Zapisz zmiany" : "Dodaj kamień milowy"}
        </Button>
      </div>
    </form>
  );
}

// ── Sekcja aktualizacji projektu ─────────────────────────────────────────────

function HealthSelector({
  value,
  onChange,
  disabled,
  ariaLabel = "Ocena kondycji projektu",
}: {
  readonly value: ProjectHealth;
  readonly onChange: (health: ProjectHealth) => void;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex flex-wrap items-center gap-1.5">
      {PROJECT_HEALTHS.map((health) => {
        const selected = health === value;
        const colorClass =
          health === "ON_TRACK"
            ? selected
              ? "border-success/50 bg-success/15 text-success"
              : "border-border-primary bg-bg-tertiary text-text-secondary hover:bg-bg-hover"
            : health === "AT_RISK"
              ? selected
                ? "border-warning/50 bg-warning/15 text-warning"
                : "border-border-primary bg-bg-tertiary text-text-secondary hover:bg-bg-hover"
              : selected
                ? "border-danger/50 bg-danger/15 text-danger"
                : "border-border-primary bg-bg-tertiary text-text-secondary hover:bg-bg-hover";
        return (
          <button
            key={health}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(health)}
            className={cn(
              "mr-press mr-no-text-shadow inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50",
              colorClass,
            )}
          >
            {PROJECT_HEALTH_LABELS[health]}
          </button>
        );
      })}
    </div>
  );
}

function ProjectUpdatesSection({
  project,
  permissions,
  onLatestUpdateChanged,
  onManageDenied,
}: {
  readonly project: ProjectDetail;
  readonly permissions: ProjectUiPermissions;
  readonly onLatestUpdateChanged: (latestUpdate: ProjectUpdate | null) => void;
  readonly onManageDenied: () => void;
}) {
  const { client } = useKivoTasks();
  const { toast } = useToast();

  const [updatesState, setUpdatesState] = useState<{
    readonly projectId: string;
    readonly items: ProjectUpdate[];
    readonly nextCursor: string | null;
    readonly error: string | null;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Nowa aktualizacja
  const [newHealth, setNewHealth] = useState<ProjectHealth>(project.latestUpdate?.health ?? "ON_TRACK");
  const [newBody, setNewBody] = useState("");
  const [posting, setPosting] = useState(false);

  // Edycja istniejącej aktualizacji
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editHealth, setEditHealth] = useState<ProjectHealth>("ON_TRACK");
  const [editBody, setEditBody] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Usuwanie aktualizacji
  const [updateToDelete, setUpdateToDelete] = useState<ProjectUpdate | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    client.projects
      .listUpdates(project.id, { limit: 10 })
      .then((result) => {
        if (cancelled) return;
        setUpdatesState({
          projectId: project.id,
          items: result.items,
          nextCursor: result.nextCursor,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setUpdatesState({
          projectId: project.id,
          items: [],
          nextCursor: null,
          error: formatApiError(error, "Nie udało się pobrać aktualizacji projektu."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [client, project.id]);

  const settled = updatesState?.projectId === project.id ? updatesState : null;
  const loading = !settled;
  const updates = settled?.items ?? [];
  const nextCursor = settled?.nextCursor ?? null;
  const loadError = settled?.error ?? null;

  const handleLoadOlder = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setActionError(null);
    try {
      const result = await client.projects.listUpdates(project.id, { limit: 10, cursor: nextCursor });
      setUpdatesState((prev) => {
        if (!prev || prev.projectId !== project.id) return prev;
        const seen = new Set(prev.items.map((item) => item.id));
        return {
          ...prev,
          items: [...prev.items, ...result.items.filter((item) => !seen.has(item.id))],
          nextCursor: result.nextCursor,
        };
      });
    } catch (error) {
      setActionError(formatApiError(error, "Nie udało się wczytać starszych aktualizacji."));
    } finally {
      setLoadingMore(false);
    }
  };

  const handlePostUpdate = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!newBody.trim() || posting) return;
    setPosting(true);
    setActionError(null);
    try {
      const created = await client.projects.createUpdate(project.id, {
        health: newHealth,
        body: newBody,
      });
      setNewBody("");
      setUpdatesState((prev) =>
        prev && prev.projectId === project.id
          ? { ...prev, items: [created, ...prev.items] }
          : { projectId: project.id, items: [created], nextCursor: null, error: null },
      );
      onLatestUpdateChanged(created);
      toast({ title: "Opublikowano aktualizację projektu", tone: "success" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        onManageDenied();
      }
      setActionError(formatApiError(error, "Nie udało się opublikować aktualizacji."));
    } finally {
      setPosting(false);
    }
  };

  const startEdit = (update: ProjectUpdate) => {
    setEditingId(update.id);
    setEditHealth(update.health);
    setEditBody(update.body);
    setActionError(null);
  };

  const handleSaveEdit = async (updateId: string) => {
    if (!editBody.trim() || savingEdit) return;
    setSavingEdit(true);
    setActionError(null);
    try {
      const updated = await client.projects.updateUpdate(project.id, updateId, {
        health: editHealth,
        body: editBody,
      });
      const nextItems = updates.map((item) => (item.id === updated.id ? updated : item));
      setUpdatesState((prev) => {
        if (!prev || prev.projectId !== project.id) return prev;
        return { ...prev, items: prev.items.map((item) => (item.id === updated.id ? updated : item)) };
      });
      if (nextItems[0]) {
        onLatestUpdateChanged(nextItems[0]);
      }
      setEditingId(null);
      toast({ title: "Zapisano aktualizację", tone: "success" });
    } catch (error) {
      setActionError(formatApiError(error, "Nie udało się zapisać zmian w aktualizacji."));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteUpdate = async () => {
    if (!updateToDelete || deleting) return;
    setDeleting(true);
    setActionError(null);
    try {
      await client.projects.deleteUpdate(project.id, updateToDelete.id);
      const remaining = updates.filter((item) => item.id !== updateToDelete.id);
      setUpdatesState((prev) => (prev && prev.projectId === project.id ? { ...prev, items: remaining } : prev));
      onLatestUpdateChanged(remaining[0] ?? null);
      setUpdateToDelete(null);
      toast({ title: "Usunięto aktualizację projektu", tone: "neutral" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        onManageDenied();
      }
      setActionError(formatApiError(error, "Nie udało się usunąć aktualizacji."));
    } finally {
      setDeleting(false);
    }
  };

  const latestHealth = updates[0]?.health ?? project.latestUpdate?.health ?? null;

  return (
    <section aria-labelledby="project-updates-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquarePlus className="size-4 text-text-tertiary" aria-hidden />
          <h2 id="project-updates-heading" className="text-sm font-semibold text-text-primary">
            Aktualizacje
          </h2>
          {latestHealth ? <ProjectHealthBadge health={latestHealth} /> : null}
        </div>
      </div>

      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}
      {loadError ? <Banner tone="danger" message={loadError} /> : null}

      {/* Formularz nowej aktualizacji */}
      {permissions.canPostUpdate ? (
        <form
          onSubmit={(event) => void handlePostUpdate(event)}
          className="flex flex-col gap-3 rounded-card border border-border-primary bg-bg-secondary/50 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-secondary">Nowa aktualizacja</span>
            <HealthSelector value={newHealth} onChange={setNewHealth} disabled={posting} />
          </div>

          <MarkdownField
            ariaLabel="Treść aktualizacji projektu"
            placeholder="Opisz bieżący stan prac, postępy i ewentualne ryzyka (obsługiwany Markdown)…"
            value={newBody}
            onChange={setNewBody}
            rows={3}
            disabled={posting}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                void handlePostUpdate();
              }
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-text-tertiary">Naciśnij ⌘+Enter lub Ctrl+Enter, aby opublikować.</span>
            <Button type="submit" variant="primary" size="sm" disabled={posting || !newBody.trim()}>
              {posting ? "Publikowanie…" : "Opublikuj aktualizację"}
            </Button>
          </div>
        </form>
      ) : null}

      {/* Strumień aktualizacji */}
      {loading ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie aktualizacji projektu">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : updates.length === 0 ? (
        <p className="text-sm text-text-tertiary">Brak aktualizacji w tym projekcie.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {updates.map((update) => {
            const isEditing = editingId === update.id;
            const canEdit = permissions.canEditUpdate(update.author.accountId);
            const canDelete = permissions.canDeleteUpdate(update.author.accountId);

            return (
              <article
                key={update.id}
                className="flex flex-col gap-3 rounded-card border border-border-primary bg-bg-secondary/45 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <ProjectHealthBadge health={update.health} />
                    <div className="flex items-center gap-1.5 text-xs">
                      <Avatar name={update.author.name} seed={update.author.accountId} size="sm" />
                      <span className="font-medium text-text-primary">{update.author.name}</span>
                    </div>
                    <time dateTime={update.createdAt} className="text-xs text-text-tertiary tabular-nums">
                      {formatDateTime(update.createdAt)}
                    </time>
                    {update.editedAt ? <span className="text-xs text-text-tertiary">(edytowano)</span> : null}
                  </div>

                  {!isEditing && (canEdit || canDelete) ? (
                    <div className="flex items-center gap-1">
                      {canEdit ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          aria-label="Edytuj aktualizację"
                          title="Edytuj aktualizację"
                          onClick={() => startEdit(update)}
                        >
                          <Pencil aria-hidden />
                        </Button>
                      ) : null}
                      {canDelete ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          aria-label="Usuń aktualizację"
                          title="Usuń aktualizację"
                          className="text-danger hover:text-danger"
                          onClick={() => setUpdateToDelete(update)}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {isEditing ? (
                  <div className="flex flex-col gap-3">
                    <HealthSelector
                      value={editHealth}
                      onChange={setEditHealth}
                      disabled={savingEdit}
                      ariaLabel="Zmień ocenę kondycji"
                    />
                    <MarkdownField
                      ariaLabel="Edycja treści aktualizacji"
                      value={editBody}
                      onChange={setEditBody}
                      rows={4}
                      disabled={savingEdit}
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={savingEdit}
                        onClick={() => setEditingId(null)}
                      >
                        Anuluj
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={savingEdit || !editBody.trim()}
                        onClick={() => void handleSaveEdit(update.id)}
                      >
                        {savingEdit ? "Zapisywanie…" : "Zapisz"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <MarkdownContent body={update.body} />
                )}
              </article>
            );
          })}

          {nextCursor ? (
            <div className="flex justify-center pt-1">
              <Button variant="secondary" size="sm" disabled={loadingMore} onClick={() => void handleLoadOlder()}>
                {loadingMore ? "Wczytywanie…" : "Pokaż starsze"}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={updateToDelete !== null}
        onOpenChange={(open) => {
          if (!open) setUpdateToDelete(null);
        }}
        title="Usunąć aktualizację projektu?"
        description="Aktualizacja zniknie ze strumienia projektu."
        confirmLabel="Usuń aktualizację"
        danger
        onConfirm={() => void handleDeleteUpdate()}
      />
    </section>
  );
}
