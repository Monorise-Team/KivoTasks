/**
 * Testy jednostkowe tekstów SLA w interfejsie etapu 4e-2 (`sla-ui.ts`): odmiana, czas do terminu i formularz reguł.
 */
import { describe, expect, it } from "vitest";
import {
  buildSlaRuleDrafts,
  describeIssueSla,
  formatSlaRuleDuration,
  slaRulesChanged,
  slaRulesFromDrafts,
  validateSlaRuleDraft,
} from "@/app/app/sla-ui";

const sla = {
  startedAt: "2027-03-26T08:00:00.000Z",
  dueAt: "2027-03-26T12:00:00.000Z",
  breachedAt: null,
  status: "ON_TRACK" as const,
};

describe("SLA w interfejsie (etap 4e-2)", () => {
  it("opisuje czas do terminu, zagrożenie, przekroczenie i dotrzymanie po polsku", () => {
    const open = { sla, completedAt: null, canceledAt: null };
    expect(describeIssueSla(open, new Date("2027-03-26T09:00:00.000Z"))).toMatchObject({
      status: "ON_TRACK",
      label: "SLA 3 godz.",
    });
    expect(describeIssueSla(open, new Date("2027-03-26T11:30:00.000Z"))).toMatchObject({
      status: "AT_RISK",
      label: "SLA 30 min",
    });
    expect(describeIssueSla(open, new Date("2027-03-26T12:20:00.000Z"))).toMatchObject({
      status: "BREACHED",
      label: "SLA po terminie 20 min",
    });
    expect(
      describeIssueSla({ sla, completedAt: "2027-03-26T11:00:00.000Z", canceledAt: null }, new Date()),
    ).toMatchObject({ status: "MET", label: "SLA dotrzymane" });
    expect(describeIssueSla({ sla: null, completedAt: null, canceledAt: null })).toBeNull();
  });

  it("zamienia wiersze formularza na reguły tylko z poprawnymi liczbami i odmienia czas reguły", () => {
    const drafts = buildSlaRuleDrafts([{ priority: 1, unit: "HOURS", amount: 4 }]);
    expect(drafts.map((draft) => draft.enabled)).toEqual([true, false, false, false]);
    expect(slaRulesFromDrafts(drafts)).toEqual([{ priority: 1, unit: "HOURS", amount: 4 }]);

    const withHigh = drafts.map((draft) =>
      draft.priority === 2 ? { ...draft, enabled: true, unit: "BUSINESS_DAYS" as const, amount: "2" } : draft,
    );
    const rules = slaRulesFromDrafts(withHigh);
    expect(rules).toEqual([
      { priority: 1, unit: "HOURS", amount: 4 },
      { priority: 2, unit: "BUSINESS_DAYS", amount: 2 },
    ]);
    expect(slaRulesChanged([{ priority: 1, unit: "HOURS", amount: 4 }], rules!)).toBe(true);

    const tooLong = { ...withHigh[1]!, amount: "61" };
    expect(validateSlaRuleDraft(tooLong)).toBe("Podaj od 1 do 60 dni roboczych");
    expect(slaRulesFromDrafts([withHigh[0]!, tooLong])).toBeNull();

    expect(formatSlaRuleDuration({ unit: "HOURS", amount: 22 })).toBe("22 godziny");
    expect(formatSlaRuleDuration({ unit: "BUSINESS_DAYS", amount: 5 })).toBe("5 dni roboczych");
  });
});
