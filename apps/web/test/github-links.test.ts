import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  automationEventForPullRequestState,
  chooseForwardTargetState,
  computeDefaultAutomationStateId,
  detectPullRequestIssueLinks,
  GITHUB_WEBHOOK_MAX_BYTES,
  isMeaningfulPullRequestAction,
  parseGithubPullRequestUrl,
  resolveTeamGithubAutomationRules,
  verifyGithubWebhookSignature,
  type AutomationWorkflowState,
} from "@/server/github-links";
import { handleGithubWebhookRequest } from "@/server/github-webhook";

function sign(body: string | Uint8Array, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

describe("detectPullRequestIssueLinks", () => {
  it("wykrywa identyfikatory z gałęzi, tytułu i opisu z poszanowaniem granic słów", () => {
    const links = detectPullRequestIssueLinks({
      headBranch: "feature/MAG-12_scanner-and-mag-13-wymiana",
      title: "xmag-99 mag-123 [FIN-4] MAG-14a MAG-05",
      body: "Refs MAG-15 oraz nieznany XYZ-1.",
      teamKeys: ["MAG", "FIN"],
    });

    expect(links).toEqual([
      { teamKey: "MAG", number: 12, kind: "CLOSES", source: "BRANCH" },
      { teamKey: "MAG", number: 13, kind: "CLOSES", source: "BRANCH" },
      { teamKey: "MAG", number: 123, kind: "REFERENCES", source: "TITLE" },
      { teamKey: "FIN", number: 4, kind: "REFERENCES", source: "TITLE" },
      { teamKey: "MAG", number: 15, kind: "REFERENCES", source: "DESCRIPTION" },
    ]);
  });

  it("rozpoznaje słowa zamykające (PL i EN, z dwukropkiem i listami) i odróżnia je od zwykłych odniesień", () => {
    const links = detectPullRequestIssueLinks({
      headBranch: "chore/cleanup",
      title: "Fixes: mag-1, MAG-2 and MAG-3; Refs MAG-4",
      body: [
        "closes MAG-5",
        "Resolved: MAG-6",
        "Naprawia MAG-7, zamyka: MAG-8",
        "prefix MAG-9",
        "Part of MAG-10",
        "Dotyczy MAG-11",
        "Fix MAG-12\nMAG-13",
      ].join("\n"),
      teamKeys: ["MAG"],
    });

    expect(links).toEqual([
      { teamKey: "MAG", number: 1, kind: "CLOSES", source: "TITLE" },
      { teamKey: "MAG", number: 2, kind: "CLOSES", source: "TITLE" },
      { teamKey: "MAG", number: 3, kind: "CLOSES", source: "TITLE" },
      { teamKey: "MAG", number: 4, kind: "REFERENCES", source: "TITLE" },
      { teamKey: "MAG", number: 5, kind: "CLOSES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 6, kind: "CLOSES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 7, kind: "CLOSES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 8, kind: "CLOSES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 9, kind: "REFERENCES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 10, kind: "REFERENCES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 11, kind: "REFERENCES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 12, kind: "CLOSES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 13, kind: "REFERENCES", source: "DESCRIPTION" },
    ]);
  });

  it("zachowuje silniejszy rodzaj (CLOSES ponad REFERENCES) i pierwsze źródło dla tego rodzaju", () => {
    const links = detectPullRequestIssueLinks({
      headBranch: "mag-1-skaner",
      title: "Fixes MAG-1, Refs MAG-2, Refs MAG-3",
      body: "Fixes MAG-2, Refs MAG-1, Dotyczy MAG-3",
      teamKeys: ["MAG"],
    });

    expect(links).toEqual([
      { teamKey: "MAG", number: 1, kind: "CLOSES", source: "BRANCH" },
      { teamKey: "MAG", number: 2, kind: "CLOSES", source: "DESCRIPTION" },
      { teamKey: "MAG", number: 3, kind: "REFERENCES", source: "TITLE" },
    ]);
  });

  it("ogranicza wynik do 20 pierwszych unikalnych zadań w kolejności gałąź, tytuł, opis", () => {
    const bodyIssues = Array.from({ length: 25 }, (_, i) => `Refs MAG-${i + 2}`).join(", ");
    const links = detectPullRequestIssueLinks({
      headBranch: "mag-1-start",
      title: "Refs MAG-2",
      body: `${bodyIssues}. Fixes MAG-2. Fixes MAG-26.`,
      teamKeys: ["MAG"],
    });

    expect(links).toHaveLength(20);
    expect(links[0]).toEqual({ teamKey: "MAG", number: 1, kind: "CLOSES", source: "BRANCH" });
    expect(links[1]).toEqual({ teamKey: "MAG", number: 2, kind: "CLOSES", source: "DESCRIPTION" });
    expect(links.at(-1)).toEqual({ teamKey: "MAG", number: 20, kind: "REFERENCES", source: "DESCRIPTION" });
    expect(links.some((item) => item.number >= 21)).toBe(false);
  });
});

describe("verifyGithubWebhookSignature i strażniki żądania webhooka", () => {
  const secret = "test-webhook-secret";

  it("akceptuje poprawny podpis HMAC SHA-256 i odrzuca błędny, ucięty lub brakujący", () => {
    const body = Buffer.from('{"zen":"keep it logically awesome"}', "utf8");
    const valid = sign(body, secret);

    expect(verifyGithubWebhookSignature(body, valid, secret)).toBe(true);
    expect(verifyGithubWebhookSignature(body, valid.toUpperCase(), secret)).toBe(true);
    expect(verifyGithubWebhookSignature(body, sign(body, "other-secret"), secret)).toBe(false);
    expect(verifyGithubWebhookSignature(Buffer.from('{"zen":"tampered"}', "utf8"), valid, secret)).toBe(false);
    expect(verifyGithubWebhookSignature(body, valid.slice(0, -2), secret)).toBe(false);
    expect(verifyGithubWebhookSignature(body, "sha1=deadbeef", secret)).toBe(false);
    expect(verifyGithubWebhookSignature(body, null, secret)).toBe(false);
    expect(verifyGithubWebhookSignature(body, valid, "")).toBe(false);
  });

  it("odpowiada 503 bez sekretu, 413 ponad 2 MiB, 401 przy złym podpisie i 400 przy braku nagłówków", async () => {
    const payload = JSON.stringify({ zen: "ok" });
    const previousSecret = process.env.GITHUB_WEBHOOK_SECRET;

    try {
      delete process.env.GITHUB_WEBHOOK_SECRET;
      const unconfigured = await handleGithubWebhookRequest(
        new NextRequest("http://kivo.localhost:3500/api/integrations/github/webhook", {
          method: "POST",
          body: payload,
        }),
      );
      expect(unconfigured.status).toBe(503);

      process.env.GITHUB_WEBHOOK_SECRET = secret;

      const tooLargeHeader = await handleGithubWebhookRequest(
        new NextRequest("http://kivo.localhost:3500/api/integrations/github/webhook", {
          method: "POST",
          headers: { "content-length": String(GITHUB_WEBHOOK_MAX_BYTES + 1) },
          body: payload,
        }),
      );
      expect(tooLargeHeader.status).toBe(413);

      const tooLargeStream = await handleGithubWebhookRequest(
        new NextRequest("http://kivo.localhost:3500/api/integrations/github/webhook", {
          method: "POST",
          body: "a".repeat(GITHUB_WEBHOOK_MAX_BYTES + 16),
        }),
      );
      expect(tooLargeStream.status).toBe(413);

      const badSig = await handleGithubWebhookRequest(
        new NextRequest("http://kivo.localhost:3500/api/integrations/github/webhook", {
          method: "POST",
          headers: {
            "x-hub-signature-256": sign(payload, "wrong"),
            "x-github-event": "ping",
            "x-github-delivery": "del-1",
          },
          body: payload,
        }),
      );
      expect(badSig.status).toBe(401);

      const missingHeaders = await handleGithubWebhookRequest(
        new NextRequest("http://kivo.localhost:3500/api/integrations/github/webhook", {
          method: "POST",
          headers: {
            "x-hub-signature-256": sign(payload, secret),
            "x-github-event": "ping",
          },
          body: payload,
        }),
      );
      expect(missingHeaders.status).toBe(400);
    } finally {
      if (previousSecret === undefined) {
        delete process.env.GITHUB_WEBHOOK_SECRET;
      } else {
        process.env.GITHUB_WEBHOOK_SECRET = previousSecret;
      }
    }
  });
});

describe("parseGithubPullRequestUrl", () => {
  it("parsuje poprawne adresy pull requestów i odrzuca pozostałe", () => {
    expect(parseGithubPullRequestUrl("https://github.com/Acme/Skaner/pull/7")).toEqual({
      owner: "Acme",
      repo: "Skaner",
      fullName: "Acme/Skaner",
      number: 7,
    });
    expect(parseGithubPullRequestUrl("https://GITHUB.COM/acme/skaner.web/pull/42/files?w=1#diff-1")).toEqual({
      owner: "acme",
      repo: "skaner.web",
      fullName: "acme/skaner.web",
      number: 42,
    });
    expect(parseGithubPullRequestUrl("http://github.com/acme/skaner/pull/7")).toBeNull();
    expect(parseGithubPullRequestUrl("https://github.com/acme/skaner/issues/7")).toBeNull();
    expect(parseGithubPullRequestUrl("https://evil-github.com/acme/skaner/pull/7")).toBeNull();
    expect(parseGithubPullRequestUrl("https://github.com/acme/skaner/pull/0")).toBeNull();
  });
});

describe("automatyczne statusy (domyślne reguły i ruch tylko do przodu)", () => {
  const states: readonly AutomationWorkflowState[] = [
    { id: "st-triage", name: "Triage", category: "TRIAGE", position: 0 },
    { id: "st-backlog", name: "Backlog", category: "BACKLOG", position: 1 },
    { id: "st-todo", name: "Do zrobienia", category: "UNSTARTED", position: 2 },
    { id: "st-progress", name: "W toku", category: "STARTED", position: 3 },
    { id: "st-review", name: "Do przeglądu", category: "STARTED", position: 4 },
    { id: "st-done", name: "Zrobione", category: "COMPLETED", position: 5 },
    { id: "st-canceled", name: "Anulowane", category: "CANCELED", position: 6 },
  ];

  it("wylicza domyślne cele zespołu oraz rozwiązuje reguły DEFAULT, NONE i STATE", () => {
    expect(computeDefaultAutomationStateId("DRAFT", states)).toBe("st-progress");
    expect(computeDefaultAutomationStateId("READY", states)).toBe("st-review");
    expect(computeDefaultAutomationStateId("MERGED", states)).toBe("st-done");

    const rules = resolveTeamGithubAutomationRules(states, [
      { event: "DRAFT", stateId: null },
      { event: "READY", stateId: "st-archived-missing" },
    ]);
    expect(rules).toEqual([
      { event: "DRAFT", mode: "NONE", stateId: null, effectiveStateId: null },
      { event: "READY", mode: "STATE", stateId: "st-archived-missing", effectiveStateId: null },
      { event: "MERGED", mode: "DEFAULT", stateId: null, effectiveStateId: "st-done" },
    ]);
  });

  it("przesuwa status wyłącznie do przodu i nigdy nie rusza TRIAGE, COMPLETED ani CANCELED", () => {
    const byId = new Map(states.map((s) => [s.id, s]));

    // Do przodu między kategoriami i w obrębie STARTED (wyższe position)
    expect(chooseForwardTargetState(byId.get("st-backlog")!, byId.get("st-progress")!)).toEqual(
      byId.get("st-progress"),
    );
    expect(chooseForwardTargetState(byId.get("st-progress")!, byId.get("st-review")!)).toEqual(byId.get("st-review"));
    expect(chooseForwardTargetState(byId.get("st-review")!, byId.get("st-done")!)).toEqual(byId.get("st-done"));

    // Wstecz lub ten sam status -> brak zmiany
    expect(chooseForwardTargetState(byId.get("st-review")!, byId.get("st-progress")!)).toBeNull();
    expect(chooseForwardTargetState(byId.get("st-progress")!, byId.get("st-todo")!)).toBeNull();
    expect(chooseForwardTargetState(byId.get("st-progress")!, byId.get("st-progress")!)).toBeNull();

    // TRIAGE, COMPLETED i CANCELED nigdy się nie ruszają
    expect(chooseForwardTargetState(byId.get("st-triage")!, byId.get("st-progress")!)).toBeNull();
    expect(chooseForwardTargetState(byId.get("st-done")!, byId.get("st-review")!)).toBeNull();
    expect(chooseForwardTargetState(byId.get("st-canceled")!, byId.get("st-done")!)).toBeNull();

    // Cel w CANCELED lub TRIAGE nie jest dozwolony
    expect(chooseForwardTargetState(byId.get("st-progress")!, byId.get("st-canceled")!)).toBeNull();
    expect(chooseForwardTargetState(byId.get("st-backlog")!, byId.get("st-triage")!)).toBeNull();
  });

  it("mapuje stan i akcję pull requesta na zdarzenia automatyzacji", () => {
    expect(automationEventForPullRequestState("DRAFT")).toBe("DRAFT");
    expect(automationEventForPullRequestState("OPEN")).toBe("READY");
    expect(automationEventForPullRequestState("MERGED")).toBe("MERGED");
    expect(automationEventForPullRequestState("CLOSED")).toBeNull();

    expect(isMeaningfulPullRequestAction("opened", "OPEN")).toBe(true);
    expect(isMeaningfulPullRequestAction("ready_for_review", "OPEN")).toBe(true);
    expect(isMeaningfulPullRequestAction("converted_to_draft", "DRAFT")).toBe(true);
    expect(isMeaningfulPullRequestAction("closed", "MERGED")).toBe(true);
    expect(isMeaningfulPullRequestAction("closed", "CLOSED")).toBe(false);
    expect(isMeaningfulPullRequestAction("edited", "OPEN")).toBe(false);
    expect(isMeaningfulPullRequestAction("synchronize", "OPEN")).toBe(false);
  });
});
