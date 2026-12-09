"use client";

import {
  INITIATIVE_STATUSES,
  MAX_INITIATIVE_PROJECTS,
  type InitiativeDetail,
  type InitiativeStatus,
  type ProjectPerson,
  type ProjectSummary,
} from "@kivotasks/client";
import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  SearchField,
  Select,
  Skeleton,
  TextField,
  cn,
  useToast,
} from "@monorise-team/ui";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import {
  INITIATIVE_STATUS_LABELS,
  validateInitiativeForm,
  type InitiativeFormValidationErrors,
} from "../initiative-ui";
import { findCompanyDayOff, formatCompanyDayOffHint } from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import { formatProjectStatusLabel } from "../project-ui";
import { InitiativeOwnerPicker } from "./InitiativeOwnerPicker";
import { ColorDot } from "./IssueBadges";
import { MarkdownField } from "./MarkdownField";

export interface InitiativeFormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (initiative: InitiativeDetail) => void;
}

export function InitiativeFormDialog({ open, onOpenChange, onCreated }: InitiativeFormDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Nowa inicjatywa"
      description="Inicjatywa grupuje projekty firmy wokół jednego celu."
      className="max-w-xl"
    >
      {open ? <InitiativeFormBody onOpenChange={onOpenChange} onCreated={onCreated} /> : null}
    </Dialog>
  );
}

function InitiativeFormBody({
  onOpenChange,
  onCreated,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (initiative: InitiativeDetail) => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { client, bumpInitiativesRevision } = useKivoTasks();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<InitiativeStatus>("PLANNED");
  const [owner, setOwner] = useState<ProjectPerson | null>(null);
  const [targetDate, setTargetDate] = useState("");
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [projectSearch, setProjectSearch] = useState("");

  const [projectsState, setProjectsState] = useState<{
    readonly loaded: boolean;
    readonly projects: readonly ProjectSummary[];
    readonly error: string | null;
  }>({ loaded: false, projects: [], error: null });

  const [fieldErrors, setFieldErrors] = useState<InitiativeFormValidationErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nameInputRef = useRef<HTMLInputElement>(null);

  const companyDaysOffByDate = useCompanyDaysOffForDates([targetDate]);
  const targetDayOff = findCompanyDayOff(targetDate, companyDaysOffByDate);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      nameInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    let cancelled = false;
    client.projects
      .list()
      .then((result) => {
        if (cancelled) return;
        setProjectsState({
          loaded: true,
          projects: result.projects.filter((project) => project.archivedAt === null),
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setProjectsState({
          loaded: true,
          projects: [],
          error: formatApiError(error, "Nie udało się pobrać listy projektów."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [client]);

  const filteredProjects = useMemo(() => {
    const query = projectSearch.trim().toLowerCase();
    const sorted = [...projectsState.projects].sort((a, b) => a.name.localeCompare(b.name, "pl"));
    if (!query) return sorted;
    return sorted.filter((project) => project.name.toLowerCase().includes(query));
  }, [projectsState.projects, projectSearch]);

  const toggleProject = (projectId: string) => {
    setSelectedProjectIds((prev) => {
      if (prev.includes(projectId)) {
        return prev.filter((id) => id !== projectId);
      }
      if (prev.length >= MAX_INITIATIVE_PROJECTS) {
        return prev;
      }
      return [...prev, projectId];
    });
    setFieldErrors((prev) => ({ ...prev, projectIds: undefined }));
    setSubmitError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const errors = validateInitiativeForm({
      name,
      description,
      projectIds: selectedProjectIds,
    });
    if (errors.name || errors.description || errors.projectIds) {
      setFieldErrors(errors);
      if (errors.name) nameInputRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setSubmitError(null);
    setSubmitting(true);

    try {
      const created = await client.initiatives.create({
        name: name.trim(),
        description: description.trim().length > 0 ? description : null,
        status,
        ownerAccountId: owner ? owner.accountId : null,
        targetDate: targetDate || null,
        projectIds: selectedProjectIds,
      });
      bumpInitiativesRevision();
      onCreated?.(created);
      onOpenChange(false);
      toast({
        title: `Utworzono inicjatywę ${created.name}`,
        tone: "success",
      });
      router.push(APP_PATHS.initiativeDetail(created.id));
    } catch (error) {
      setSubmitError(formatApiError(error, "Nie udało się utworzyć inicjatywy."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      {submitError ? <Banner tone="danger" message={submitError} /> : null}

      <TextField
        ref={nameInputRef}
        label="Nazwa inicjatywy"
        placeholder="Np. Otwarcie oddziału w Gdańsku"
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

      <MarkdownField
        label="Opis"
        placeholder="Cel inicjatywy, kontekst i oczekiwane efekty (obsługiwany Markdown, opcjonalnie)."
        value={description}
        rows={4}
        maxLength={10_000}
        error={fieldErrors.description}
        disabled={submitting}
        emptyPreviewText="Brak opisu."
        onChange={(value) => {
          setDescription(value);
          if (fieldErrors.description) setFieldErrors((prev) => ({ ...prev, description: undefined }));
        }}
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Status"
          value={status}
          disabled={submitting}
          onChange={(event) => setStatus(event.target.value as InitiativeStatus)}
        >
          {INITIATIVE_STATUSES.map((item) => (
            <option key={item} value={item}>
              {INITIATIVE_STATUS_LABELS[item]}
            </option>
          ))}
        </Select>

        <div className="flex flex-col gap-1.5">
          <TextField
            label="Data docelowa"
            type="date"
            value={targetDate}
            disabled={submitting}
            aria-describedby={targetDayOff ? "initiative-form-target-day-off-hint" : undefined}
            onChange={(event) => setTargetDate(event.target.value)}
          />
          {targetDayOff ? (
            <p id="initiative-form-target-day-off-hint" className="text-xs text-warning" role="status">
              {formatCompanyDayOffHint(targetDayOff)}
            </p>
          ) : null}
        </div>
      </div>

      <InitiativeOwnerPicker value={owner} onChange={setOwner} disabled={submitting} />

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-text-secondary">Projekty</span>
          <span className="text-xs text-text-tertiary tabular-nums">
            {selectedProjectIds.length}/{MAX_INITIATIVE_PROJECTS}
          </span>
        </div>

        {projectsState.loaded && projectsState.projects.length > 5 ? (
          <SearchField
            value={projectSearch}
            placeholder="Filtruj projekty po nazwie…"
            aria-label="Filtruj listę projektów"
            disabled={submitting}
            onChange={(event) => setProjectSearch(event.target.value)}
          />
        ) : null}

        <div
          role="group"
          aria-label="Projekty w inicjatywie"
          className={cn(
            "flex max-h-48 flex-col gap-2 overflow-y-auto rounded-card border bg-bg-secondary/45 p-3",
            fieldErrors.projectIds ? "border-danger" : "border-border-primary",
          )}
        >
          {!projectsState.loaded ? (
            <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie projektów">
              <Skeleton className="h-5 w-full" />
              <Skeleton className="h-5 w-3/4" />
            </div>
          ) : projectsState.error ? (
            <p className="text-xs text-danger">{projectsState.error}</p>
          ) : projectsState.projects.length === 0 ? (
            <p className="text-xs text-text-tertiary">Brak aktywnych projektów do przypisania.</p>
          ) : filteredProjects.length === 0 ? (
            <p className="text-xs text-text-tertiary">Żaden projekt nie pasuje do filtra.</p>
          ) : (
            filteredProjects.map((project) => {
              const checked = selectedProjectIds.includes(project.id);
              const limitReached = !checked && selectedProjectIds.length >= MAX_INITIATIVE_PROJECTS;
              return (
                <div key={project.id} className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Checkbox
                      label={project.name}
                      checked={checked}
                      disabled={submitting || limitReached}
                      onCheckedChange={() => toggleProject(project.id)}
                    />
                    <ColorDot color={project.color} className="size-2" />
                  </div>
                  <span className="shrink-0 text-xs text-text-tertiary">
                    {formatProjectStatusLabel(project.status)}
                  </span>
                </div>
              );
            })
          )}
        </div>
        {fieldErrors.projectIds ? <p className="text-xs text-danger">{fieldErrors.projectIds}</p> : null}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border-secondary pt-3">
        <Button type="button" variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
          Anuluj
        </Button>
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting ? "Tworzenie…" : "Utwórz inicjatywę"}
        </Button>
      </div>
    </form>
  );
}
