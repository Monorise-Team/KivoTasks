"use client";

import type { TeamMember } from "@kivotasks/client";
import { ISSUE_TEMPLATE_SUBTASKS_LIMIT, TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT } from "@kivotasks/contracts";
import { Button, Select, TextArea, TextField } from "@monorise-team/ui";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import {
  TEMPLATE_SUBTASKS_AUTO_ASSIGNEE_HINT,
  createEmptyTemplateSubtaskRow,
  hasAutomaticListAssignee,
  selectValueToSubtaskAssignee,
  subtaskAssigneeToSelectValue,
  type TemplateSubtaskDueMode,
  type TemplateSubtaskFieldName,
  type TemplateSubtaskFocusTarget,
  type TemplateSubtaskFormRow,
  type TemplateSubtaskRowErrors,
} from "../issue-template-ui";
import { formatMemberOptionLabel } from "../issue-ui";

export interface TemplateSubtasksFocusRequest extends TemplateSubtaskFocusTarget {
  readonly seq: number;
}

export interface TemplateSubtasksEditorProps {
  readonly subtasks: readonly TemplateSubtaskFormRow[];
  readonly members: readonly TeamMember[];
  readonly errorsByKey: Readonly<Record<string, TemplateSubtaskRowErrors>>;
  readonly focusRequest: TemplateSubtasksFocusRequest | null;
  readonly disabled?: boolean;
  readonly onChange: (next: TemplateSubtaskFormRow[]) => void;
  readonly onClearRowError?: (clientKey: string, field: TemplateSubtaskFieldName) => void;
}

interface PendingFocus {
  readonly kind: "field" | "move-button" | "add-button";
  readonly clientKey?: string;
  readonly field?: TemplateSubtaskFieldName;
  readonly direction?: "up" | "down";
}

/**
 * Edytor podzadań w formularzu szablonu zadania (etap 4b, K-07, ADR-0123).
 * Działa na stabilnych kluczach wierszy i zachowuje fokus klawiatury przy dodawaniu, przenoszeniu i usuwaniu.
 */
export function TemplateSubtasksEditor({
  subtasks,
  members,
  errorsByKey,
  focusRequest,
  disabled = false,
  onChange,
  onClearRowError,
}: TemplateSubtasksEditorProps) {
  const keyCounterRef = useRef(0);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const titleRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const assigneeRefs = useRef<Map<string, HTMLSelectElement>>(new Map());
  const dueDaysRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const descriptionRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const moveUpRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const moveDownRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pendingFocusRef = useRef<PendingFocus | null>(null);
  const lastFocusSeqRef = useRef<number | null>(null);

  const generateClientKey = () => {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    keyCounterRef.current += 1;
    return `subtask-${Date.now()}-${keyCounterRef.current}`;
  };

  const focusField = (clientKey: string, field: TemplateSubtaskFieldName) => {
    if (field === "title") {
      titleRefs.current.get(clientKey)?.focus();
    } else if (field === "assigneeAccountId") {
      assigneeRefs.current.get(clientKey)?.focus();
    } else if (field === "dueDays") {
      dueDaysRefs.current.get(clientKey)?.focus();
    } else if (field === "description") {
      descriptionRefs.current.get(clientKey)?.focus();
    }
  };

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;

    if (pending.kind === "add-button") {
      addButtonRef.current?.focus();
      return;
    }

    if (pending.kind === "field" && pending.clientKey && pending.field) {
      focusField(pending.clientKey, pending.field);
      return;
    }

    if (pending.kind === "move-button" && pending.clientKey && pending.direction) {
      const primary =
        pending.direction === "up"
          ? moveUpRefs.current.get(pending.clientKey)
          : moveDownRefs.current.get(pending.clientKey);
      if (primary && !primary.disabled) {
        primary.focus();
        return;
      }
      const fallback =
        pending.direction === "up"
          ? moveDownRefs.current.get(pending.clientKey)
          : moveUpRefs.current.get(pending.clientKey);
      if (fallback && !fallback.disabled) {
        fallback.focus();
        return;
      }
      titleRefs.current.get(pending.clientKey)?.focus();
    }
  }, [subtasks]);

  useEffect(() => {
    if (!focusRequest || focusRequest.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = focusRequest.seq;
    focusField(focusRequest.clientKey, focusRequest.field);
  }, [focusRequest]);

  const atLimit = subtasks.length >= ISSUE_TEMPLATE_SUBTASKS_LIMIT;
  const showAutoAssigneeHint = hasAutomaticListAssignee(subtasks);

  const updateRow = (clientKey: string, updater: (row: TemplateSubtaskFormRow) => TemplateSubtaskFormRow) => {
    onChange(subtasks.map((row) => (row.clientKey === clientKey ? updater(row) : row)));
  };

  const handleAdd = () => {
    if (atLimit || disabled) return;
    const nextKey = generateClientKey();
    pendingFocusRef.current = { kind: "field", clientKey: nextKey, field: "title" };
    onChange([...subtasks, createEmptyTemplateSubtaskRow(nextKey)]);
  };

  const handleMove = (index: number, direction: "up" | "down") => {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= subtasks.length) return;
    const next = [...subtasks];
    const current = next[index]!;
    const neighbor = next[targetIndex]!;
    next[index] = neighbor;
    next[targetIndex] = current;
    pendingFocusRef.current = { kind: "move-button", clientKey: current.clientKey, direction };
    onChange(next);
  };

  const handleRemove = (index: number) => {
    const next = subtasks.filter((_, idx) => idx !== index);
    if (next.length === 0) {
      pendingFocusRef.current = { kind: "add-button" };
    } else {
      const focusIndex = index < next.length ? index : next.length - 1;
      const targetRow = next[focusIndex];
      if (targetRow) {
        pendingFocusRef.current = { kind: "field", clientKey: targetRow.clientKey, field: "title" };
      }
    }
    onChange(next);
  };

  const handleRevealDescription = (clientKey: string) => {
    pendingFocusRef.current = { kind: "field", clientKey, field: "description" };
    updateRow(clientKey, (row) => ({ ...row, showDescription: true }));
  };

  return (
    <div className="flex flex-col gap-3 border-t border-border-secondary pt-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium text-text-primary">Podzadania</h3>
            {subtasks.length > 0 ? (
              <span className="text-xs text-text-secondary tabular-nums">
                {subtasks.length} / {ISSUE_TEMPLATE_SUBTASKS_LIMIT}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-text-secondary">Powstaną razem z zadaniem utworzonym z tego szablonu.</p>
        </div>

        <Button
          ref={addButtonRef}
          type="button"
          variant="secondary"
          size="sm"
          icon={<Plus aria-hidden />}
          disabled={disabled || atLimit}
          onClick={handleAdd}
        >
          Dodaj podzadanie
        </Button>
      </div>

      {subtasks.length > 0 ? (
        <div className="flex flex-col gap-2">
          {subtasks.map((row, index) => {
            const rowNumber = index + 1;
            const rowErrors = errorsByKey[row.clientKey];
            const isOutOfTeamAccount =
              row.assigneeKind === "ACCOUNT" &&
              Boolean(row.assigneeAccountId) &&
              !members.some((member) => member.accountId === row.assigneeAccountId);
            const showDueDays = row.dueMode === "before" || row.dueMode === "after";

            return (
              <div
                key={row.clientKey}
                className="flex flex-col gap-2.5 rounded-row border border-border-primary bg-bg-secondary/60 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-text-secondary tabular-nums">#{rowNumber}</span>
                  <div className="flex items-center gap-1">
                    <Button
                      ref={(el) => {
                        if (el) moveUpRefs.current.set(row.clientKey, el);
                        else moveUpRefs.current.delete(row.clientKey);
                      }}
                      type="button"
                      variant="ghost"
                      size="xs"
                      iconOnly
                      aria-label={`Przesuń podzadanie ${rowNumber} wyżej`}
                      disabled={disabled || index === 0}
                      onClick={() => handleMove(index, "up")}
                    >
                      <ArrowUp aria-hidden />
                    </Button>
                    <Button
                      ref={(el) => {
                        if (el) moveDownRefs.current.set(row.clientKey, el);
                        else moveDownRefs.current.delete(row.clientKey);
                      }}
                      type="button"
                      variant="ghost"
                      size="xs"
                      iconOnly
                      aria-label={`Przesuń podzadanie ${rowNumber} niżej`}
                      disabled={disabled || index === subtasks.length - 1}
                      onClick={() => handleMove(index, "down")}
                    >
                      <ArrowDown aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      iconOnly
                      aria-label={`Usuń podzadanie ${rowNumber}`}
                      disabled={disabled}
                      onClick={() => handleRemove(index)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                </div>

                <TextField
                  ref={(el) => {
                    if (el) titleRefs.current.set(row.clientKey, el);
                    else titleRefs.current.delete(row.clientKey);
                  }}
                  label="Tytuł podzadania"
                  placeholder="Np. Założyć konto pocztowe"
                  value={row.title}
                  maxLength={255}
                  error={rowErrors?.title}
                  disabled={disabled}
                  onChange={(event) => {
                    updateRow(row.clientKey, (current) => ({ ...current, title: event.target.value }));
                    if (rowErrors?.title) onClearRowError?.(row.clientKey, "title");
                  }}
                />

                <div className={showDueDays ? "grid gap-2.5 sm:grid-cols-3" : "grid gap-2.5 sm:grid-cols-2"}>
                  <Select
                    ref={(el) => {
                      if (el) assigneeRefs.current.set(row.clientKey, el);
                      else assigneeRefs.current.delete(row.clientKey);
                    }}
                    label="Osoba"
                    value={subtaskAssigneeToSelectValue(row.assigneeKind, row.assigneeAccountId)}
                    error={rowErrors?.assigneeAccountId}
                    disabled={disabled}
                    onChange={(event) => {
                      const nextAssignee = selectValueToSubtaskAssignee(event.target.value);
                      updateRow(row.clientKey, (current) => ({
                        ...current,
                        assigneeKind: nextAssignee.assigneeKind,
                        assigneeAccountId: nextAssignee.assigneeAccountId,
                      }));
                      if (rowErrors?.assigneeAccountId) onClearRowError?.(row.clientKey, "assigneeAccountId");
                    }}
                  >
                    <option value="NONE">Nieprzypisane</option>
                    <option value="PERSON">Osoba z listy</option>
                    <option value="PERSON_MANAGER">Kierownik działu</option>
                    {isOutOfTeamAccount && row.assigneeAccountId ? (
                      <option value={`ACCOUNT:${row.assigneeAccountId}`}>Osoba spoza zespołu</option>
                    ) : null}
                    {members.length > 0 ? (
                      <optgroup label="Członkowie zespołu">
                        {members.map((member) => (
                          <option key={member.accountId} value={`ACCOUNT:${member.accountId}`}>
                            {formatMemberOptionLabel(member)}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </Select>

                  <Select
                    label="Termin"
                    value={row.dueMode}
                    disabled={disabled}
                    onChange={(event) => {
                      const nextMode = event.target.value as TemplateSubtaskDueMode;
                      updateRow(row.clientKey, (current) => ({
                        ...current,
                        dueMode: nextMode,
                        dueDays: nextMode === "before" || nextMode === "after" ? current.dueDays || "1" : "",
                      }));
                      if (rowErrors?.dueDays) onClearRowError?.(row.clientKey, "dueDays");
                    }}
                  >
                    <option value="none">Bez terminu</option>
                    <option value="same_day">W dniu terminu</option>
                    <option value="before">Dni robocze przed</option>
                    <option value="after">Dni robocze po</option>
                  </Select>

                  {showDueDays ? (
                    <TextField
                      ref={(el) => {
                        if (el) dueDaysRefs.current.set(row.clientKey, el);
                        else dueDaysRefs.current.delete(row.clientKey);
                      }}
                      label="Liczba dni"
                      type="number"
                      min={1}
                      max={TEMPLATE_SUBTASK_DUE_OFFSET_LIMIT}
                      step={1}
                      value={row.dueDays}
                      error={rowErrors?.dueDays}
                      disabled={disabled}
                      onChange={(event) => {
                        updateRow(row.clientKey, (current) => ({ ...current, dueDays: event.target.value }));
                        if (rowErrors?.dueDays) onClearRowError?.(row.clientKey, "dueDays");
                      }}
                    />
                  ) : null}
                </div>

                {row.showDescription || rowErrors?.description ? (
                  <TextArea
                    ref={(el) => {
                      if (el) descriptionRefs.current.set(row.clientKey, el);
                      else descriptionRefs.current.delete(row.clientKey);
                    }}
                    label="Opis"
                    placeholder="Dodatkowe wskazówki do podzadania (opcjonalnie)"
                    value={row.description}
                    rows={2}
                    maxLength={10_000}
                    error={rowErrors?.description}
                    disabled={disabled}
                    onChange={(event) => {
                      updateRow(row.clientKey, (current) => ({ ...current, description: event.target.value }));
                      if (rowErrors?.description) onClearRowError?.(row.clientKey, "description");
                    }}
                  />
                ) : (
                  <div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={disabled}
                      onClick={() => handleRevealDescription(row.clientKey)}
                    >
                      Dodaj opis
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      {showAutoAssigneeHint ? (
        <p className="text-xs text-text-secondary" role="status">
          {TEMPLATE_SUBTASKS_AUTO_ASSIGNEE_HINT}
        </p>
      ) : null}
    </div>
  );
}
