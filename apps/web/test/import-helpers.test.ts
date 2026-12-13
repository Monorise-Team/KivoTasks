import { describe, expect, it } from "vitest";
import { ApiFailure } from "@/server/api";
import { parseImportCsv } from "@/server/import-csv";
import {
  buildImportPlan,
  type ImportTeamLabel,
  type ImportTeamMember,
  type ImportTeamState,
} from "@/server/import-helpers";

const STATES: readonly ImportTeamState[] = [
  { id: "019a0000-0000-7000-8000-000000000010", name: "Backlog", category: "BACKLOG", position: 0 },
  { id: "019a0000-0000-7000-8000-000000000011", name: "Do zrobienia", category: "UNSTARTED", position: 1 },
  { id: "019a0000-0000-7000-8000-000000000012", name: "W toku", category: "STARTED", position: 2 },
  { id: "019a0000-0000-7000-8000-000000000013", name: "Do przeglądu", category: "STARTED", position: 3 },
  { id: "019a0000-0000-7000-8000-000000000014", name: "Zrobione", category: "COMPLETED", position: 4 },
  { id: "019a0000-0000-7000-8000-000000000015", name: "Anulowane", category: "CANCELED", position: 5 },
];

const LABELS: readonly ImportTeamLabel[] = [{ id: "019a0000-0000-7000-8000-000000000020", name: "Magazyn" }];

const MEMBERS: readonly ImportTeamMember[] = [
  { accountId: "019a0000-0000-7000-8000-000000000030", firstName: "Anna", lastName: "Kowalska" },
  { accountId: "019a0000-0000-7000-8000-000000000031", firstName: "Piotr", lastName: "Żółty" },
];

const NOW = new Date("2026-12-13T12:00:00.000Z");

describe("Import CSV i Jiry: parsowanie i dopasowania (etap 4f-1)", () => {
  it("rozpoznaje eksport CSV z Jiry z wieloliniowym opisem, powtarzanymi kolumnami Labels, datami Jiry i statusami", () => {
    const jiraCsv = [
      "\uFEFFSummary,Issue key,Description,Status,Priority,Assignee,Labels,Labels,Custom field (Story Points),Due date,Created,Resolved",
      `"Naprawa wózka ""A1""",WH-101,"Pierwsza linia opisu\nDruga linia z , przecinkiem",To Do,Highest,Anna Kowalska,magazyn,pilne,3.5,20/Dec/26,10/Dec/26 2:30 PM,`,
      `Przegląd regałów,WH-102,Kontrola roczna,Code Review,Medium,Zolty Piotr,BHP; magazyn,,5,2026-12-28 10:00,01/Dec/26 9:00 AM,`,
      `Zamknięty audyt,WH-103,,Done,Low,Nieznana Osoba,Audyt,AUDYT,2,31.12.2026,05/Dec/26 10:00 AM,04/Dec/26 8:00 AM`,
      `,WH-104,Brak tytułu w wierszu,To Do,High,,,,,`,
    ].join("\r\n");

    const csv = parseImportCsv(jiraCsv);
    expect(csv.delimiter).toBe(",");
    expect(csv.rows).toHaveLength(4);

    const plan = buildImportPlan({
      fileName: "jira-export.csv",
      csv,
      states: STATES,
      labels: LABELS,
      members: MEMBERS,
      timeZone: "Europe/Warsaw",
      now: NOW,
    });

    expect(plan.preview.source).toBe("JIRA");
    expect(plan.preview.delimiter).toBe(",");
    expect(plan.preview.rowCount).toBe(4);
    expect(plan.preview.importableCount).toBe(3);
    expect(plan.preview.skippedCount).toBe(1);
    expect(plan.preview.mapping).toEqual({
      title: 0,
      description: 2,
      status: 3,
      priority: 4,
      assignee: 5,
      labels: [6, 7],
      dueDate: 9,
      estimate: 8,
      createdAt: 10,
      completedAt: 11,
      externalKey: 1,
    });

    // Dopasowanie statusów Jiry po kategorii (pierwszy status danej kategorii według pozycji)
    const statusByValue = new Map(plan.preview.statuses.map((s) => [s.value, s]));
    expect(statusByValue.get("To Do")).toMatchObject({ stateId: STATES[1]!.id, match: "CATEGORY", count: 2 });
    expect(statusByValue.get("Code Review")).toMatchObject({ stateId: STATES[2]!.id, match: "CATEGORY", count: 1 });
    expect(statusByValue.get("Done")).toMatchObject({ stateId: STATES[4]!.id, match: "CATEGORY", count: 1 });

    // Dopasowanie osób: Anna Kowalska (imię nazwisko), Zolty Piotr (nazwisko imię bez znaków), Nieznana Osoba -> NONE
    const assigneeByValue = new Map(plan.preview.assignees.map((a) => [a.value, a]));
    expect(assigneeByValue.get("Anna Kowalska")).toMatchObject({
      accountId: MEMBERS[0]!.accountId,
      match: "NAME",
    });
    expect(assigneeByValue.get("Zolty Piotr")).toMatchObject({
      accountId: MEMBERS[1]!.accountId,
      match: "NAME",
    });
    expect(assigneeByValue.get("Nieznana Osoba")).toMatchObject({ accountId: null, match: "NONE" });

    // Etykiety: "magazyn" dopasowane do istniejącej "Magazyn", pozostałe jako nowe z deduplikacją bez względu na wielkość liter
    const labelByName = new Map(plan.preview.labels.map((l) => [l.name, l]));
    expect(labelByName.get("Magazyn")).toEqual({ name: "Magazyn", count: 2, labelId: LABELS[0]!.id });
    expect(labelByName.get("pilne")).toEqual({ name: "pilne", count: 1, labelId: null });
    expect(labelByName.get("BHP")).toEqual({ name: "BHP", count: 1, labelId: null });
    expect(labelByName.get("Audyt")).toEqual({ name: "Audyt", count: 1, labelId: null });

    // Szczegóły sparsowanych zadań
    const [first, second, third] = plan.importableIssues;
    expect(first).toMatchObject({
      line: 2,
      title: 'Naprawa wózka "A1"',
      description: "Pierwsza linia opisu\nDruga linia z , przecinkiem",
      stateId: STATES[1]!.id,
      priority: 1,
      assigneeAccountId: MEMBERS[0]!.accountId,
      dueDate: "2026-12-20",
      estimate: 4,
      externalKey: "WH-101",
    });
    // 10/Dec/26 2:30 PM w Europe/Warsaw (CET = UTC+1) -> 13:30 UTC
    expect(first!.createdAt.toISOString()).toBe("2026-12-10T13:30:00.000Z");
    expect(first!.closedAt).toBeNull();

    expect(second).toMatchObject({
      line: 3,
      dueDate: "2026-12-28",
      priority: 3,
      assigneeAccountId: MEMBERS[1]!.accountId,
      externalKey: "WH-102",
    });

    // Resolved wcześniejsze niż Created -> używa Created
    expect(third!.createdAt.toISOString()).toBe("2026-12-05T09:00:00.000Z");
    expect(third!.closedAt?.toISOString()).toBe("2026-12-05T09:00:00.000Z");
    expect(third!.dueDate).toBe("2026-12-31");

    // Wiersz 5 pominięty z błędem braku tytułu
    expect(plan.preview.rows[3]).toMatchObject({ line: 5, title: "", skipped: true });
    expect(plan.preview.problems).toContainEqual({
      line: 5,
      field: "title",
      severity: "ERROR",
      message: "Brak tytułu",
    });
  });

  it("parsuje polski plik CSV ze średnikiem, ręcznym mapowaniem i ostrzeżeniami o błędnych polach", () => {
    const polishCsv = [
      "Tytuł;Opis;Stan;Priorytet;Osoba;Etykiety;Termin;Szacunek;Klucz",
      "Inwentaryzacja hali;Sprawdzić stan palet;W toku;Wysoki;Anna Kowalska;Magazyn, Nowa;15/01/2027;2,5;INV-1",
      "Zadanie z ostrzeżeniami;;Nieznany stan;KrytycznyX;;Etykieta;31.02.2026;150;INV-2",
      ";;;;;;;;",
    ].join("\n");

    const csv = parseImportCsv(polishCsv);
    expect(csv.delimiter).toBe(";");
    expect(csv.rows).toHaveLength(2);

    const plan = buildImportPlan({
      fileName: "polski.csv",
      csv,
      states: STATES,
      labels: LABELS,
      members: MEMBERS,
      timeZone: "Europe/Warsaw",
      now: NOW,
      statusMap: { "Nieznany stan": STATES[5]!.id },
    });

    expect(plan.preview.source).toBe("CSV");
    expect(plan.preview.delimiter).toBe(";");
    expect(plan.preview.importableCount).toBe(2);
    expect(plan.preview.skippedCount).toBe(0);

    const [first, second] = plan.importableIssues;
    expect(first).toMatchObject({
      title: "Inwentaryzacja hali",
      stateId: STATES[2]!.id,
      priority: 2,
      assigneeAccountId: MEMBERS[0]!.accountId,
      dueDate: "2027-01-15",
      estimate: 3,
      externalKey: "INV-1",
    });

    // Ręcznie dopasowany status -> CANCELED, błędne pola -> wartości domyślne + WARNING
    expect(second).toMatchObject({
      title: "Zadanie z ostrzeżeniami",
      stateId: STATES[5]!.id,
      priority: 0,
      dueDate: null,
      estimate: null,
      externalKey: "INV-2",
    });
    expect(plan.preview.statuses).toContainEqual({
      value: "Nieznany stan",
      count: 1,
      stateId: STATES[5]!.id,
      match: "MANUAL",
    });
    expect(plan.preview.statuses).toContainEqual({
      value: "W toku",
      count: 1,
      stateId: STATES[2]!.id,
      match: "NAME",
    });

    const warnings = plan.preview.problems.filter((p) => p.severity === "WARNING");
    expect(warnings.map((w) => w.field)).toEqual(["priority", "dueDate", "estimate"]);
  });

  it("odrzuca niepoprawny plik CSV (niezamknięty cudzysłów i brak danych) oraz sygnalizuje brak kolumny tytułu w podglądzie", () => {
    expect(() => parseImportCsv('Tytuł,Opis\n"Niezamknięty')).toThrowError(ApiFailure);
    expect(() => parseImportCsv("Tytuł,Opis\n")).toThrowError(ApiFailure);

    const csv = parseImportCsv("KolumnaA,KolumnaB\nwartosc1,wartosc2");
    const plan = buildImportPlan({
      fileName: "bez-tytulu.csv",
      csv,
      states: STATES,
      labels: LABELS,
      members: MEMBERS,
      timeZone: "Europe/Warsaw",
      now: NOW,
    });

    expect(plan.preview.mapping.title).toBeNull();
    expect(plan.preview.importableCount).toBe(0);
    expect(plan.preview.skippedCount).toBe(1);
    expect(plan.preview.rows[0]?.skipped).toBe(true);
    expect(plan.preview.problems).toEqual([
      { line: 1, field: "title", severity: "ERROR", message: "Wybierz kolumnę z tytułem zadania" },
    ]);
  });
});
