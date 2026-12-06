"use client";

import {
  PROJECT_STATUSES,
  type ColorToken,
  type ProjectDetail,
  type ProjectStatus,
  type TeamMember,
  type UpdateProjectInput,
} from "@kivotasks/client";
import { Banner, Button, Checkbox, Dialog, Select, TextArea, TextField, cn, useToast } from "@monorise-team/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { findCompanyDayOff, formatCompanyDayOffHint, formatMemberOptionLabel } from "../issue-ui";
import { useCompanyDaysOffForDates, useKivoTasks } from "../KivoTasksContext";
import {
  PROJECT_STATUS_LABELS,
  mergeTeamMembers,
  validateProjectForm,
  type ProjectFormValidationErrors,
} from "../project-ui";
import { ColorPicker, MemberAbsenceBadge } from "./IssueBadges";
import { MarkdownContent } from "./MarkdownContent";

export interface ProjectFormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly mode: "create" | "edit";
  readonly project?: ProjectDetail;
  readonly canManageTeams?: boolean;
  readonly onSaved?: (project: ProjectDetail) => void;
}

export function ProjectFormDialog({
  open,
  onOpenChange,
  mode,
  project,
  canManageTeams = true,
  onSaved,
}: ProjectFormDialogProps) {
  const { teams, canCreateTeam } = useKivoTasks();
  const isCreate = mode === "create";

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={isCreate ? "Nowy projekt" : "Edytuj projekt"}
      description={
        isCreate && teams.length === 0
          ? "Aby utworzyć projekt, najpierw potrzebny jest zespół KivoTasks."
          : isCreate
            ? "Projekt może łączyć zadania jednego lub wielu zespołów firmy."
            : "Zaktualizuj podstawowe informacje o projekcie."
      }
      className="max-w-xl"
    >
      {!open ? null : isCreate && teams.length === 0 ? (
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
        <ProjectFormBody
          mode={mode}
          project={project}
          canManageTeams={canManageTeams}
          onOpenChange={onOpenChange}
          onSaved={onSaved}
        />
      )}
    </Dialog>
  );
}

function ProjectFormBody({
  mode,
  project,
  canManageTeams,
  onOpenChange,
  onSaved,
}: {
  readonly mode: "create" | "edit";
  readonly project?: ProjectDetail;
  readonly canManageTeams: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSaved?: (project: ProjectDetail) => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { client, teams, bumpProjectsRevision } = useKivoTasks();

  const isCreate = mode === "create";

  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [descriptionPreview, setDescriptionPreview] = useState(false);
  const [color, setColor] = useState<ColorToken>(project?.color ?? "blue");
  const [status, setStatus] = useState<ProjectStatus>(project?.status ?? "PLANNED");
  const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>(() => {
    if (project) return project.teams.map((team) => team.id);
    return teams.length === 1 && teams[0] ? [teams[0].id] : [];
  });
  const [leadAccountId, setLeadAccountId] = useState(project?.lead?.accountId ?? "");
  const [startDate, setStartDate] = useState(project?.startDate ?? "");
  const [targetDate, setTargetDate] = useState(project?.targetDate ?? "");

  const [membersState, setMembersState] = useState<{
    readonly key: string;
    readonly members: readonly TeamMember[];
  } | null>(null);

  const [fieldErrors, setFieldErrors] = useState<ProjectFormValidationErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nameInputRef = useRef<HTMLInputElement>(null);

  const companyDaysOffByDate = useCompanyDaysOffForDates([startDate, targetDate]);
  const targetDayOff = findCompanyDayOff(targetDate, companyDaysOffByDate);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      nameInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // Lista zespołów możliwych do wyboru: widoczne zespoły + ewentualne już podpięte zespoły spoza listy (np. zarchiwizowane)
  const teamOptions = useMemo(() => {
    const byId = new Map<string, { id: string; key: string; name: string; archived: boolean }>();
    for (const team of teams) {
      byId.set(team.id, { id: team.id, key: team.key, name: team.name, archived: team.archivedAt !== null });
    }
    if (project) {
      for (const team of project.teams) {
        if (!byId.has(team.id)) {
          byId.set(team.id, { id: team.id, key: team.key, name: team.name, archived: true });
        }
      }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, "pl") || a.key.localeCompare(b.key));
  }, [teams, project]);

  const readableTeamIdSet = useMemo(() => new Set(teams.map((team) => team.id)), [teams]);

  const memberFetchTeamIds = useMemo(
    () => selectedTeamIds.filter((id) => readableTeamIdSet.has(id)).sort(),
    [selectedTeamIds, readableTeamIdSet],
  );
  const membersFetchKey = memberFetchTeamIds.join(",");

  useEffect(() => {
    if (memberFetchTeamIds.length === 0) return;
    let cancelled = false;

    Promise.allSettled(memberFetchTeamIds.map((teamId) => client.teams.members(teamId))).then((results) => {
      if (cancelled) return;
      const lists: (readonly TeamMember[])[] = [];
      for (const res of results) {
        if (res.status === "fulfilled") {
          lists.push(res.value.members);
        }
      }
      const merged = mergeTeamMembers(lists);
      setMembersState({ key: membersFetchKey, members: merged });
      setLeadAccountId((prev) => {
        if (!prev) return "";
        // W trybie edycji zachowaj obecnego leada, nawet jeśli jego zespół jest poza widokiem
        if (project?.lead && project.lead.accountId.toLowerCase() === prev.toLowerCase()) {
          return prev;
        }
        return merged.some((member) => member.accountId.toLowerCase() === prev.toLowerCase()) ? prev : "";
      });
    });

    return () => {
      cancelled = true;
    };
  }, [client, memberFetchTeamIds, membersFetchKey, project?.lead]);

  const members = membersFetchKey && membersState?.key === membersFetchKey ? membersState.members : [];
  const membersLoading = Boolean(membersFetchKey) && membersState?.key !== membersFetchKey;

  const selectedLeadMember = leadAccountId
    ? (members.find((member) => member.accountId.toLowerCase() === leadAccountId.toLowerCase()) ?? null)
    : null;
  const leadMissingFromMembers =
    Boolean(leadAccountId) &&
    !selectedLeadMember &&
    Boolean(project?.lead && project.lead.accountId.toLowerCase() === leadAccountId.toLowerCase());

  const toggleTeam = (teamId: string) => {
    if (!canManageTeams && !isCreate) return;
    setSelectedTeamIds((prev) => (prev.includes(teamId) ? prev.filter((id) => id !== teamId) : [...prev, teamId]));
    setFieldErrors((prev) => ({ ...prev, teamIds: undefined }));
    setSubmitError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const errors = validateProjectForm({
      name,
      description,
      teamIds: selectedTeamIds,
      startDate,
      targetDate,
    });
    if (errors.name || errors.description || errors.teamIds || errors.targetDate) {
      setFieldErrors(errors);
      if (errors.name) nameInputRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setSubmitError(null);
    setSubmitting(true);

    try {
      const trimmedName = name.trim();
      const normalizedDescription = description.trim().length > 0 ? description : null;

      if (isCreate) {
        const created = await client.projects.create({
          name: trimmedName,
          description: normalizedDescription,
          color,
          status,
          leadAccountId: leadAccountId || null,
          startDate: startDate || null,
          targetDate: targetDate || null,
          teamIds: selectedTeamIds,
        });
        bumpProjectsRevision();
        onSaved?.(created);
        onOpenChange(false);
        toast({
          title: `Utworzono projekt ${created.name}`,
          tone: "success",
        });
        router.push(APP_PATHS.projectDetail(created.id));
      } else if (project) {
        const patch: UpdateProjectInput = {
          name: trimmedName,
          description: normalizedDescription,
          color,
          status,
          leadAccountId: leadAccountId || null,
          startDate: startDate || null,
          targetDate: targetDate || null,
        };
        const currentTeamIds = [...project.teams.map((team) => team.id)].sort();
        const nextTeamIds = [...selectedTeamIds].sort();
        const teamsChanged =
          currentTeamIds.length !== nextTeamIds.length || currentTeamIds.some((id, idx) => id !== nextTeamIds[idx]);
        if (canManageTeams && teamsChanged) {
          patch.teamIds = selectedTeamIds;
        }
        const updated = await client.projects.update(project.id, patch);
        bumpProjectsRevision();
        onSaved?.(updated);
        onOpenChange(false);
        toast({
          title: `Zapisano projekt ${updated.name}`,
          tone: "success",
        });
      }
    } catch (error) {
      setSubmitError(
        formatApiError(error, isCreate ? "Nie udało się utworzyć projektu." : "Nie udało się zapisać projektu."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      {submitError ? <Banner tone="danger" message={submitError} /> : null}

      <TextField
        ref={nameInputRef}
        label="Nazwa projektu"
        placeholder="Np. Nowy magazyn w Gdańsku"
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

      {/* Opis Markdown z podglądem */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="project-form-description" className="text-sm text-text-secondary">
            Opis
          </label>
          {descriptionPreview || description.trim().length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={submitting}
              onClick={() => setDescriptionPreview((prev) => !prev)}
            >
              {descriptionPreview ? "Edytuj" : "Podgląd"}
            </Button>
          ) : null}
        </div>
        {descriptionPreview ? (
          <div className="min-h-24 rounded-card border border-border-primary bg-bg-secondary/45 p-3">
            {description.trim().length > 0 ? (
              <MarkdownContent body={description} />
            ) : (
              <p className="text-xs text-text-tertiary">Brak opisu.</p>
            )}
          </div>
        ) : (
          <TextArea
            id="project-form-description"
            placeholder="Cel projektu, zakres i najważniejsze założenia (obsługiwany Markdown, opcjonalnie)."
            value={description}
            rows={4}
            maxLength={10_000}
            error={fieldErrors.description}
            disabled={submitting}
            onChange={(event) => {
              setDescription(event.target.value);
              if (fieldErrors.description) setFieldErrors((prev) => ({ ...prev, description: undefined }));
            }}
          />
        )}
      </div>

      {/* Kolor */}
      <div className="flex flex-col gap-1.5">
        <span className="text-sm text-text-secondary">Kolor</span>
        <ColorPicker value={color} onChange={setColor} disabled={submitting} ariaLabel="Wybierz kolor projektu" />
      </div>

      {/* Zespoły (wielokrotny wybór) */}
      <div className="flex flex-col gap-1.5">
        <span className="text-sm text-text-secondary">Zespoły</span>
        <div
          role="group"
          aria-label="Zespoły projektu"
          className={cn(
            "flex flex-col gap-2 rounded-card border bg-bg-secondary/45 p-3",
            fieldErrors.teamIds ? "border-danger" : "border-border-primary",
          )}
        >
          {teamOptions.map((team) => {
            const checked = selectedTeamIds.includes(team.id);
            return (
              <Checkbox
                key={team.id}
                label={`${team.key} · ${team.name}${team.archived ? " (zarchiwizowany)" : ""}`}
                checked={checked}
                disabled={submitting || (!isCreate && !canManageTeams)}
                onCheckedChange={() => toggleTeam(team.id)}
              />
            );
          })}
        </div>
        {fieldErrors.teamIds ? <p className="text-xs text-danger">{fieldErrors.teamIds}</p> : null}
        {!isCreate && !canManageTeams ? (
          <p className="text-xs text-text-tertiary">
            Zmiana przypisanych zespołów wymaga uprawnienia do zarządzania projektami.
          </p>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Status"
          value={status}
          disabled={submitting}
          onChange={(event) => setStatus(event.target.value as ProjectStatus)}
        >
          {PROJECT_STATUSES.map((item) => (
            <option key={item} value={item}>
              {PROJECT_STATUS_LABELS[item]}
            </option>
          ))}
        </Select>

        <div className="flex flex-col gap-1.5">
          <Select
            label="Osoba prowadząca"
            value={leadAccountId}
            disabled={submitting || membersLoading || selectedTeamIds.length === 0}
            onChange={(event) => setLeadAccountId(event.target.value)}
          >
            <option value="">
              {selectedTeamIds.length === 0 ? "Najpierw wybierz zespół" : membersLoading ? "Wczytywanie osób…" : "Brak"}
            </option>
            {leadMissingFromMembers && project?.lead ? (
              <option value={project.lead.accountId}>{project.lead.name}</option>
            ) : null}
            {members.map((member) => (
              <option key={member.accountId} value={member.accountId}>
                {formatMemberOptionLabel(member)}
              </option>
            ))}
          </Select>
          {selectedLeadMember?.absence ? (
            <div>
              <MemberAbsenceBadge absence={selectedLeadMember.absence} />
            </div>
          ) : null}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Data rozpoczęcia"
          type="date"
          value={startDate}
          disabled={submitting}
          onChange={(event) => {
            setStartDate(event.target.value);
            if (fieldErrors.targetDate) setFieldErrors((prev) => ({ ...prev, targetDate: undefined }));
          }}
        />

        <TextField
          label="Data docelowa"
          type="date"
          value={targetDate}
          error={fieldErrors.targetDate}
          disabled={submitting}
          aria-describedby={targetDayOff ? "project-form-target-day-off-hint" : undefined}
          onChange={(event) => {
            setTargetDate(event.target.value);
            if (fieldErrors.targetDate) setFieldErrors((prev) => ({ ...prev, targetDate: undefined }));
          }}
        />
      </div>

      {targetDayOff ? (
        <p id="project-form-target-day-off-hint" className="-mt-2 text-xs text-warning" role="status">
          {formatCompanyDayOffHint(targetDayOff)}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2 border-t border-border-secondary pt-3">
        <Button type="button" variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
          Anuluj
        </Button>
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting ? (isCreate ? "Tworzenie…" : "Zapisywanie…") : isCreate ? "Utwórz projekt" : "Zapisz zmiany"}
        </Button>
      </div>
    </form>
  );
}
