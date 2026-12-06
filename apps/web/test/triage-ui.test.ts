import type { WorkflowState } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import { parseAppRoute } from "@/app/app/app-views";
import {
  formatTriagePendingCount,
  pickDefaultAcceptStateId,
  resolveTriageShortcut,
  selectableAcceptStates,
  toRequesterIssueListQuery,
} from "@/app/app/triage-ui";

function state(id: string, category: WorkflowState["category"], position: number): WorkflowState {
  return {
    id,
    organizationId: "org-acme",
    teamId: "team-prd",
    name: id,
    category,
    color: "gray",
    position,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };
}

describe("pomocniki triage", () => {
  it("odmienia liczbę zgłoszeń i rozpoznaje skróty 1, 2 i 3", () => {
    expect(formatTriagePendingCount(0)).toBe("0 zgłoszeń");
    expect(formatTriagePendingCount(1)).toBe("1 zgłoszenie");
    expect(formatTriagePendingCount(3)).toBe("3 zgłoszenia");
    expect(formatTriagePendingCount(12)).toBe("12 zgłoszeń");
    expect(formatTriagePendingCount(22)).toBe("22 zgłoszenia");
    expect(resolveTriageShortcut("1")).toBe("accept");
    expect(resolveTriageShortcut("2")).toBe("duplicate");
    expect(resolveTriageShortcut("3")).toBe("decline");
    expect(resolveTriageShortcut("4")).toBeNull();
  });

  it("przyjmuje domyślnie do pierwszego statusu „Do zrobienia” i nigdy do triage", () => {
    const states = [
      state("triage", "TRIAGE", 0),
      state("backlog", "BACKLOG", 1),
      state("todo", "UNSTARTED", 2),
      state("done", "COMPLETED", 3),
    ];
    expect(selectableAcceptStates(states).map((item) => item.id)).toEqual(["backlog", "todo", "done"]);
    expect(pickDefaultAcceptStateId(states)).toBe("todo");
    expect(pickDefaultAcceptStateId([state("triage", "TRIAGE", 0), state("backlog", "BACKLOG", 1)])).toBe("backlog");
    expect(pickDefaultAcceptStateId([state("triage", "TRIAGE", 0)])).toBe("");
  });

  it("buduje zapytanie „Moje zgłoszenia” tylko z filtrów, które serwer z nim łączy", () => {
    expect(
      toRequesterIssueListQuery(
        { sort: "updated", stateCategory: "TRIAGE", q: "  CSV ", includeCompleted: true },
        "c1",
      ),
    ).toEqual({
      requester: "me",
      sort: "updated",
      limit: 50,
      stateCategory: "TRIAGE",
      q: "CSV",
      includeCompleted: true,
      cursor: "c1",
    });
    expect(toRequesterIssueListQuery({ sort: "priority", stateCategory: "", q: "", includeCompleted: false })).toEqual({
      requester: "me",
      sort: "priority",
      limit: 50,
    });
  });

  it("rozpoznaje trasy kolejki triage i moich zgłoszeń", () => {
    expect(parseAppRoute("/teams/prd/triage")).toEqual({ kind: "team-triage", teamKey: "PRD" });
    expect(parseAppRoute("/my-issues/requests")).toEqual({ kind: "my-requests" });
    expect(parseAppRoute("/app/my-issues/requests")).toEqual({ kind: "my-requests" });
  });
});
