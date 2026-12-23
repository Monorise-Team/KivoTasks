"use client";

import { ApiError, type IssueTime, type IssueTimeEntry, type UpdateTimeEntryInput } from "@kivotasks/client";
import { TIME_ENTRY_NOTE_MAX_LENGTH } from "@kivotasks/contracts";
import { Badge, Banner, Button, ConfirmDialog, Skeleton, TextField, useToast } from "@monorise-team/ui";
import { Clock, Pencil, Play, Plus, Square, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { formatApiError } from "../app-views";
import { useKivoTasks } from "../KivoTasksContext";
import { formatMinutes, formatWorkDate, minutesToInput, parseDurationInput } from "../time-ui";
import { ElapsedTime } from "./ElapsedTime";

export interface IssueTimeSectionProps {
  readonly issueId: string;
  readonly identifier: string;
}

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "hidden" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly time: IssueTime };

interface EntryDraft {
  readonly duration: string;
  readonly workDate: string;
  readonly note: string;
}

/**
 * Sekcja „Czas pracy” na karcie zadania (K-09, ADR-0115): suma zadania, własny czas, licznik, ręczny wpis z datą
 * i notatką oraz lista wpisów (własne z edycją i usuwaniem, cudze tylko z `kivotasks.time.read`). Gdy osoba nie ma
 * dostępu do czasu zadania (np. gość projektu), sekcja się nie pokazuje.
 */
export function IssueTimeSection({ issueId, identifier }: IssueTimeSectionProps) {
  const { client, me, runningTimer, timeRevision, todayYmd, startTimer, stopTimer, setTimerIssue } = useKivoTasks();
  const { toast } = useToast();

  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [timerBusy, setTimerBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<IssueTimeEntry | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.time.forIssue(issueId).then(
      (time) => {
        if (!cancelled) setState({ status: "ready", time });
      },
      (error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          setState({ status: "hidden" });
          return;
        }
        setState({ status: "error", message: formatApiError(error, "Nie udało się wczytać czasu pracy.") });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, issueId, timeRevision, reloadKey]);

  const time = state.status === "ready" ? state.time : null;
  const canLog = time?.canLog ?? false;

  // Akcja „Uruchom licznik” w ⌘K dotyczy otwartego zadania, przy którym osoba może zapisywać czas
  useEffect(() => {
    if (!canLog) return;
    setTimerIssue({ issueId, identifier });
    return () => setTimerIssue((prev) => (prev?.issueId === issueId ? null : prev));
  }, [canLog, issueId, identifier, setTimerIssue]);

  if (state.status === "hidden") return null;

  const reload = () => setReloadKey((value) => value + 1);
  const runningHere = runningTimer !== null && runningTimer.issueId.toLowerCase() === issueId.toLowerCase();
  const runningElsewhere = runningTimer !== null && !runningHere ? runningTimer : null;

  const handleStart = async () => {
    if (timerBusy) return;
    setTimerBusy(true);
    setActionError(null);
    try {
      const { stoppedIdentifier } = await startTimer(issueId);
      toast({
        title: stoppedIdentifier
          ? `Licznik przy ${identifier} uruchomiony. Czas przy ${stoppedIdentifier} zapisany`
          : `Licznik przy ${identifier} uruchomiony`,
        tone: "success",
      });
    } catch (error) {
      setActionError(formatApiError(error, "Nie udało się uruchomić licznika."));
    } finally {
      setTimerBusy(false);
    }
  };

  const handleStop = async () => {
    if (timerBusy) return;
    setTimerBusy(true);
    setActionError(null);
    try {
      const stopped = await stopTimer();
      const minutes = stopped ? stopped.entries.reduce((sum, entry) => sum + entry.minutes, 0) : 0;
      toast({
        title:
          stopped === null
            ? "Licznik już nie działał"
            : minutes > 0
              ? `Zapisano ${formatMinutes(minutes)} przy ${identifier}`
              : "Licznik zatrzymany. Mniej niż minuta nie jest zapisywana",
        tone: stopped && minutes > 0 ? "success" : "neutral",
      });
    } catch (error) {
      setActionError(formatApiError(error, "Nie udało się zatrzymać licznika."));
    } finally {
      setTimerBusy(false);
    }
  };

  const handleCreate = async (draft: EntryDraft, minutes: number) => {
    await client.time.create(issueId, { workDate: draft.workDate, minutes, note: draft.note.trim() || null });
    setFormOpen(false);
    toast({ title: `Dodano ${formatMinutes(minutes)} przy ${identifier}`, tone: "success" });
    reload();
  };

  const handleUpdate = async (entry: IssueTimeEntry, draft: EntryDraft, minutes: number) => {
    const note = draft.note.trim() || null;
    const changes: UpdateTimeEntryInput = {
      ...(minutes !== entry.minutes ? { minutes } : {}),
      ...(draft.workDate !== entry.workDate ? { workDate: draft.workDate } : {}),
      ...(note !== entry.note ? { note } : {}),
    };
    if (Object.keys(changes).length > 0) {
      await client.time.update(entry.id, changes);
      toast({ title: "Zapisano zmiany wpisu", tone: "success" });
      reload();
    }
    setEditingId(null);
  };

  const handleConfirmDelete = async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleteTarget(null);
    setActionError(null);
    try {
      await client.time.remove(target.id);
      toast({ title: `Usunięto wpis ${formatMinutes(target.minutes)}`, tone: "neutral" });
      reload();
    } catch (error) {
      setActionError(formatApiError(error, "Nie udało się usunąć wpisu."));
    }
  };

  return (
    <section aria-labelledby="issue-time-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Clock className="size-4 text-text-tertiary" aria-hidden />
          <h2 id="issue-time-heading" className="text-sm font-semibold text-text-primary">
            Czas pracy
          </h2>
          {time ? <Badge tone="neutral">{formatMinutes(time.totalMinutes)}</Badge> : null}
        </div>

        {canLog ? (
          <div className="flex flex-wrap items-center gap-2">
            {runningHere && runningTimer ? (
              <Button
                type="button"
                variant="primary"
                size="xs"
                icon={<Square aria-hidden />}
                disabled={timerBusy}
                onClick={() => void handleStop()}
              >
                <span>Zatrzymaj</span>
                <ElapsedTime startedAt={runningTimer.startedAt} className="tabular-nums" />
              </Button>
            ) : (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                icon={<Play aria-hidden />}
                disabled={timerBusy}
                onClick={() => void handleStart()}
              >
                Uruchom licznik
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="xs"
              icon={<Plus aria-hidden />}
              onClick={() => {
                setFormOpen((prev) => !prev);
                setEditingId(null);
              }}
            >
              Dodaj czas
            </Button>
          </div>
        ) : null}
      </div>

      {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}

      {state.status === "loading" ? <Skeleton className="h-10 w-full" /> : null}
      {state.status === "error" ? (
        <Banner tone="danger" message={state.message} onDismiss={() => setReloadKey((value) => value + 1)} />
      ) : null}

      {time ? (
        <>
          <p className="text-xs text-text-tertiary">
            Razem przy zadaniu: {formatMinutes(time.totalMinutes)}.
            {me.support ? "" : ` Twój czas: ${formatMinutes(time.myMinutes)}.`}
            {runningElsewhere ? ` Licznik działa teraz przy ${runningElsewhere.identifier}.` : ""}
          </p>

          {formOpen && canLog ? (
            <TimeEntryForm
              initial={{ duration: "", workDate: todayYmd, note: "" }}
              todayYmd={todayYmd}
              submitLabel="Dodaj czas"
              onSubmit={handleCreate}
              onCancel={() => setFormOpen(false)}
            />
          ) : null}

          {time.entries.length === 0 ? (
            <p className="text-sm text-text-tertiary">
              {time.totalMinutes > 0
                ? "Wpisy innych osób widzą osoby z uprawnieniem do podglądu czasu zespołu."
                : canLog
                  ? "Nikt jeszcze nie zapisał czasu. Uruchom licznik albo dodaj czas ręcznie."
                  : "Nikt jeszcze nie zapisał czasu przy tym zadaniu."}
            </p>
          ) : (
            <ul
              aria-label="Wpisy czasu pracy"
              className="flex flex-col divide-y divide-border-secondary overflow-hidden rounded-card border border-border-primary bg-bg-secondary/45"
            >
              {time.entries.map((entry) =>
                editingId === entry.id ? (
                  <li key={entry.id} className="px-3.5 py-2.5">
                    <TimeEntryForm
                      initial={{
                        duration: minutesToInput(entry.minutes),
                        workDate: entry.workDate,
                        note: entry.note ?? "",
                      }}
                      todayYmd={todayYmd}
                      submitLabel="Zapisz"
                      onSubmit={(draft, minutes) => handleUpdate(entry, draft, minutes)}
                      onCancel={() => setEditingId(null)}
                    />
                  </li>
                ) : (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-row-hover"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-medium text-text-primary tabular-nums">
                          {formatMinutes(entry.minutes)}
                        </span>
                        {time.canViewOthers ? <span className="text-text-secondary">{entry.person.name}</span> : null}
                        <span className="text-text-tertiary">{formatWorkDate(entry.workDate, todayYmd)}</span>
                        {entry.source === "TIMER" ? <Badge tone="neutral">licznik</Badge> : null}
                      </div>
                      {entry.note ? <p className="text-xs break-words text-text-secondary">{entry.note}</p> : null}
                    </div>
                    {entry.canEdit ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          iconOnly
                          aria-label={`Zmień wpis ${formatMinutes(entry.minutes)}`}
                          title="Zmień wpis"
                          onClick={() => {
                            setEditingId(entry.id);
                            setFormOpen(false);
                          }}
                        >
                          <Pencil aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          iconOnly
                          aria-label={`Usuń wpis ${formatMinutes(entry.minutes)}`}
                          title="Usuń wpis"
                          onClick={() => setDeleteTarget(entry)}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ),
              )}
            </ul>
          )}
        </>
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Usunąć wpis czasu?"
        description={
          deleteTarget
            ? `Wpis ${formatMinutes(deleteTarget.minutes)} z dnia ${formatWorkDate(deleteTarget.workDate, todayYmd)} zostanie usunięty z zadania ${identifier}.`
            : ""
        }
        confirmLabel="Usuń wpis"
        danger
        onConfirm={() => void handleConfirmDelete()}
      />
    </section>
  );
}

function TimeEntryForm({
  initial,
  todayYmd,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: EntryDraft;
  todayYmd: string;
  submitLabel: string;
  onSubmit: (draft: EntryDraft, minutes: number) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<EntryDraft>(initial);
  const [durationError, setDurationError] = useState<string | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const parsed = parseDurationInput(draft.duration);
    const dateMessage = !draft.workDate
      ? "Wybierz dzień"
      : todayYmd && draft.workDate > todayYmd
        ? "Czasu nie można zapisać na przyszły dzień"
        : null;
    setDurationError(parsed.ok ? null : parsed.error);
    setDateError(dateMessage);
    if (!parsed.ok || dateMessage) return;
    setSubmitting(true);
    setFormError(null);
    try {
      await onSubmit(draft, parsed.minutes);
    } catch (error) {
      setFormError(formatApiError(error, "Nie udało się zapisać czasu."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      className="flex flex-col gap-3 rounded-card border border-border-primary bg-bg-secondary/60 p-3.5"
      noValidate
    >
      {formError ? <Banner tone="danger" message={formError} onDismiss={() => setFormError(null)} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Czas"
          placeholder="1:30, 1h 30m albo 90"
          hint="Godziny i minuty albo same minuty"
          value={draft.duration}
          error={durationError ?? undefined}
          disabled={submitting}
          autoFocus
          onChange={(event) => {
            setDraft((prev) => ({ ...prev, duration: event.target.value }));
            setDurationError(null);
          }}
          required
        />
        <TextField
          label="Dzień"
          type="date"
          value={draft.workDate}
          max={todayYmd || undefined}
          error={dateError ?? undefined}
          disabled={submitting}
          onChange={(event) => {
            setDraft((prev) => ({ ...prev, workDate: event.target.value }));
            setDateError(null);
          }}
          required
        />
      </div>
      <TextField
        label="Notatka (opcjonalnie)"
        placeholder="Np. przegląd zmian z Janem"
        value={draft.note}
        maxLength={TIME_ENTRY_NOTE_MAX_LENGTH}
        disabled={submitting}
        onChange={(event) => setDraft((prev) => ({ ...prev, note: event.target.value }))}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={submitting} onClick={onCancel}>
          Anuluj
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={submitting}>
          {submitting ? "Zapisywanie…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
