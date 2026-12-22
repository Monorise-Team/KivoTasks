"use client";

import {
  ApiError,
  type IssueTemplate,
  type Label,
  type ProjectSummary,
  type Team,
  type TeamMember,
  type WorkflowState,
} from "@kivotasks/client";
import { ISSUE_TEMPLATES_PER_TEAM_LIMIT } from "@kivotasks/contracts";
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Select,
  SettingSection,
  Skeleton,
  TextField,
  cn,
  useToast,
} from "@monorise-team/ui";
import { FileText, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { formatApiError } from "../app-views";
import {
  formatSubtaskCount,
  mapApiSubtaskErrors,
  parseEstimateInput,
  sortIssueTemplates,
  templateSubtasksToFormRows,
  validateAndBuildTemplateSubtasks,
  type TemplateSubtaskFieldName,
  type TemplateSubtaskFormRow,
  type TemplateSubtaskRowErrors,
} from "../issue-template-ui";
import { LINEAR_PRIORITY_OPTIONS, formatMemberOptionLabel, formatPriorityLabel, getColorTokenStyle } from "../issue-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { filterAssignableProjectsForTeam } from "../project-ui";
import { ColorDot, LabelPill, PriorityIcon, ProjectBadge, StateIcon } from "./IssueBadges";
import { MarkdownField } from "./MarkdownField";
import { TemplateSubtasksEditor, type TemplateSubtasksFocusRequest } from "./TemplateSubtasksEditor";

interface TemplateFormState {
  readonly name: string;
  readonly description: string;
  readonly title: string;
  readonly issueDescription: string;
  readonly stateId: string;
  readonly priority: number;
  readonly estimate: string;
  readonly assigneeAccountId: string;
  readonly projectId: string;
  readonly labelIds: string[];
  readonly subtasks: TemplateSubtaskFormRow[];
}

function emptyTemplateForm(): TemplateFormState {
  return {
    name: "",
    description: "",
    title: "",
    issueDescription: "",
    stateId: "",
    priority: 0,
    estimate: "",
    assigneeAccountId: "",
    projectId: "",
    labelIds: [],
    subtasks: [],
  };
}

function templateToFormState(template: IssueTemplate): TemplateFormState {
  return {
    name: template.name,
    description: template.description ?? "",
    title: template.title,
    issueDescription: template.issueDescription ?? "",
    stateId: template.state?.id ?? "",
    priority: template.priority,
    estimate: template.estimate !== null ? String(template.estimate) : "",
    assigneeAccountId: template.assigneeAccountId ?? "",
    projectId: template.project?.id ?? "",
    labelIds: template.labels.map((label) => label.id),
    subtasks: templateSubtasksToFormRows(template.subtasks),
  };
}

/**
 * Sekcja „Szablony” w ustawieniach zespołu: lista szablonów zadań zespołu
 * oraz dodawanie, edycja i usuwanie dla osób z uprawnieniem `teams.manage`.
 */
export function TeamTemplatesSettingsSection({
  team,
  states,
  labels,
  canManage,
}: {
  team: Team;
  states: readonly WorkflowState[];
  labels: readonly Label[];
  canManage: boolean;
}) {
  const { toast } = useToast();
  const { client, markTeamManageDenied } = useKivoTasks();

  const [loaded, setLoaded] = useState<{
    readonly teamId: string;
    readonly templates: IssueTemplate[];
    readonly error: string | null;
  } | null>(null);
  const [members, setMembers] = useState<readonly TeamMember[]>([]);
  const [allProjects, setAllProjects] = useState<readonly ProjectSummary[]>([]);

  const [actionError, setActionError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<IssueTemplate | null>(null);
  const [form, setForm] = useState<TemplateFormState>(emptyTemplateForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [subtaskErrorsByKey, setSubtaskErrorsByKey] = useState<Record<string, TemplateSubtaskRowErrors>>({});
  const [subtaskFocusRequest, setSubtaskFocusRequest] = useState<TemplateSubtasksFocusRequest | null>(null);
  const [saving, setSaving] = useState(false);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const estimateInputRef = useRef<HTMLInputElement>(null);
  const focusSeqRef = useRef(0);

  const [deleteTarget, setDeleteTarget] = useState<IssueTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    client.issueTemplates
      .list(team.id)
      .then((res) => {
        if (cancelled) return;
        setLoaded({ teamId: team.id, templates: sortIssueTemplates(res.templates), error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({
          teamId: team.id,
          templates: [],
          error: formatApiError(error, "Nie udało się pobrać szablonów zadań."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, team.id]);

  useEffect(() => {
    if (!canManage) return;
    let cancelled = false;
    Promise.allSettled([client.teams.members(team.id), client.projects.list({ includeArchived: false })]).then(
      ([membersRes, projectsRes]) => {
        if (cancelled) return;
        if (membersRes.status === "fulfilled") {
          setMembers(membersRes.value.members);
        }
        if (projectsRes.status === "fulfilled") {
          setAllProjects(projectsRes.value.projects);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, team.id, canManage]);

  const current = loaded?.teamId === team.id ? loaded : null;
  const loading = !current;
  const templates = current?.templates ?? [];
  const loadError = current?.error ?? null;

  const orderedStates = useMemo(
    () =>
      [...states]
        .filter((state) => state.category !== "TRIAGE")
        .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt)),
    [states],
  );
  const assignableProjects = useMemo(
    () => filterAssignableProjectsForTeam(allProjects, team.id),
    [allProjects, team.id],
  );

  const handlePermissionError = (error: unknown) => {
    if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
      markTeamManageDenied(team.id);
    }
  };

  const openCreateDialog = () => {
    setEditingTemplate(null);
    setForm(emptyTemplateForm());
    setFormError(null);
    setNameError(null);
    setEstimateError(null);
    setSubtaskErrorsByKey({});
    setSubtaskFocusRequest(null);
    setDialogOpen(true);
  };

  const openEditDialog = (template: IssueTemplate) => {
    setEditingTemplate(template);
    setForm(templateToFormState(template));
    setFormError(null);
    setNameError(null);
    setEstimateError(null);
    setSubtaskErrorsByKey({});
    setSubtaskFocusRequest(null);
    setDialogOpen(true);
  };

  const requestSubtaskFocus = (clientKey: string, field: TemplateSubtaskFieldName) => {
    focusSeqRef.current += 1;
    setSubtaskFocusRequest({ clientKey, field, seq: focusSeqRef.current });
  };

  const handleSubtasksChange = (nextSubtasks: TemplateSubtaskFormRow[]) => {
    setForm((prev) => ({ ...prev, subtasks: nextSubtasks }));
    setSubtaskErrorsByKey((prev) => {
      const existingKeys = new Set(nextSubtasks.map((row) => row.clientKey));
      let changed = false;
      const next: Record<string, TemplateSubtaskRowErrors> = {};
      for (const [key, value] of Object.entries(prev)) {
        if (existingKeys.has(key)) {
          next[key] = value;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const clearSubtaskRowError = (clientKey: string, field: TemplateSubtaskFieldName) => {
    setSubtaskErrorsByKey((prev) => {
      const currentRowErrors = prev[clientKey];
      if (!currentRowErrors || !currentRowErrors[field]) return prev;
      const rest = { ...currentRowErrors };
      delete rest[field];
      const next = { ...prev };
      if (Object.keys(rest).length === 0) {
        delete next[clientKey];
      } else {
        next[clientKey] = rest;
      }
      return next;
    });
  };

  const toggleLabel = (labelId: string) => {
    setForm((prev) => ({
      ...prev,
      labelIds: prev.labelIds.includes(labelId)
        ? prev.labelIds.filter((id) => id !== labelId)
        : [...prev.labelIds, labelId],
    }));
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = form.name.trim();
    const nameInvalid = !trimmedName || trimmedName.length > 80;
    const parsedEstimate = parseEstimateInput(form.estimate);
    const validatedSubtasks = validateAndBuildTemplateSubtasks(form.subtasks);

    setNameError(nameInvalid ? "Nazwa szablonu musi mieć od 1 do 80 znaków." : null);
    setEstimateError(parsedEstimate.valid ? null : parsedEstimate.error);
    setSubtaskErrorsByKey(validatedSubtasks.valid ? {} : validatedSubtasks.errorsByKey);

    if (nameInvalid) {
      nameInputRef.current?.focus();
      return;
    }
    if (!parsedEstimate.valid) {
      estimateInputRef.current?.focus();
      return;
    }
    if (!validatedSubtasks.valid) {
      if (validatedSubtasks.errorsByKey[validatedSubtasks.firstError.clientKey]?.description) {
        setForm((prev) => ({
          ...prev,
          subtasks: prev.subtasks.map((row) =>
            validatedSubtasks.errorsByKey[row.clientKey]?.description ? { ...row, showDescription: true } : row,
          ),
        }));
      }
      requestSubtaskFocus(validatedSubtasks.firstError.clientKey, validatedSubtasks.firstError.field);
      return;
    }

    setFormError(null);
    setSaving(true);

    const trimmedDescription = form.description.trim();
    const issueDescription = form.issueDescription.trim().length > 0 ? form.issueDescription : null;
    const validLabelIds = form.labelIds.filter((id) => labels.some((label) => label.id === id));

    try {
      if (editingTemplate) {
        const updated = await client.issueTemplates.update(team.id, editingTemplate.id, {
          name: trimmedName,
          description: trimmedDescription || null,
          title: form.title,
          issueDescription,
          stateId: form.stateId || null,
          priority: form.priority,
          estimate: parsedEstimate.value,
          assigneeAccountId: form.assigneeAccountId || null,
          projectId: form.projectId || null,
          labelIds: validLabelIds,
          subtasks: validatedSubtasks.subtasks,
        });
        setLoaded((prev) =>
          prev?.teamId === team.id
            ? {
                ...prev,
                templates: sortIssueTemplates(prev.templates.map((item) => (item.id === updated.id ? updated : item))),
              }
            : prev,
        );
        setDialogOpen(false);
        toast({ title: `Zapisano szablon „${updated.name}”`, tone: "success" });
      } else {
        const created = await client.issueTemplates.create(team.id, {
          name: trimmedName,
          description: trimmedDescription || null,
          title: form.title,
          issueDescription,
          stateId: form.stateId || null,
          priority: form.priority,
          estimate: parsedEstimate.value,
          assigneeAccountId: form.assigneeAccountId || null,
          projectId: form.projectId || null,
          labelIds: validLabelIds,
          subtasks: validatedSubtasks.subtasks,
        });
        setLoaded((prev) =>
          prev?.teamId === team.id
            ? {
                ...prev,
                templates: sortIssueTemplates([...prev.templates, created]),
              }
            : prev,
        );
        setDialogOpen(false);
        toast({ title: `Dodano szablon „${created.name}”`, tone: "success" });
      }
    } catch (error) {
      handlePermissionError(error);
      if (error instanceof ApiError && error.status === 422) {
        const mapped = mapApiSubtaskErrors(error.details, form.subtasks);
        if (mapped.firstError) {
          setSubtaskErrorsByKey(mapped.errorsByKey);
          const hasDescError = Object.values(mapped.errorsByKey).some((rowErr) => Boolean(rowErr.description));
          if (hasDescError) {
            setForm((prev) => ({
              ...prev,
              subtasks: prev.subtasks.map((row) =>
                mapped.errorsByKey[row.clientKey]?.description ? { ...row, showDescription: true } : row,
              ),
            }));
          }
          requestSubtaskFocus(mapped.firstError.clientKey, mapped.firstError.field);
          setFormError(mapped.unmatchedMessages.length > 0 ? mapped.unmatchedMessages.join(". ") : null);
          return;
        }
      }
      setFormError(
        formatApiError(error, editingTemplate ? "Nie udało się zapisać szablonu." : "Nie udało się utworzyć szablonu."),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleting(true);
    setActionError(null);
    try {
      await client.issueTemplates.delete(team.id, target.id);
      setLoaded((prev) =>
        prev?.teamId === team.id
          ? { ...prev, templates: prev.templates.filter((item) => item.id !== target.id) }
          : prev,
      );
      setDeleteTarget(null);
      toast({ title: `Usunięto szablon „${target.name}”`, tone: "success" });
    } catch (error) {
      handlePermissionError(error);
      const message = formatApiError(error, "Nie udało się usunąć szablonu.");
      setActionError(message);
      toast({ title: "Nie udało się usunąć szablonu", description: message, tone: "danger" });
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const atLimit = templates.length >= ISSUE_TEMPLATES_PER_TEAM_LIMIT;

  return (
    <>
      <SettingSection
        title="Szablony zadań"
        description="Szablony wypełniają formularz nowego zadania domyślnymi polami, np. tytułem, opisem, priorytetem i etykietami."
      >
        {loadError ? <Banner tone="danger" message={loadError} /> : null}
        {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

        {canManage && !loading && !loadError && templates.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-text-secondary tabular-nums">
              {templates.length} / {ISSUE_TEMPLATES_PER_TEAM_LIMIT} szablonów
            </span>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus aria-hidden />}
              disabled={atLimit}
              onClick={openCreateDialog}
            >
              Dodaj szablon
            </Button>
          </div>
        ) : null}

        {loading ? (
          <div className="flex flex-col gap-2" aria-busy="true">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : loadError ? null : templates.length === 0 ? (
          <EmptyState
            icon={<FileText aria-hidden />}
            title="Brak szablonów zadań"
            description={
              canManage
                ? "Dodaj pierwszy szablon, aby przyspieszyć tworzenie powtarzalnych zadań w tym zespole."
                : "Ten zespół nie ma jeszcze żadnych szablonów zadań."
            }
            action={
              canManage ? (
                <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={openCreateDialog}>
                  Dodaj szablon
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            {templates.map((template) => (
              <div
                key={template.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-row border border-border-primary bg-bg-secondary/60 px-4 py-3"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex flex-col gap-0.5">
                    <span className="truncate text-sm font-medium text-text-primary">{template.name}</span>
                    {template.description ? (
                      <span className="text-xs text-text-secondary">{template.description}</span>
                    ) : null}
                  </div>

                  {template.state ||
                  template.priority > 0 ||
                  template.estimate !== null ||
                  template.project ||
                  template.labels.length > 0 ||
                  template.subtasks.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {template.state ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                          <StateIcon category={template.state.category} color={template.state.color} />
                          <span>{template.state.name}</span>
                        </span>
                      ) : null}
                      {template.priority > 0 ? <PriorityIcon priority={template.priority} showLabel /> : null}
                      {template.estimate !== null ? <Badge tone="neutral">Szacunek: {template.estimate}</Badge> : null}
                      {template.project ? <ProjectBadge project={template.project} /> : null}
                      {template.labels.map((label) => (
                        <LabelPill key={label.id} label={label} />
                      ))}
                      {template.subtasks.length > 0 ? (
                        <Badge tone="neutral">{formatSubtaskCount(template.subtasks.length)}</Badge>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {canManage ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="xs"
                      icon={<Pencil aria-hidden />}
                      onClick={() => openEditDialog(template)}
                    >
                      Edytuj
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      icon={<Trash2 aria-hidden />}
                      onClick={() => setDeleteTarget(template)}
                    >
                      Usuń
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </SettingSection>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!saving) setDialogOpen(open);
        }}
        title={editingTemplate ? "Edytuj szablon" : "Dodaj szablon"}
        description="Ustaw domyślne pola zadania wypełniane po wybraniu tego szablonu."
        className="max-w-2xl"
      >
        <form onSubmit={(event) => void handleSave(event)} noValidate className="flex flex-col gap-4">
          {formError ? <Banner tone="danger" message={formError} onDismiss={() => setFormError(null)} /> : null}

          <TextField
            ref={nameInputRef}
            label="Nazwa szablonu"
            placeholder="Np. Zgłoszenie awarii wózka"
            value={form.name}
            maxLength={80}
            error={nameError}
            disabled={saving}
            onChange={(event) => {
              setForm((prev) => ({ ...prev, name: event.target.value }));
              if (nameError) setNameError(null);
            }}
            required
          />

          <TextField
            label="Opis szablonu"
            placeholder="Kiedy użyć tego szablonu (opcjonalnie)"
            value={form.description}
            maxLength={500}
            disabled={saving}
            onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
          />

          <TextField
            label="Tytuł zadania"
            placeholder="Np. Awaria wózka nr "
            value={form.title}
            maxLength={255}
            disabled={saving}
            onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
          />

          <MarkdownField
            label="Opis zadania"
            placeholder="Szablon opisu zadania w Markdown (opcjonalnie)…"
            value={form.issueDescription}
            rows={4}
            maxLength={50_000}
            disabled={saving}
            onChange={(value) => setForm((prev) => ({ ...prev, issueDescription: value }))}
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Status"
              value={form.stateId}
              disabled={saving}
              onChange={(event) => setForm((prev) => ({ ...prev, stateId: event.target.value }))}
            >
              <option value="">Domyślny status zespołu</option>
              {orderedStates.map((state) => (
                <option key={state.id} value={state.id}>
                  {state.name}
                </option>
              ))}
            </Select>

            <Select
              label="Priorytet"
              value={String(form.priority)}
              disabled={saving}
              onChange={(event) => setForm((prev) => ({ ...prev, priority: Number(event.target.value) }))}
            >
              {LINEAR_PRIORITY_OPTIONS.map((value) => (
                <option key={value} value={String(value)}>
                  {formatPriorityLabel(value)}
                </option>
              ))}
            </Select>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              ref={estimateInputRef}
              label="Szacunek"
              type="number"
              min={0}
              max={100}
              step={1}
              placeholder="Brak"
              value={form.estimate}
              error={estimateError}
              disabled={saving}
              onChange={(event) => {
                setForm((prev) => ({ ...prev, estimate: event.target.value }));
                if (estimateError) setEstimateError(null);
              }}
            />

            <Select
              label="Osoba przypisana"
              value={form.assigneeAccountId}
              disabled={saving}
              onChange={(event) => setForm((prev) => ({ ...prev, assigneeAccountId: event.target.value }))}
            >
              <option value="">Nieprzypisane</option>
              {members.map((member) => (
                <option key={member.accountId} value={member.accountId}>
                  {formatMemberOptionLabel(member)}
                </option>
              ))}
            </Select>
          </div>

          <Select
            label="Projekt"
            value={form.projectId}
            disabled={saving || (assignableProjects.length === 0 && !form.projectId)}
            onChange={(event) => setForm((prev) => ({ ...prev, projectId: event.target.value }))}
          >
            <option value="">{assignableProjects.length === 0 ? "Brak projektów zespołu" : "Brak projektu"}</option>
            {assignableProjects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </Select>

          {labels.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm text-text-secondary">Etykiety</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Etykiety szablonu">
                {labels.map((label) => {
                  const active = form.labelIds.includes(label.id);
                  const style = getColorTokenStyle(label.color);
                  return (
                    <button
                      key={label.id}
                      type="button"
                      aria-pressed={active}
                      disabled={saving}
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

          <TemplateSubtasksEditor
            subtasks={form.subtasks}
            members={members}
            errorsByKey={subtaskErrorsByKey}
            focusRequest={subtaskFocusRequest}
            disabled={saving}
            onChange={handleSubtasksChange}
            onClearRowError={clearSubtaskRowError}
          />

          <div className="flex justify-end gap-2 border-t border-border-secondary pt-3">
            <Button type="button" variant="secondary" disabled={saving} onClick={() => setDialogOpen(false)}>
              Anuluj
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? "Zapisywanie…" : editingTemplate ? "Zapisz zmiany" : "Dodaj szablon"}
            </Button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
        title={deleteTarget ? `Usunąć szablon „${deleteTarget.name}”?` : "Usunąć szablon?"}
        description="Szablon zostanie trwale usunięty. Utworzone wcześniej zadania nie ulegną zmianie."
        confirmLabel="Usuń szablon"
        danger
        onConfirm={() => void handleConfirmDelete()}
      />
    </>
  );
}
