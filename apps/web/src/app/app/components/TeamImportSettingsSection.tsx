"use client";

import { ApiError, type Team, type TeamMember, type WorkflowState } from "@kivotasks/client";
import {
  IMPORT_FIELDS,
  IMPORT_PREVIEW_ROWS,
  type ImportBatch,
  type ImportColumnMapping,
  type ImportField,
  type ImportPreview,
} from "@kivotasks/contracts";
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Select,
  SettingSection,
  Skeleton,
  cn,
  useToast,
} from "@monorise-team/ui";
import { Plus, Undo2, Upload, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { APP_PATHS, formatApiError } from "../app-views";
import {
  IMPORT_FIELD_LABELS,
  IMPORT_MATCH_KIND_LABELS,
  IMPORT_SOURCE_LABELS,
  decodeImportBytes,
  formatImportBatchCounts,
  formatImportButtonLabel,
  formatImportColumnOption,
  formatImportProblem,
  formatImportedSuccessMessage,
  formatIssueCount,
  formatNewLabelCount,
  formatRowCount,
  formatUndoImportDescription,
  isImportFileTooLarge,
  sortImportProblems,
} from "../import-ui";
import { formatDateTime, formatDueDate, formatMemberName } from "../issue-ui";
import { useKivoTasks } from "../KivoTasksContext";
import { PriorityIcon, StateIcon } from "./IssueBadges";

interface LoadedImportFile {
  readonly fileName: string;
  readonly content: string;
}

type SingleImportField = Exclude<ImportField, "labels">;

const SINGLE_IMPORT_FIELDS: readonly SingleImportField[] = IMPORT_FIELDS.filter(
  (field): field is SingleImportField => field !== "labels",
);

/**
 * Sekcja „Import” w ustawieniach zespołu (etap 4f-2): wczytywanie CSV i eksportów z Jiry,
 * dopasowanie kolumn, statusów i osób, podgląd przed importem oraz lista i cofanie ostatnich importów.
 */
export function TeamImportSettingsSection({
  team,
  states,
  canManage,
  onLabelsChanged,
}: {
  team: Team;
  states: readonly WorkflowState[];
  canManage: boolean;
  onLabelsChanged?: () => void;
}) {
  const { toast } = useToast();
  const { client, todayYmd, markTeamManageDenied, bumpIssuesRevision } = useKivoTasks();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewSeqRef = useRef(0);

  // Dane zespołu (członkowie do dopasowania osób i podpisów na liście importów)
  const [membersState, setMembersState] = useState<{
    readonly teamId: string;
    readonly members: readonly TeamMember[];
  } | null>(null);

  // Lista ostatnich importów
  const [importsRevision, setImportsRevision] = useState(0);
  const [importsLoaded, setImportsLoaded] = useState<{
    readonly teamId: string;
    readonly revision: number;
    readonly items: ImportBatch[];
    readonly error: string | null;
  } | null>(null);

  // Stan nowego importu
  const [fileData, setFileData] = useState<LoadedImportFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<ImportColumnMapping | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, string | null>>({});
  const [assigneeMap, setAssigneeMap] = useState<Record<string, string | null>>({});
  const [addingLabelSlot, setAddingLabelSlot] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<{ readonly importedCount: number } | null>(null);

  // Cofanie importu
  const [undoTarget, setUndoTarget] = useState<ImportBatch | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.teams
      .members(team.id)
      .then((res) => {
        if (cancelled) return;
        setMembersState({ teamId: team.id, members: res.members });
      })
      .catch(() => {
        if (cancelled) return;
        setMembersState({ teamId: team.id, members: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [client, team.id]);

  useEffect(() => {
    let cancelled = false;
    client.imports
      .list(team.id)
      .then((res) => {
        if (cancelled) return;
        setImportsLoaded({ teamId: team.id, revision: importsRevision, items: res.imports, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setImportsLoaded({
          teamId: team.id,
          revision: importsRevision,
          items: [],
          error: formatApiError(error, "Nie udało się pobrać listy ostatnich importów."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [client, team.id, importsRevision]);

  const members = useMemo(
    () => (membersState?.teamId === team.id ? membersState.members : []),
    [membersState, team.id],
  );
  const memberNameByAccountId = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of members) {
      map.set(member.accountId, formatMemberName(member));
    }
    return map;
  }, [members]);

  const selectableStates = useMemo(
    () =>
      [...states]
        .filter((state) => state.category !== "TRIAGE")
        .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt)),
    [states],
  );
  const stateById = useMemo(() => new Map(states.map((state) => [state.id, state])), [states]);

  const currentImports =
    importsLoaded?.teamId === team.id && importsLoaded.revision === importsRevision ? importsLoaded : null;
  const importsLoading = !currentImports;
  const imports = currentImports?.items ?? [];
  const importsError = currentImports?.error ?? null;

  const duplicateHeaders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const column of preview?.columns ?? []) {
      const normalized = column.header.trim();
      if (!normalized) continue;
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    }
    const duplicates = new Set<string>();
    for (const [header, count] of counts.entries()) {
      if (count > 1) duplicates.add(header);
    }
    return duplicates;
  }, [preview]);

  const sortedProblems = useMemo(() => (preview ? sortImportProblems(preview.problems) : []), [preview]);
  const newLabels = useMemo(() => (preview ? preview.labels.filter((label) => label.labelId === null) : []), [preview]);
  const unusedLabelColumns = useMemo(() => {
    if (!preview || !mapping) return [];
    const selected = new Set(mapping.labels);
    return preview.columns.filter((column) => !selected.has(column.index));
  }, [preview, mapping]);

  const handlePermissionError = (error: unknown) => {
    if (error instanceof ApiError && error.status === 403 && error.code === "PERMISSION_DENIED") {
      markTeamManageDenied(team.id);
    }
  };

  const resetImportDraft = () => {
    previewSeqRef.current += 1;
    setFileData(null);
    setFileError(null);
    setPreview(null);
    setMapping(null);
    setStatusMap({});
    setAssigneeMap({});
    setAddingLabelSlot(false);
    setPreviewLoading(false);
    setPreviewError(null);
    setImportError(null);
  };

  const runPreview = async (
    nextFile: LoadedImportFile,
    nextMapping?: ImportColumnMapping,
    nextStatusMap?: Record<string, string | null>,
    nextAssigneeMap?: Record<string, string | null>,
  ) => {
    const seq = ++previewSeqRef.current;
    setPreviewLoading(true);
    setPreviewError(null);
    setImportError(null);

    const effectiveStatusMap = nextStatusMap ?? statusMap;
    const effectiveAssigneeMap = nextAssigneeMap ?? assigneeMap;

    try {
      const result = await client.imports.preview(team.id, {
        fileName: nextFile.fileName,
        content: nextFile.content,
        mapping: nextMapping,
        statusMap: Object.keys(effectiveStatusMap).length > 0 ? effectiveStatusMap : undefined,
        assigneeMap: Object.keys(effectiveAssigneeMap).length > 0 ? effectiveAssigneeMap : undefined,
      });
      if (seq !== previewSeqRef.current) return;
      setPreview(result);
      setMapping(result.mapping);
    } catch (error) {
      if (seq !== previewSeqRef.current) return;
      handlePermissionError(error);
      setPreviewError(formatApiError(error, "Nie udało się przygotować podglądu importu."));
    } finally {
      if (seq === previewSeqRef.current) {
        setPreviewLoading(false);
      }
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !canManage || importing) return;

    setFileError(null);
    setPreviewError(null);
    setImportError(null);
    setImportSuccess(null);

    if (isImportFileTooLarge(file.size)) {
      resetImportDraft();
      setFileError("Wybrany plik jest za duży. Maksymalny rozmiar pliku to 5 MB.");
      return;
    }

    if (file.size === 0) {
      resetImportDraft();
      setFileError("Wybrany plik jest pusty.");
      return;
    }

    let content: string;
    try {
      const buffer = await file.arrayBuffer();
      content = decodeImportBytes(buffer);
    } catch {
      resetImportDraft();
      setFileError("Nie udało się odczytać wybranego pliku.");
      return;
    }

    if (content.trim().length === 0) {
      resetImportDraft();
      setFileError("Wybrany plik jest pusty.");
      return;
    }

    const utf8Bytes = new TextEncoder().encode(content).byteLength;
    if (isImportFileTooLarge(utf8Bytes) || isImportFileTooLarge(content.length)) {
      resetImportDraft();
      setFileError("Zawartość pliku po odczytaniu przekracza maksymalny rozmiar 5 MB.");
      return;
    }

    const nextFile: LoadedImportFile = { fileName: file.name, content };
    setFileData(nextFile);
    setPreview(null);
    setMapping(null);
    setStatusMap({});
    setAssigneeMap({});
    setAddingLabelSlot(false);
    await runPreview(nextFile, undefined, {}, {});
  };

  const handleSingleMappingChange = (field: SingleImportField, rawValue: string) => {
    if (!fileData || !mapping) return;
    const columnIndex = rawValue === "" ? null : Number(rawValue);
    const nextMapping: ImportColumnMapping = { ...mapping, [field]: columnIndex };
    const nextStatusMap = field === "status" ? {} : statusMap;
    const nextAssigneeMap = field === "assignee" ? {} : assigneeMap;
    setMapping(nextMapping);
    if (field === "status") setStatusMap({});
    if (field === "assignee") setAssigneeMap({});
    void runPreview(fileData, nextMapping, nextStatusMap, nextAssigneeMap);
  };

  const handleLabelColumnChange = (slotIndex: number, rawValue: string) => {
    if (!fileData || !mapping) return;
    const nextLabels = [...mapping.labels];
    if (rawValue === "") {
      nextLabels.splice(slotIndex, 1);
    } else {
      const columnIndex = Number(rawValue);
      if (nextLabels.some((existing, idx) => idx !== slotIndex && existing === columnIndex)) {
        return;
      }
      nextLabels[slotIndex] = columnIndex;
    }
    const nextMapping: ImportColumnMapping = { ...mapping, labels: nextLabels };
    setMapping(nextMapping);
    void runPreview(fileData, nextMapping, statusMap, assigneeMap);
  };

  const handleFirstLabelColumnChange = (rawValue: string) => {
    if (!fileData || !mapping || rawValue === "") return;
    const columnIndex = Number(rawValue);
    const nextMapping: ImportColumnMapping = { ...mapping, labels: [columnIndex] };
    setMapping(nextMapping);
    void runPreview(fileData, nextMapping, statusMap, assigneeMap);
  };

  const handleRemoveLabelColumn = (slotIndex: number) => {
    if (!fileData || !mapping) return;
    const nextLabels = mapping.labels.filter((_, idx) => idx !== slotIndex);
    const nextMapping: ImportColumnMapping = { ...mapping, labels: nextLabels };
    setMapping(nextMapping);
    void runPreview(fileData, nextMapping, statusMap, assigneeMap);
  };

  const handleAddLabelColumn = (rawValue: string) => {
    if (!fileData || !mapping || rawValue === "") return;
    const columnIndex = Number(rawValue);
    if (mapping.labels.includes(columnIndex)) return;
    const nextMapping: ImportColumnMapping = { ...mapping, labels: [...mapping.labels, columnIndex] };
    setMapping(nextMapping);
    setAddingLabelSlot(false);
    void runPreview(fileData, nextMapping, statusMap, assigneeMap);
  };

  const handleStatusMapChange = (rawStatusValue: string, rawStateId: string) => {
    if (!fileData || !mapping) return;
    const nextStatusMap = { ...statusMap, [rawStatusValue]: rawStateId || null };
    setStatusMap(nextStatusMap);
    void runPreview(fileData, mapping, nextStatusMap, assigneeMap);
  };

  const handleAssigneeMapChange = (rawAssigneeValue: string, rawAccountId: string) => {
    if (!fileData || !mapping) return;
    const nextAssigneeMap = { ...assigneeMap, [rawAssigneeValue]: rawAccountId || null };
    setAssigneeMap(nextAssigneeMap);
    void runPreview(fileData, mapping, statusMap, nextAssigneeMap);
  };

  const handleRunImport = async () => {
    if (
      !canManage ||
      !fileData ||
      !mapping ||
      !preview ||
      preview.importableCount === 0 ||
      previewLoading ||
      importing
    ) {
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const batch = await client.imports.create(team.id, {
        fileName: fileData.fileName,
        content: fileData.content,
        mapping,
        statusMap: Object.keys(statusMap).length > 0 ? statusMap : undefined,
        assigneeMap: Object.keys(assigneeMap).length > 0 ? assigneeMap : undefined,
      });
      resetImportDraft();
      setImportSuccess({ importedCount: batch.importedCount });
      setImportsRevision((prev) => prev + 1);
      bumpIssuesRevision();
      if (batch.createdLabelCount > 0) {
        onLabelsChanged?.();
      }
      toast({ title: formatImportedSuccessMessage(batch.importedCount), tone: "success" });
    } catch (error) {
      handlePermissionError(error);
      const message = formatApiError(error, "Nie udało się zaimportować zadań.");
      setImportError(message);
      toast({ title: "Nie udało się zaimportować zadań", description: message, tone: "danger" });
    } finally {
      setImporting(false);
    }
  };

  const handleConfirmUndo = async () => {
    if (!undoTarget || !canManage || undoing) return;
    const target = undoTarget;
    setUndoing(true);
    setUndoError(null);
    try {
      await client.imports.undo(target.id);
      setUndoTarget(null);
      setImportsRevision((prev) => prev + 1);
      bumpIssuesRevision();
      toast({ title: `Cofnięto import pliku ${target.fileName}`, tone: "neutral" });
    } catch (error) {
      handlePermissionError(error);
      const message = formatApiError(error, "Nie udało się cofnąć importu.");
      setUndoTarget(null);
      setUndoError(message);
      if (error instanceof ApiError && error.status === 409) {
        setImportsRevision((prev) => prev + 1);
      }
      toast({ title: "Nie udało się cofnąć importu", description: message, tone: "danger" });
    } finally {
      setUndoing(false);
    }
  };

  return (
    <>
      {canManage ? (
        <SettingSection
          title="Nowy import"
          description="Zaimportuj zadania do tego zespołu z pliku CSV lub eksportu CSV z Jiry (maksymalnie 5 MB i 5000 wierszy)."
        >
          {importSuccess ? (
            <Banner
              tone="success"
              message={formatImportedSuccessMessage(importSuccess.importedCount)}
              action={
                <Button asChild variant="secondary" size="xs">
                  <Link href={APP_PATHS.teamIssues(team.key)}>Przejdź do zadań zespołu</Link>
                </Button>
              }
              onDismiss={() => setImportSuccess(null)}
            />
          ) : null}

          {fileError ? <Banner tone="danger" message={fileError} onDismiss={() => setFileError(null)} /> : null}
          {previewError ? (
            <Banner tone="danger" message={previewError} onDismiss={() => setPreviewError(null)} />
          ) : null}
          {importError ? <Banner tone="danger" message={importError} onDismiss={() => setImportError(null)} /> : null}

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              aria-label="Wybierz plik CSV do importu"
              onChange={(event) => void handleFileChange(event)}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Upload aria-hidden />}
              disabled={previewLoading || importing}
              onClick={() => fileInputRef.current?.click()}
            >
              {fileData ? "Wybierz inny plik" : "Wybierz plik CSV"}
            </Button>
            {fileData ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={previewLoading || importing}
                onClick={resetImportDraft}
              >
                Wyczyść
              </Button>
            ) : null}
            {previewLoading && preview ? (
              <span className="text-xs text-text-secondary">Aktualizowanie podglądu…</span>
            ) : null}
          </div>

          {previewLoading && !preview ? (
            <div className="flex flex-col gap-3" aria-busy="true" aria-label="Przygotowywanie podglądu importu">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-44 w-full" />
            </div>
          ) : null}

          {preview && mapping && fileData ? (
            <div className="flex flex-col gap-6">
              {/* Podsumowanie pliku */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-row border border-border-primary bg-bg-secondary/60 px-4 py-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium text-text-primary">{preview.fileName}</span>
                  <Badge tone="neutral">{IMPORT_SOURCE_LABELS[preview.source]}</Badge>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-text-secondary tabular-nums">
                  <span>Liczba wierszy: {formatRowCount(preview.rowCount)}</span>
                  <span className="font-medium text-text-primary">
                    Do importu: {formatIssueCount(preview.importableCount)}
                  </span>
                  <span>Pominięte: {preview.skippedCount}</span>
                </div>
              </div>

              {/* Dopasowanie kolumn */}
              <div className="flex flex-col gap-3">
                <div>
                  <h3 className="text-sm font-medium text-text-primary">Dopasowanie kolumn</h3>
                  <p className="text-xs text-text-secondary">
                    Wybierz kolumny pliku odpowiadające polom zadania. Pole Tytuł jest wymagane.
                  </p>
                </div>

                <div className="flex flex-col divide-y divide-border-subtle rounded-row border border-border-primary bg-bg-secondary/45 px-4">
                  {SINGLE_IMPORT_FIELDS.map((field) => {
                    const currentValue = mapping[field];
                    return (
                      <div key={field} className="grid items-center gap-2 py-2.5 sm:grid-cols-[12rem_minmax(0,1fr)]">
                        <div className="flex items-center gap-2 text-sm text-text-primary">
                          <span>{IMPORT_FIELD_LABELS[field]}</span>
                          {field === "title" ? <Badge tone="accent">Wymagane</Badge> : null}
                        </div>
                        <Select
                          aria-label={`Kolumna dla pola ${IMPORT_FIELD_LABELS[field]}`}
                          value={currentValue === null ? "" : String(currentValue)}
                          disabled={previewLoading || importing}
                          onChange={(event) => handleSingleMappingChange(field, event.target.value)}
                        >
                          <option value="">Nie importuj</option>
                          {preview.columns.map((column) => (
                            <option key={column.index} value={String(column.index)}>
                              {formatImportColumnOption(column, duplicateHeaders.has(column.header.trim()))}
                            </option>
                          ))}
                        </Select>
                      </div>
                    );
                  })}

                  {/* Etykiety mogą pochodzić z wielu kolumn (np. powtórzone Labels w Jirze) */}
                  <div className="grid items-start gap-2 py-2.5 sm:grid-cols-[12rem_minmax(0,1fr)]">
                    <div className="pt-2 text-sm text-text-primary">{IMPORT_FIELD_LABELS.labels}</div>
                    <div className="flex flex-col gap-2">
                      {mapping.labels.length === 0 ? (
                        <Select
                          aria-label="Kolumna dla pola Etykiety"
                          value=""
                          disabled={previewLoading || importing}
                          onChange={(event) => handleFirstLabelColumnChange(event.target.value)}
                        >
                          <option value="">Nie importuj</option>
                          {preview.columns.map((column) => (
                            <option key={column.index} value={String(column.index)}>
                              {formatImportColumnOption(column, duplicateHeaders.has(column.header.trim()))}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <>
                          {mapping.labels.map((columnIndex, slotIndex) => (
                            <div key={`${slotIndex}:${columnIndex}`} className="flex items-center gap-2">
                              <div className="min-w-0 flex-1">
                                <Select
                                  aria-label={`Kolumna etykiet ${slotIndex + 1}`}
                                  value={String(columnIndex)}
                                  disabled={previewLoading || importing}
                                  onChange={(event) => handleLabelColumnChange(slotIndex, event.target.value)}
                                >
                                  <option value="">Nie importuj</option>
                                  {preview.columns
                                    .filter(
                                      (column) =>
                                        column.index === columnIndex || !mapping.labels.includes(column.index),
                                    )
                                    .map((column) => (
                                      <option key={column.index} value={String(column.index)}>
                                        {formatImportColumnOption(column, duplicateHeaders.has(column.header.trim()))}
                                      </option>
                                    ))}
                                </Select>
                              </div>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                iconOnly
                                aria-label={`Usuń kolumnę etykiet ${slotIndex + 1}`}
                                disabled={previewLoading || importing}
                                onClick={() => handleRemoveLabelColumn(slotIndex)}
                              >
                                <X aria-hidden />
                              </Button>
                            </div>
                          ))}

                          {addingLabelSlot ? (
                            <div className="flex items-center gap-2">
                              <div className="min-w-0 flex-1">
                                <Select
                                  aria-label="Nowa kolumna etykiet"
                                  value=""
                                  disabled={previewLoading || importing}
                                  onChange={(event) => handleAddLabelColumn(event.target.value)}
                                >
                                  <option value="">Wybierz kolumnę</option>
                                  {unusedLabelColumns.map((column) => (
                                    <option key={column.index} value={String(column.index)}>
                                      {formatImportColumnOption(column, duplicateHeaders.has(column.header.trim()))}
                                    </option>
                                  ))}
                                </Select>
                              </div>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                iconOnly
                                aria-label="Anuluj dodawanie kolumny etykiet"
                                disabled={previewLoading || importing}
                                onClick={() => setAddingLabelSlot(false)}
                              >
                                <X aria-hidden />
                              </Button>
                            </div>
                          ) : null}

                          {!addingLabelSlot && mapping.labels.length < 20 && unusedLabelColumns.length > 0 ? (
                            <div>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                icon={<Plus aria-hidden />}
                                disabled={previewLoading || importing}
                                onClick={() => setAddingLabelSlot(true)}
                              >
                                Dodaj kolumnę etykiet
                              </Button>
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Dopasowanie statusów */}
              {preview.statuses.length > 0 ? (
                <div className="flex flex-col gap-3">
                  <h3 className="text-sm font-medium text-text-primary">Dopasowanie statusów</h3>
                  <div className="flex flex-col divide-y divide-border-subtle rounded-row border border-border-primary bg-bg-secondary/45 px-4">
                    {preview.statuses.map((item) => {
                      const selectedStateId = Object.hasOwn(statusMap, item.value)
                        ? (statusMap[item.value] ?? "")
                        : item.match === "NONE"
                          ? ""
                          : selectableStates.some((state) => state.id === item.stateId)
                            ? item.stateId
                            : "";
                      return (
                        <div
                          key={item.value}
                          className="grid items-center gap-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_15rem]"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-medium text-text-primary">
                              {item.value || "(pusta wartość)"}
                            </span>
                            <span className="text-xs text-text-secondary tabular-nums">
                              {formatRowCount(item.count)}
                            </span>
                            <Badge tone={item.match === "NONE" ? "warning" : "neutral"}>
                              {IMPORT_MATCH_KIND_LABELS[item.match]}
                            </Badge>
                          </div>
                          <Select
                            aria-label={`Status dla wartości ${item.value || "pusta wartość"}`}
                            value={selectedStateId}
                            disabled={previewLoading || importing}
                            onChange={(event) => handleStatusMapChange(item.value, event.target.value)}
                          >
                            <option value="">Status domyślny</option>
                            {selectableStates.map((state) => (
                              <option key={state.id} value={state.id}>
                                {state.name}
                              </option>
                            ))}
                          </Select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Dopasowanie osób */}
              {preview.assignees.length > 0 ? (
                <div className="flex flex-col gap-3">
                  <h3 className="text-sm font-medium text-text-primary">Dopasowanie osób</h3>
                  <div className="flex flex-col divide-y divide-border-subtle rounded-row border border-border-primary bg-bg-secondary/45 px-4">
                    {preview.assignees.map((item) => {
                      const selectedAccountId = Object.hasOwn(assigneeMap, item.value)
                        ? (assigneeMap[item.value] ?? "")
                        : item.accountId && members.some((member) => member.accountId === item.accountId)
                          ? item.accountId
                          : "";
                      return (
                        <div
                          key={item.value}
                          className="grid items-center gap-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_15rem]"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-medium text-text-primary">
                              {item.value || "(pusta wartość)"}
                            </span>
                            <span className="text-xs text-text-secondary tabular-nums">
                              {formatRowCount(item.count)}
                            </span>
                            <Badge tone={item.match === "NONE" ? "warning" : "neutral"}>
                              {IMPORT_MATCH_KIND_LABELS[item.match]}
                            </Badge>
                          </div>
                          <Select
                            aria-label={`Osoba dla wartości ${item.value || "pusta wartość"}`}
                            value={selectedAccountId}
                            disabled={previewLoading || importing}
                            onChange={(event) => handleAssigneeMapChange(item.value, event.target.value)}
                          >
                            <option value="">Bez osoby</option>
                            {members.map((member) => (
                              <option key={member.accountId} value={member.accountId}>
                                {formatMemberName(member)}
                              </option>
                            ))}
                          </Select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Nowe etykiety */}
              {newLabels.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-sm font-medium text-text-primary">Nowe etykiety</h3>
                    <span className="text-xs text-text-secondary">
                      Import utworzy w zespole: {formatNewLabelCount(newLabels.length)}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {newLabels.map((label) => (
                      <Badge key={label.name} tone="accent">
                        {label.name} ({label.count})
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Problemy */}
              {sortedProblems.length > 0 || preview.problemCount > 0 ? (
                <div className="flex flex-col gap-2">
                  <h3 className="text-sm font-medium text-text-primary">Problemy ({preview.problemCount})</h3>
                  <ul className="flex flex-col gap-1.5 rounded-row border border-border-primary bg-bg-secondary/45 px-4 py-3 text-sm">
                    {sortedProblems.map((problem, index) => (
                      <li
                        key={`${problem.line}:${problem.field ?? "none"}:${index}`}
                        className="flex items-start gap-2"
                      >
                        <Badge tone={problem.severity === "ERROR" ? "danger" : "warning"} className="mt-0.5 shrink-0">
                          {problem.severity === "ERROR" ? "Błąd" : "Ostrzeżenie"}
                        </Badge>
                        <span className="text-text-primary">{formatImportProblem(problem)}</span>
                      </li>
                    ))}
                    {preview.problemCount > sortedProblems.length ? (
                      <li className="pt-1 text-xs text-text-secondary">
                        i jeszcze {preview.problemCount - sortedProblems.length}
                      </li>
                    ) : null}
                  </ul>
                </div>
              ) : null}

              {/* Podgląd pierwszych wierszy */}
              {preview.rows.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-sm font-medium text-text-primary">Podgląd wierszy</h3>
                    {preview.rowCount > preview.rows.length ? (
                      <span className="text-xs text-text-secondary">
                        Pierwsze {Math.min(preview.rows.length, IMPORT_PREVIEW_ROWS)} z{" "}
                        {formatRowCount(preview.rowCount)}
                      </span>
                    ) : null}
                  </div>

                  <div className="overflow-x-auto rounded-row border border-border-primary bg-bg-secondary/45">
                    <table className="w-full min-w-[46rem] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-border-primary text-text-secondary">
                          <th className="px-3 py-2 font-medium">Wiersz</th>
                          <th className="px-3 py-2 font-medium">Tytuł</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                          <th className="px-3 py-2 font-medium">Priorytet</th>
                          <th className="px-3 py-2 font-medium">Osoba</th>
                          <th className="px-3 py-2 font-medium">Etykiety</th>
                          <th className="px-3 py-2 font-medium">Termin</th>
                          <th className="px-3 py-2 font-medium">Klucz</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle">
                        {preview.rows.map((row) => {
                          const rowState = stateById.get(row.stateId);
                          const assigneeName = row.assigneeAccountId
                            ? (memberNameByAccountId.get(row.assigneeAccountId) ?? "Osoba spoza zespołu")
                            : null;
                          return (
                            <tr
                              key={row.line}
                              className={cn(row.skipped ? "bg-danger/5 opacity-70" : "hover:bg-row-hover")}
                            >
                              <td className="px-3 py-2 text-text-secondary tabular-nums">{row.line}</td>
                              <td className="max-w-64 px-3 py-2 text-text-primary">
                                <div className="flex items-center gap-2">
                                  {row.skipped ? (
                                    <Badge tone="danger" className="shrink-0">
                                      Pominięty
                                    </Badge>
                                  ) : null}
                                  <span className="truncate">{row.title || "Brak tytułu"}</span>
                                </div>
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap text-text-secondary">
                                {rowState ? (
                                  <span className="inline-flex items-center gap-1.5">
                                    <StateIcon
                                      category={rowState.category}
                                      color={rowState.color}
                                      className="size-3.5"
                                    />
                                    <span>{rowState.name}</span>
                                  </span>
                                ) : (
                                  "Domyślny"
                                )}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">
                                <PriorityIcon priority={row.priority} showLabel />
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap text-text-secondary">
                                {assigneeName ?? <span className="text-text-tertiary">Brak</span>}
                              </td>
                              <td className="px-3 py-2">
                                {row.labels.length > 0 ? (
                                  <div className="flex flex-wrap gap-1">
                                    {row.labels.map((labelName) => (
                                      <Badge key={labelName} tone="neutral">
                                        {labelName}
                                      </Badge>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-text-tertiary">Brak</span>
                                )}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap text-text-secondary tabular-nums">
                                {row.dueDate ? (
                                  formatDueDate(row.dueDate, todayYmd)
                                ) : (
                                  <span className="text-text-tertiary">Brak</span>
                                )}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap text-text-secondary">
                                {row.externalKey ? (
                                  <span className="font-mono">{row.externalKey}</span>
                                ) : (
                                  <span className="text-text-tertiary">Brak</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              <div>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={preview.importableCount === 0 || previewLoading || importing}
                  onClick={() => void handleRunImport()}
                >
                  {importing ? "Importowanie…" : formatImportButtonLabel(preview.importableCount)}
                </Button>
              </div>
            </div>
          ) : null}
        </SettingSection>
      ) : null}

      <SettingSection title="Ostatnie importy" description="Historia importów zadań wykonanych w tym zespole.">
        {importsError ? <Banner tone="danger" message={importsError} /> : null}
        {undoError ? <Banner tone="danger" message={undoError} onDismiss={() => setUndoError(null)} /> : null}

        {importsLoading ? (
          <div className="flex flex-col gap-2" aria-busy="true">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : importsError ? null : imports.length === 0 ? (
          <p className="text-sm text-text-secondary">Ten zespół nie ma jeszcze żadnych importów.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {imports.map((batch) => {
              const authorName = memberNameByAccountId.get(batch.createdByAccountId) ?? "Osoba spoza zespołu";
              const undoneLabel = batch.undoneAt ? `Cofnięty ${formatDateTime(batch.undoneAt)}` : "Cofnięty";
              return (
                <div
                  key={batch.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-row border border-border-primary bg-bg-secondary/60 px-4 py-3"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-text-primary">{batch.fileName}</span>
                      <Badge tone="neutral">{IMPORT_SOURCE_LABELS[batch.source]}</Badge>
                      <Badge tone={batch.status === "UNDONE" ? "neutral" : "success"}>
                        {batch.status === "UNDONE" ? undoneLabel : "Zakończony"}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-text-secondary">
                      <span className="tabular-nums">{formatDateTime(batch.createdAt)}</span>
                      <span>{authorName}</span>
                      <span className="tabular-nums">{formatImportBatchCounts(batch)}</span>
                    </div>
                  </div>

                  {canManage && batch.status === "COMPLETED" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      icon={<Undo2 aria-hidden />}
                      disabled={undoing}
                      onClick={() => setUndoTarget(batch)}
                    >
                      Cofnij import
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {!canManage ? (
          <p className="text-xs text-text-tertiary">
            Importować zadania i cofać importy mogą osoby z uprawnieniem zarządzania zespołem.
          </p>
        ) : null}
      </SettingSection>

      <ConfirmDialog
        open={undoTarget !== null}
        onOpenChange={(open) => {
          if (!open && !undoing) setUndoTarget(null);
        }}
        title={undoTarget ? `Cofnąć import pliku ${undoTarget.fileName}?` : "Cofnąć import?"}
        description={undoTarget ? formatUndoImportDescription(undoTarget.activeIssueCount) : ""}
        confirmLabel={undoing ? "Cofanie…" : "Cofnij import"}
        danger
        onConfirm={() => void handleConfirmUndo()}
      />
    </>
  );
}
