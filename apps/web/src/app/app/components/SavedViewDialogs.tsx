"use client";

import {
  ApiError,
  type IssueSort,
  type SavedView,
  type SavedViewFilters,
  type SavedViewLayout,
  type Team,
} from "@kivotasks/client";
import { Banner, Button, Checkbox, Dialog, Select, TextArea, TextField, useToast } from "@monorise-team/ui";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";
import {
  SAVED_VIEW_DESCRIPTION_MAX_LENGTH,
  SAVED_VIEW_NAME_MAX_LENGTH,
  prepareFiltersForSharing,
  validateSavedViewForm,
} from "../saved-views-ui";

export interface SaveViewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly filters: SavedViewFilters;
  readonly layout: SavedViewLayout;
  readonly sort: IssueSort;
  readonly team?: Team | null;
  readonly canShareWithTeam?: boolean;
  readonly title?: string;
  readonly onCreated?: (view: SavedView) => void;
}

export function SaveViewDialog({
  open,
  onOpenChange,
  filters,
  layout,
  sort,
  team = null,
  canShareWithTeam = false,
  title = "Zapisz jako widok",
  onCreated,
}: SaveViewDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description="Zapisz bieżące filtry i sortowanie, aby wracać do nich jednym kliknięciem."
      className="max-w-md"
    >
      {!open ? null : (
        <SaveViewFormBody
          filters={filters}
          layout={layout}
          sort={sort}
          team={team}
          canShareWithTeam={canShareWithTeam}
          onOpenChange={onOpenChange}
          onCreated={onCreated}
        />
      )}
    </Dialog>
  );
}

function SaveViewFormBody({
  filters,
  layout,
  sort,
  team,
  canShareWithTeam,
  onOpenChange,
  onCreated,
}: {
  readonly filters: SavedViewFilters;
  readonly layout: SavedViewLayout;
  readonly sort: IssueSort;
  readonly team: Team | null;
  readonly canShareWithTeam: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (view: SavedView) => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { client, reloadSavedViews, markTeamWriteDenied } = useKivoTasks();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [shareWithTeam, setShareWithTeam] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; description?: string }>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    const errors = validateSavedViewForm({ name, description });
    if (errors.name || errors.description) {
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setFieldErrors({});

    const targetTeamId = shareWithTeam && team ? team.id : null;
    const payloadFilters: SavedViewFilters = targetTeamId
      ? { ...filters, teamId: targetTeamId.toLowerCase() }
      : filters;

    try {
      const created = await client.views.create({
        name: name.trim(),
        description: description.trim().length > 0 ? description.trim() : null,
        teamId: targetTeamId,
        filters: payloadFilters,
        layout,
        sort,
      });
      await reloadSavedViews();
      onCreated?.(created);
      onOpenChange(false);
      toast({
        title: `Zapisano widok „${created.name}”`,
        description: created.team
          ? `Udostępniono zespołowi ${created.team.key}.`
          : "Widok pojawił się w pasku bocznym w sekcji Widoki.",
        tone: "success",
        action: {
          label: "Otwórz widok",
          onClick: () => router.push(APP_PATHS.viewDetail(created.id)),
        },
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && targetTeamId) {
        markTeamWriteDenied(targetTeamId);
      }
      const message = formatApiError(error, "Nie udało się zapisać widoku.");
      setSubmitError(message);
      toast({ title: "Nie udało się zapisać widoku", description: message, tone: "danger" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

      <TextField
        label="Nazwa"
        required
        autoFocus
        maxLength={SAVED_VIEW_NAME_MAX_LENGTH}
        placeholder="np. Moje pilne"
        value={name}
        error={fieldErrors.name}
        disabled={submitting}
        onChange={(event) => {
          setName(event.target.value);
          setFieldErrors((prev) => ({ ...prev, name: undefined }));
        }}
      />

      <TextArea
        label="Opis (opcjonalny)"
        rows={3}
        maxLength={SAVED_VIEW_DESCRIPTION_MAX_LENGTH}
        placeholder="Krótki opis zastosowanych filtrów lub celu widoku…"
        value={description}
        error={fieldErrors.description}
        disabled={submitting}
        onChange={(event) => {
          setDescription(event.target.value);
          setFieldErrors((prev) => ({ ...prev, description: undefined }));
        }}
      />

      {team && canShareWithTeam ? (
        <Checkbox
          label={`Udostępnij zespołowi ${team.key}`}
          checked={shareWithTeam}
          disabled={submitting}
          onCheckedChange={(checked) => setShareWithTeam(checked === true)}
        />
      ) : null}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" disabled={submitting} onClick={() => onOpenChange(false)}>
          Anuluj
        </Button>
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting ? "Zapisywanie…" : "Zapisz widok"}
        </Button>
      </div>
    </form>
  );
}

export interface RenameSavedViewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: SavedView;
  readonly onSaved: (updated: SavedView) => void;
}

export function RenameSavedViewDialog({ open, onOpenChange, view, onSaved }: RenameSavedViewDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Zmień nazwę i opis widoku"
      description="Zaktualizuj nazwę lub opis tego widoku."
      className="max-w-md"
    >
      {!open ? null : <RenameSavedViewFormBody view={view} onOpenChange={onOpenChange} onSaved={onSaved} />}
    </Dialog>
  );
}

function RenameSavedViewFormBody({
  view,
  onOpenChange,
  onSaved,
}: {
  readonly view: SavedView;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSaved: (updated: SavedView) => void;
}) {
  const { toast } = useToast();
  const { client, upsertSavedView } = useKivoTasks();

  const [name, setName] = useState(view.name);
  const [description, setDescription] = useState(view.description ?? "");
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; description?: string }>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    const errors = validateSavedViewForm({ name, description });
    if (errors.name || errors.description) {
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setFieldErrors({});

    try {
      const updated = await client.views.update(view.id, {
        name: name.trim(),
        description: description.trim().length > 0 ? description.trim() : null,
      });
      upsertSavedView(updated);
      onSaved(updated);
      onOpenChange(false);
      toast({ title: "Zapisano zmiany w widoku", tone: "success" });
    } catch (error) {
      const message = formatApiError(error, "Nie udało się zapisać zmian w widoku.");
      setSubmitError(message);
      toast({ title: "Nie udało się zapisać widoku", description: message, tone: "danger" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

      <TextField
        label="Nazwa"
        required
        autoFocus
        maxLength={SAVED_VIEW_NAME_MAX_LENGTH}
        value={name}
        error={fieldErrors.name}
        disabled={submitting}
        onChange={(event) => {
          setName(event.target.value);
          setFieldErrors((prev) => ({ ...prev, name: undefined }));
        }}
      />

      <TextArea
        label="Opis (opcjonalny)"
        rows={3}
        maxLength={SAVED_VIEW_DESCRIPTION_MAX_LENGTH}
        value={description}
        error={fieldErrors.description}
        disabled={submitting}
        onChange={(event) => {
          setDescription(event.target.value);
          setFieldErrors((prev) => ({ ...prev, description: undefined }));
        }}
      />

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" disabled={submitting} onClick={() => onOpenChange(false)}>
          Anuluj
        </Button>
        <Button type="submit" variant="primary" disabled={submitting}>
          {submitting ? "Zapisywanie…" : "Zapisz"}
        </Button>
      </div>
    </form>
  );
}

export interface ShareSavedViewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: SavedView;
  readonly currentFilters: SavedViewFilters;
  readonly writableTeams: readonly Team[];
  readonly onShared: (updated: SavedView) => void;
}

export function ShareSavedViewDialog({
  open,
  onOpenChange,
  view,
  currentFilters,
  writableTeams,
  onShared,
}: ShareSavedViewDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Udostępnij widok zespołowi"
      description="Widok zobaczą osoby mające dostęp do zadań wybranego zespołu, a filtr zespołu zostanie ustawiony na ten zespół."
      className="max-w-md"
    >
      {!open ? null : (
        <ShareSavedViewFormBody
          view={view}
          currentFilters={currentFilters}
          writableTeams={writableTeams}
          onOpenChange={onOpenChange}
          onShared={onShared}
        />
      )}
    </Dialog>
  );
}

function ShareSavedViewFormBody({
  view,
  currentFilters,
  writableTeams,
  onOpenChange,
  onShared,
}: {
  readonly view: SavedView;
  readonly currentFilters: SavedViewFilters;
  readonly writableTeams: readonly Team[];
  readonly onOpenChange: (open: boolean) => void;
  readonly onShared: (updated: SavedView) => void;
}) {
  const { toast } = useToast();
  const { client, reloadSavedViews, markTeamWriteDenied } = useKivoTasks();

  const initialTeamId =
    (currentFilters.teamId &&
      writableTeams.find((team) => team.id.toLowerCase() === currentFilters.teamId?.toLowerCase())?.id) ||
    writableTeams[0]?.id ||
    "";
  const [selectedTeamId, setSelectedTeamId] = useState(initialTeamId);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || !selectedTeamId) return;

    setSubmitting(true);
    setSubmitError(null);

    try {
      const nextFilters = prepareFiltersForSharing(currentFilters, selectedTeamId);
      const updated = await client.views.update(view.id, {
        teamId: selectedTeamId,
        filters: nextFilters,
      });
      await reloadSavedViews();
      onShared(updated);
      onOpenChange(false);
      toast({
        title: `Udostępniono widok zespołowi ${updated.team?.key ?? ""}`,
        tone: "success",
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        markTeamWriteDenied(selectedTeamId);
      }
      const message = formatApiError(error, "Nie udało się udostępnić widoku.");
      setSubmitError(message);
      toast({ title: "Nie udało się udostępnić widoku", description: message, tone: "danger" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      {submitError ? <Banner tone="danger" message={submitError} onDismiss={() => setSubmitError(null)} /> : null}

      <Select
        label="Zespół"
        value={selectedTeamId}
        disabled={submitting || writableTeams.length === 0}
        onChange={(event) => setSelectedTeamId(event.target.value)}
      >
        {writableTeams.map((team) => (
          <option key={team.id} value={team.id}>
            {team.key} · {team.name}
          </option>
        ))}
      </Select>

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" disabled={submitting} onClick={() => onOpenChange(false)}>
          Anuluj
        </Button>
        <Button type="submit" variant="primary" disabled={submitting || !selectedTeamId}>
          {submitting ? "Udostępnianie…" : "Udostępnij"}
        </Button>
      </div>
    </form>
  );
}
