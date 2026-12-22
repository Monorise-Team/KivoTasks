"use client";

import {
  ApiError,
  type Cycle,
  type IntakeTeam,
  type IssueDetail,
  type IssueTemplate,
  type Label,
  type ProjectMilestone,
  type ProjectSummary,
  type TeamMember,
  type WorkflowState,
} from "@kivotasks/client";
import { Banner, Button, Checkbox, Dialog, Select, TextArea, TextField, cn, useToast } from "@monorise-team/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { formatCycleOptionLabel } from "../cycle-ui";
import {
  CREATE_ISSUE_SUBTASKS_DUE_DATE_HINT,
  CREATE_ISSUE_SUBTASKS_OUTSIDER_HINT,
  PREVIEW_SUBTASKS_LIMIT,
  applyIssueTemplate,
  formatCreatedIssueToastTitle,
  formatRemainingSubtasksLabel,
  formatSkippedTemplateFieldsNote,
  formatSubtaskDueOffsetText,
  formatTemplateSubtaskAssigneePreview,
  getCreateIssueSubtasksHints,
  parseEstimateInput,
  sortIssueTemplates,
} from "../issue-template-ui";
import {
  LINEAR_PRIORITY_OPTIONS,
  findCompanyDayOff,
  formatCompanyDayOffHint,
  formatMemberOptionLabel,
  formatPriorityLabel,
  getColorTokenStyle,
  resolveDefaultWorkflowStateId,
} from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks, type CreateIssueDefaults } from "../KivoTasksContext";
import { filterAssignableProjectsForTeam, resolveProjectSelectionChange, sortProjectMilestones } from "../project-ui";
import { ColorDot, MemberAbsenceBadge } from "./IssueBadges";

export interface CreateIssueDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaults: CreateIssueDefaults;
  onCreated?: (issue: IssueDetail) => void;
}

export function CreateIssueDialog({ open, onOpenChange, defaults, onCreated }: CreateIssueDialogProps) {
  const { teams, canCreateTeam } = useKivoTasks();

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Nowe zadanie"
      description={
        teams.length === 0
          ? "Aby tworzyć zadania, najpierw potrzebny jest zespół KivoTasks."
          : "Wypełnij podstawowe informacje o zadaniu. Numer zadania zostanie przydzielony automatycznie."
      }
      className="max-w-xl"
    >
      {!open ? null : teams.length === 0 ? (
        <div className="flex flex-col gap-4">
          <Banner
            tone="warning"
            message="Nie masz jeszcze dostępu do żadnego zespołu. Zespół tworzy się z jednostki organizacyjnej firmy."
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Zamknij
            </Button>
            {canCreateTeam ? (
              <Button asChild variant="primary" onClick={() => onOpenChange(false)}>
                <Link href={APP_PATHS.teams}>Przejdź do zespołów</Link>
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <CreateIssueForm defaults={defaults} onOpenChange={onOpenChange} onCreated={onCreated} />
      )}
    </Dialog>
  );
}

interface TeamMetaState {
  readonly teamId: string;
  readonly states: readonly WorkflowState[];
  readonly labels: readonly Label[];
  readonly members: readonly TeamMember[];
  readonly error: string | null;
}

function CreateIssueForm({
  defaults,
  onOpenChange,
  onCreated,
}: {
  defaults: CreateIssueDefaults;
  onOpenChange: (open: boolean) => void;
  onCreated?: (issue: IssueDetail) => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { client, me, teams, todayYmd, markTeamWriteDenied, bumpIssuesRevision, bumpProjectsRevision } = useKivoTasks();

  const initialTeamId = useMemo(() => {
    if (defaults.teamId && teams.some((team) => team.id === defaults.teamId)) {
      return defaults.teamId;
    }
    return teams[0]?.id ?? "";
  }, [defaults.teamId, teams]);

  const [teamId, setTeamId] = useState(initialTeamId);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [stateId, setStateId] = useState(defaults.stateId ?? "");
  const [priority, setPriority] = useState<number>(0);
  const [estimate, setEstimate] = useState("");
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [assigneeAccountId, setAssigneeAccountId] = useState("");
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState("");
  const [projectId, setProjectId] = useState(defaults.projectId ?? "");
  const [projectMilestoneId, setProjectMilestoneId] = useState(defaults.projectMilestoneId ?? "");
  const [cycleId, setCycleId] = useState(defaults.cycleId ?? "");
  const [openCyclesState, setOpenCyclesState] = useState<{
    readonly teamId: string;
    readonly cycles: readonly Cycle[];
  } | null>(null);
  const [allProjects, setAllProjects] = useState<readonly ProjectSummary[]>([]);
  const projectsPromiseRef = useRef<Promise<readonly ProjectSummary[]> | null>(null);
  const [milestonesByProjectId, setMilestonesByProjectId] = useState<ReadonlyMap<string, readonly ProjectMilestone[]>>(
    () => new Map(),
  );
  const companyDaysOffByDate = useCompanyDaysOffForDates([dueDate]);
  const dueDateDayOff = findCompanyDayOff(dueDate, companyDaysOffByDate);
  const [openAfterCreate, setOpenAfterCreate] = useState(false);

  const [meta, setMeta] = useState<TeamMetaState | null>(null);
  const [templatesState, setTemplatesState] = useState<{
    readonly teamId: string;
    readonly templates: readonly IssueTemplate[];
  } | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState(defaults.templateId ?? "");
  const [createTemplateSubtasks, setCreateTemplateSubtasks] = useState(true);
  const [templateNotice, setTemplateNotice] = useState<string | null>(null);
  const appliedDefaultTemplateRef = useRef(false);
  const [intakeTeams, setIntakeTeams] = useState<readonly IntakeTeam[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // Zespoły z włączonym triage, do których można zgłosić sprawę spoza zespołu (ADR-0108)
  const allowIntake = !defaults.parentId;
  useEffect(() => {
    if (!allowIntake) return;
    let cancelled = false;
    client.teams
      .intake()
      .then((res) => {
        if (cancelled) return;
        setIntakeTeams(res.teams);
      })
      .catch(() => {
        // Lista zespołów przyjmujących zgłoszenia jest dodatkiem; błąd jej nie pokazuje
      });
    return () => {
      cancelled = true;
    };
  }, [client, allowIntake]);

  const intakeOnlyTeams = useMemo(
    () => intakeTeams.filter((intakeTeam) => !teams.some((team) => team.id === intakeTeam.id)),
    [intakeTeams, teams],
  );
  const intakeTeam = intakeOnlyTeams.find((item) => item.id === teamId) ?? null;
  const isIntake = intakeTeam !== null;

  useEffect(() => {
    let cancelled = false;
    const promise = client.projects
      .list({ includeArchived: false })
      .then((res) => {
        if (!cancelled) setAllProjects(res.projects);
        return res.projects;
      })
      .catch(() => [] as readonly ProjectSummary[]);
    projectsPromiseRef.current = promise;
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    if (!teamId || isIntake) return;
    let cancelled = false;

    const projectsPromise = projectsPromiseRef.current ?? Promise.resolve(allProjects);

    Promise.all([
      Promise.all([client.states.list(teamId), client.labels.list(teamId), client.teams.members(teamId)]),
      client.issueTemplates.list(teamId).catch(() => ({ templates: [] as IssueTemplate[] })),
      projectsPromise,
    ])
      .then(([[statesRes, labelsRes, membersRes], templatesRes, loadedProjects]) => {
        if (cancelled) return;
        const sortedTemplates = sortIssueTemplates(templatesRes.templates);
        setMeta({
          teamId,
          states: statesRes.states,
          labels: labelsRes.labels,
          members: membersRes.members,
          error: null,
        });
        setTemplatesState({ teamId, templates: sortedTemplates });

        if (defaults.templateId && !appliedDefaultTemplateRef.current) {
          appliedDefaultTemplateRef.current = true;
          const matched = sortedTemplates.find((item) => item.id === defaults.templateId);
          if (matched) {
            const applied = applyIssueTemplate(matched, {
              states: statesRes.states,
              labels: labelsRes.labels,
              members: membersRes.members,
              projects: filterAssignableProjectsForTeam(loadedProjects, teamId),
            });
            setSelectedTemplateId(matched.id);
            setCreateTemplateSubtasks(true);
            setTitle(applied.values.title);
            setDescription(applied.values.description);
            setStateId(applied.values.stateId);
            setPriority(applied.values.priority);
            setEstimate(applied.values.estimate);
            setAssigneeAccountId(applied.values.assigneeAccountId);
            setProjectId(applied.values.projectId);
            setProjectMilestoneId("");
            setSelectedLabelIds([...applied.values.labelIds]);
            setTitleError(null);
            setEstimateError(null);
            setTemplateNotice(formatSkippedTemplateFieldsNote(applied.skipped));
            return;
          }
          setSelectedTemplateId("");
        }

        setStateId((prev) => {
          if (prev && statesRes.states.some((item) => item.id === prev)) return prev;
          return resolveDefaultWorkflowStateId(statesRes.states) ?? "";
        });
        setSelectedLabelIds((prev) => prev.filter((id) => labelsRes.labels.some((label) => label.id === id)));
        setAssigneeAccountId((prev) => {
          if (prev && membersRes.members.some((member) => member.accountId === prev)) return prev;
          if (defaults.defaultAssignToMe && membersRes.members.some((member) => member.accountId === me.account.id)) {
            return me.account.id;
          }
          return "";
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setMeta({
          teamId,
          states: [],
          labels: [],
          members: [],
          error: formatApiError(error, "Nie udało się wczytać statusów, etykiet i członków zespołu."),
        });
        setTemplatesState({ teamId, templates: [] });
      });

    return () => {
      cancelled = true;
    };
    // `allProjects` jest czytane jedynie awaryjnie, gdy brak aktywnej obietnicy projektów
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamId, isIntake, client, defaults.defaultAssignToMe, defaults.templateId, me.account.id]);

  const currentMeta = meta?.teamId === teamId ? meta : null;
  const metaLoading = Boolean(teamId) && !isIntake && !currentMeta;
  const states = useMemo(() => currentMeta?.states ?? [], [currentMeta]);
  const labels = useMemo(() => currentMeta?.labels ?? [], [currentMeta]);
  const members = useMemo(() => currentMeta?.members ?? [], [currentMeta]);
  const metaError = isIntake ? null : (currentMeta?.error ?? null);
  const selectedAssignee = assigneeAccountId
    ? (members.find((member) => member.accountId === assigneeAccountId) ?? null)
    : null;

  const toggleLabel = (labelId: string) => {
    setSelectedLabelIds((prev) => (prev.includes(labelId) ? prev.filter((id) => id !== labelId) : [...prev, labelId]));
  };

  const assignableProjects = useMemo(() => filterAssignableProjectsForTeam(allProjects, teamId), [allProjects, teamId]);
  const teamTemplates = useMemo(
    () => (templatesState?.teamId === teamId ? templatesState.templates : []),
    [templatesState, teamId],
  );
  const selectedTemplate = useMemo(
    () => (selectedTemplateId ? (teamTemplates.find((item) => item.id === selectedTemplateId) ?? null) : null),
    [teamTemplates, selectedTemplateId],
  );
  const selectedTemplateSubtasks = useMemo(() => selectedTemplate?.subtasks ?? [], [selectedTemplate]);
  const memberAccountIds = useMemo(() => new Set(members.map((member) => member.accountId)), [members]);
  const subtasksHints = useMemo(
    () => getCreateIssueSubtasksHints(selectedTemplateSubtasks, { dueDate, memberAccountIds }),
    [selectedTemplateSubtasks, dueDate, memberAccountIds],
  );
  const previewSubtasks = useMemo(
    () => selectedTemplateSubtasks.slice(0, PREVIEW_SUBTASKS_LIMIT),
    [selectedTemplateSubtasks],
  );
  const remainingSubtasksCount = Math.max(0, selectedTemplateSubtasks.length - PREVIEW_SUBTASKS_LIMIT);

  const applyTemplate = useCallback(
    (template: IssueTemplate) => {
      const result = applyIssueTemplate(template, {
        states,
        labels,
        members,
        projects: assignableProjects,
      });
      setTitle(result.values.title);
      setDescription(result.values.description);
      setStateId(result.values.stateId);
      setPriority(result.values.priority);
      setEstimate(result.values.estimate);
      setAssigneeAccountId(result.values.assigneeAccountId);
      setProjectId(result.values.projectId);
      setProjectMilestoneId("");
      setSelectedLabelIds([...result.values.labelIds]);
      setTitleError(null);
      setEstimateError(null);
      setTemplateNotice(formatSkippedTemplateFieldsNote(result.skipped));
    },
    [states, labels, members, assignableProjects],
  );

  // Otwarte cykle wybranego zespołu (pole „Cykl” tylko przy włączonych cyklach)
  const cyclesEnabled = teams.find((team) => team.id === teamId)?.cyclesEnabled ?? false;
  useEffect(() => {
    if (!teamId || !cyclesEnabled) return;
    let cancelled = false;
    client.cycles
      .list(teamId, { status: "active" })
      .then((res) => {
        if (cancelled) return;
        setOpenCyclesState({ teamId, cycles: res.items });
      })
      .catch(() => {
        if (cancelled) return;
        setOpenCyclesState({ teamId, cycles: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [client, teamId, cyclesEnabled]);
  const openCycles = openCyclesState?.teamId === teamId ? openCyclesState.cycles : [];
  const cyclesLoading = cyclesEnabled && openCyclesState?.teamId !== teamId;

  useEffect(() => {
    if (!projectId || milestonesByProjectId.has(projectId)) return;
    let cancelled = false;
    client.projects
      .get(projectId)
      .then((detail) => {
        if (cancelled) return;
        setMilestonesByProjectId((prev) => {
          const next = new Map(prev);
          next.set(projectId, sortProjectMilestones(detail.milestones));
          return next;
        });
      })
      .catch(() => {
        if (cancelled) return;
        setMilestonesByProjectId((prev) => {
          const next = new Map(prev);
          next.set(projectId, []);
          return next;
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, projectId, milestonesByProjectId]);

  const activeProjectMilestones = useMemo(
    () => (projectId ? (milestonesByProjectId.get(projectId) ?? []) : []),
    [projectId, milestonesByProjectId],
  );
  const milestonesLoading = Boolean(projectId) && !milestonesByProjectId.has(projectId);

  const handleTeamChange = (nextTeamId: string) => {
    setTeamId(nextTeamId);
    setStateId("");
    setAssigneeAccountId("");
    setSelectedLabelIds([]);
    setCycleId("");
    setSelectedTemplateId("");
    setCreateTemplateSubtasks(true);
    setTemplateNotice(null);
    appliedDefaultTemplateRef.current = true;
    if (projectId) {
      const nextAssignable = filterAssignableProjectsForTeam(allProjects, nextTeamId);
      if (!nextAssignable.some((project) => project.id === projectId)) {
        setProjectId("");
        setProjectMilestoneId("");
      }
    }
    setSubmitError(null);
  };

  const handleTemplateChange = (nextTemplateId: string) => {
    setSelectedTemplateId(nextTemplateId);
    setCreateTemplateSubtasks(true);
    setSubmitError(null);
    if (!nextTemplateId) {
      setTemplateNotice(null);
      return;
    }
    const template = teamTemplates.find((item) => item.id === nextTemplateId);
    if (template) {
      applyTemplate(template);
    }
  };

  const handleProjectChange = (nextProjectId: string) => {
    const resolved = resolveProjectSelectionChange(
      projectId || null,
      nextProjectId || null,
      projectMilestoneId || null,
    );
    setProjectId(resolved.projectId ?? "");
    setProjectMilestoneId(resolved.projectMilestoneId ?? "");
    setSubmitError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setTitleError("Podaj tytuł zadania.");
      titleInputRef.current?.focus();
      return;
    }
    if (trimmedTitle.length > 255) {
      setTitleError("Tytuł zadania może mieć najwyżej 255 znaków.");
      return;
    }
    if (!teamId) {
      setSubmitError("Wybierz zespół, do którego należy zadanie.");
      return;
    }

    const parsedEstimate = isIntake ? { valid: true as const, value: null } : parseEstimateInput(estimate);
    if (!parsedEstimate.valid) {
      setEstimateError(parsedEstimate.error);
      return;
    }

    setTitleError(null);
    setEstimateError(null);
    setSubmitError(null);
    setSubmitting(true);

    if (intakeTeam) {
      try {
        // Zgłoszenie spoza zespołu: tylko tytuł, opis i priorytet; resztę ustawia zespół przy przyjęciu
        const created = await client.issues.create({
          teamId,
          title: trimmedTitle,
          description: description.trim().length > 0 ? description : null,
          priority,
        });
        bumpIssuesRevision();
        onCreated?.(created);
        onOpenChange(false);
        toast({
          title: `Wysłano zgłoszenie ${created.identifier}`,
          description: `Zespół ${intakeTeam.key} zobaczy je w kolejce triage.`,
          tone: "success",
          action: {
            label: "Otwórz",
            onClick: () => router.push(APP_PATHS.issueDetail(created.identifier)),
          },
        });
        if (openAfterCreate) router.push(APP_PATHS.issueDetail(created.identifier));
      } catch (error) {
        setSubmitError(formatApiError(error, "Nie udało się wysłać zgłoszenia."));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    try {
      const created = await client.issues.create({
        teamId,
        title: trimmedTitle,
        description: description.trim().length > 0 ? description : null,
        stateId: stateId || undefined,
        priority,
        estimate: parsedEstimate.value,
        assigneeAccountId: assigneeAccountId || null,
        labelIds: selectedLabelIds,
        dueDate: dueDate || null,
        parentId: defaults.parentId ?? null,
        projectId: projectId || null,
        projectMilestoneId: projectId && projectMilestoneId ? projectMilestoneId : null,
        ...(cyclesEnabled && cycleId ? { cycleId } : {}),
        ...(selectedTemplate && selectedTemplate.subtasks.length > 0 && createTemplateSubtasks
          ? { subtasksTemplateId: selectedTemplate.id }
          : {}),
      });

      bumpIssuesRevision();
      if (projectId) bumpProjectsRevision();
      onCreated?.(created);
      onOpenChange(false);

      const toastTitle = formatCreatedIssueToastTitle(created.identifier, created.children.length);
      if (openAfterCreate) {
        toast({
          title: toastTitle,
          description: created.title,
          tone: "success",
        });
        router.push(APP_PATHS.issueDetail(created.identifier));
      } else {
        toast({
          title: toastTitle,
          description: created.title,
          tone: "success",
          action: {
            label: "Otwórz",
            onClick: () => router.push(APP_PATHS.issueDetail(created.identifier)),
          },
        });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
        markTeamWriteDenied(teamId);
      }
      setSubmitError(formatApiError(error, "Nie udało się utworzyć zadania."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      {submitError ? <Banner tone="danger" message={submitError} /> : null}
      {metaError ? <Banner tone="warning" message={metaError} /> : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Zespół"
          value={teamId}
          disabled={submitting || Boolean(defaults.parentId)}
          onChange={(event) => handleTeamChange(event.target.value)}
        >
          {intakeOnlyTeams.length > 0 ? (
            <>
              <optgroup label="Twoje zespoły">
                {teams.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.key} · {team.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Zgłoś do zespołu">
                {intakeOnlyTeams.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.key} · {team.name}
                  </option>
                ))}
              </optgroup>
            </>
          ) : (
            teams.map((team) => (
              <option key={team.id} value={team.id}>
                {team.key} · {team.name}
              </option>
            ))
          )}
        </Select>

        {isIntake ? null : (
          <Select
            label="Status"
            value={stateId}
            disabled={submitting || metaLoading || states.length === 0}
            onChange={(event) => setStateId(event.target.value)}
          >
            {states.length === 0 ? <option value="">Domyślny status zespołu</option> : null}
            {states.map((state) => (
              <option key={state.id} value={state.id}>
                {state.name}
              </option>
            ))}
          </Select>
        )}
      </div>

      {intakeTeam ? (
        <Banner
          tone="accent"
          message={`Zgłoszenie trafi do kolejki triage zespołu ${intakeTeam.key}. Zespół zdecyduje, czy przyjmie je do pracy. Zobaczysz tylko swoje zgłoszenie, jego komentarze i historię.`}
        />
      ) : null}

      {!isIntake && teamTemplates.length > 0 ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <Select
              label="Szablon"
              value={selectedTemplateId}
              disabled={submitting || metaLoading}
              onChange={(event) => handleTemplateChange(event.target.value)}
            >
              <option value="">Bez szablonu</option>
              {teamTemplates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </Select>
            {templateNotice ? (
              <p className="text-xs text-warning" role="status">
                {templateNotice}
              </p>
            ) : null}
          </div>

          {selectedTemplate && selectedTemplateSubtasks.length > 0 ? (
            <div className="flex flex-col gap-2">
              <Checkbox
                label={`Utwórz podzadania (${selectedTemplateSubtasks.length})`}
                checked={createTemplateSubtasks}
                disabled={submitting || metaLoading}
                onCheckedChange={(checked) => setCreateTemplateSubtasks(checked === true)}
              />

              {createTemplateSubtasks ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-col gap-1 rounded-row border border-border-primary bg-bg-secondary/60 px-3 py-2">
                    <ul className="flex flex-col gap-1.5">
                      {previewSubtasks.map((subtask) => {
                        const assigneeText = formatTemplateSubtaskAssigneePreview(subtask, members);
                        const dueText = formatSubtaskDueOffsetText(subtask.dueOffsetDays);
                        return (
                          <li
                            key={subtask.id}
                            className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs"
                          >
                            <span className="min-w-0 font-medium text-text-primary">{subtask.title}</span>
                            {assigneeText || dueText ? (
                              <span className="shrink-0 text-text-secondary">
                                {assigneeText && dueText ? `${assigneeText} · ${dueText}` : (assigneeText ?? dueText)}
                              </span>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                    {remainingSubtasksCount > 0 ? (
                      <p className="pt-0.5 text-xs text-text-secondary">
                        {formatRemainingSubtasksLabel(remainingSubtasksCount)}
                      </p>
                    ) : null}
                  </div>

                  {subtasksHints.needsDueDate ? (
                    <p className="text-xs text-text-secondary" role="status">
                      {CREATE_ISSUE_SUBTASKS_DUE_DATE_HINT}
                    </p>
                  ) : null}
                  {subtasksHints.hasOutOfTeamAssignee ? (
                    <p className="text-xs text-warning" role="status">
                      {CREATE_ISSUE_SUBTASKS_OUTSIDER_HINT}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <TextField
        ref={titleInputRef}
        label="Tytuł"
        placeholder="Np. Poprawić eksport zestawienia do CSV"
        value={title}
        maxLength={255}
        error={titleError}
        disabled={submitting}
        onChange={(event) => {
          setTitle(event.target.value);
          if (titleError) setTitleError(null);
        }}
        required
      />

      <TextArea
        label="Opis"
        placeholder="Dodaj kontekst, kroki odtworzenia lub kryteria odbioru (opcjonalnie)."
        value={description}
        rows={4}
        maxLength={50_000}
        disabled={submitting}
        onChange={(event) => setDescription(event.target.value)}
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Priorytet"
          value={String(priority)}
          disabled={submitting}
          onChange={(event) => setPriority(Number(event.target.value))}
        >
          {LINEAR_PRIORITY_OPTIONS.map((value) => (
            <option key={value} value={String(value)}>
              {formatPriorityLabel(value)}
            </option>
          ))}
        </Select>

        {isIntake ? null : (
          <div className="flex flex-col gap-1.5">
            <Select
              label="Osoba przypisana"
              value={assigneeAccountId}
              disabled={submitting || metaLoading}
              onChange={(event) => setAssigneeAccountId(event.target.value)}
            >
              <option value="">Nieprzypisane</option>
              {members.map((member) => (
                <option key={member.accountId} value={member.accountId}>
                  {formatMemberOptionLabel(member)}
                </option>
              ))}
            </Select>
            {selectedAssignee?.absence ? (
              <div>
                <MemberAbsenceBadge absence={selectedAssignee.absence} />
              </div>
            ) : null}
          </div>
        )}
      </div>

      {isIntake ? null : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="Termin"
              type="date"
              value={dueDate}
              disabled={submitting}
              aria-describedby={dueDateDayOff ? "create-issue-due-date-day-off-hint" : undefined}
              onChange={(event) => setDueDate(event.target.value)}
            />

            <TextField
              label="Szacunek"
              type="number"
              min={0}
              max={100}
              step={1}
              placeholder="Brak"
              value={estimate}
              error={estimateError}
              disabled={submitting}
              onChange={(event) => {
                setEstimate(event.target.value);
                if (estimateError) setEstimateError(null);
              }}
            />
          </div>

          {dueDateDayOff ? (
            <p id="create-issue-due-date-day-off-hint" className="-mt-2 text-xs text-warning" role="status">
              {formatCompanyDayOffHint(dueDateDayOff)}
            </p>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Projekt"
              value={projectId}
              disabled={submitting || assignableProjects.length === 0}
              onChange={(event) => handleProjectChange(event.target.value)}
            >
              <option value="">{assignableProjects.length === 0 ? "Brak projektów zespołu" : "Brak projektu"}</option>
              {assignableProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </Select>

            <Select
              label="Kamień milowy"
              value={projectMilestoneId}
              disabled={submitting || !projectId || milestonesLoading || activeProjectMilestones.length === 0}
              onChange={(event) => setProjectMilestoneId(event.target.value)}
            >
              <option value="">
                {!projectId
                  ? "Najpierw wybierz projekt"
                  : milestonesLoading
                    ? "Wczytywanie kamieni…"
                    : activeProjectMilestones.length === 0
                      ? "Brak kamieni milowych"
                      : "Bez kamienia"}
              </option>
              {activeProjectMilestones.map((milestone) => (
                <option key={milestone.id} value={milestone.id}>
                  {milestone.name}
                </option>
              ))}
            </Select>
          </div>

          {cyclesEnabled ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label="Cykl"
                value={cycleId}
                disabled={submitting || cyclesLoading}
                onChange={(event) => {
                  setCycleId(event.target.value);
                  setSubmitError(null);
                }}
              >
                <option value="">{cyclesLoading ? "Wczytywanie cykli…" : "Bez cyklu"}</option>
                {cyclesLoading && cycleId ? <option value={cycleId}>Wybrany cykl</option> : null}
                {openCycles.map((cycle) => (
                  <option key={cycle.id} value={cycle.id}>
                    {formatCycleOptionLabel(cycle, todayYmd)}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}

          {labels.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm text-text-secondary">Etykiety</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Etykiety zadania">
                {labels.map((label) => {
                  const active = selectedLabelIds.includes(label.id);
                  const style = getColorTokenStyle(label.color);
                  return (
                    <button
                      key={label.id}
                      type="button"
                      aria-pressed={active}
                      disabled={submitting}
                      onClick={() => toggleLabel(label.id)}
                      className={cn(
                        "mr-press mr-no-text-shadow inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                        active
                          ? style.badge
                          : "border-border-primary bg-bg-tertiary text-text-secondary hover:bg-bg-hover hover:text-text-primary",
                      )}
                    >
                      <ColorDot color={label.color} className="size-2" />
                      <span>{label.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-secondary pt-3">
        <Checkbox
          label="Otwórz zadanie po utworzeniu"
          checked={openAfterCreate}
          disabled={submitting}
          onCheckedChange={(checked) => setOpenAfterCreate(checked === true)}
        />

        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
            Anuluj
          </Button>
          <Button type="submit" variant="primary" disabled={submitting || metaLoading}>
            {isIntake
              ? submitting
                ? "Wysyłanie…"
                : "Wyślij zgłoszenie"
              : submitting
                ? "Tworzenie…"
                : "Utwórz zadanie"}
          </Button>
        </div>
      </div>
    </form>
  );
}
