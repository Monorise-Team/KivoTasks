import { ApiError } from "@kivotasks/client";
import type { SlackChannelOption, TeamSlackChannel } from "@kivotasks/contracts";
import { describe, expect, it } from "vitest";
import {
  SLACK_CHANNEL_PAUSE_MESSAGES,
  SLACK_CONNECT_ERROR_MESSAGES,
  SLACK_LINK_NOT_CONNECTED_MESSAGE,
  SLACK_NOTIFICATION_EVENT_LABELS,
  filterSlackChannels,
  formatSlackLinkError,
  isSafeSlackMessageUrl,
  normalizeSlackNotificationEvents,
  resolveSlackConnectReturnToast,
  stripSearchParams,
  teamSlackChannelChanged,
  toggleSlackNotificationEvent,
  validateSlackChannelSelection,
} from "@/app/app/slack-ui";

describe("pomocniki powrotu ze Slacka (resolveSlackConnectReturnToast)", () => {
  it("mapuje parametry powrotu ze Slacka na powiadomienia toast", () => {
    expect(resolveSlackConnectReturnToast(null, null)).toBeNull();
    expect(resolveSlackConnectReturnToast("connected", null)).toEqual({
      title: "Połączono ze Slackiem",
      tone: "success",
    });
    expect(resolveSlackConnectReturnToast("error", "STATE")).toEqual({
      title: SLACK_CONNECT_ERROR_MESSAGES.STATE,
      tone: "danger",
    });
    expect(resolveSlackConnectReturnToast("error", "DENIED")).toEqual({
      title: SLACK_CONNECT_ERROR_MESSAGES.DENIED,
      tone: "danger",
    });
    expect(resolveSlackConnectReturnToast("error", "FORBIDDEN")).toEqual({
      title: SLACK_CONNECT_ERROR_MESSAGES.FORBIDDEN,
      tone: "danger",
    });
    expect(resolveSlackConnectReturnToast("error", "TAKEN")).toEqual({
      title: SLACK_CONNECT_ERROR_MESSAGES.TAKEN,
      tone: "danger",
    });
    expect(resolveSlackConnectReturnToast("error", "FAILED")).toEqual({
      title: SLACK_CONNECT_ERROR_MESSAGES.FAILED,
      tone: "danger",
    });
    expect(resolveSlackConnectReturnToast("error", "NIEZNANY")).toEqual({
      title: SLACK_CONNECT_ERROR_MESSAGES.FAILED,
      tone: "danger",
    });
    expect(resolveSlackConnectReturnToast("error", null)).toEqual({
      title: SLACK_CONNECT_ERROR_MESSAGES.FAILED,
      tone: "danger",
    });
  });

  it("czyści wskazane parametry z adresu URL i zostawia pozostałe", () => {
    expect(stripSearchParams("/settings/integrations", "slack=connected", ["slack", "reason"])).toBe(
      "/settings/integrations",
    );
    expect(
      stripSearchParams("/settings/integrations", new URLSearchParams("slack=error&reason=TAKEN&view=all"), [
        "slack",
        "reason",
      ]),
    ).toBe("/settings/integrations?view=all");
    expect(stripSearchParams("/settings/slack", "link=tok123&foo=bar", ["link"])).toBe("/settings/slack?foo=bar");
  });
});

describe("zdarzenia i wstrzymania kanału Slack", () => {
  it("udostępnia polskie etykiety zdarzeń i komunikaty wstrzymania", () => {
    expect(SLACK_NOTIFICATION_EVENT_LABELS).toEqual({
      ISSUE_CREATED: "Nowe zadanie",
      TRIAGE_CREATED: "Nowe zgłoszenie w triage",
      ISSUE_COMPLETED: "Zadanie zakończone (zrobione albo anulowane)",
      SLA_BREACHED: "Przekroczony termin SLA",
    });
    expect(SLACK_CHANNEL_PAUSE_MESSAGES.EXTERNALLY_SHARED).toContain("współdzielony z inną firmą");
    expect(SLACK_CHANNEL_PAUSE_MESSAGES.CHANNEL_UNAVAILABLE).toContain("niedostępny");
  });

  it("przełącza i normalizuje wybrane zdarzenia w stałej kolejności", () => {
    expect(normalizeSlackNotificationEvents(["SLA_BREACHED", "ISSUE_CREATED", "SLA_BREACHED"])).toEqual([
      "ISSUE_CREATED",
      "SLA_BREACHED",
    ]);
    expect(toggleSlackNotificationEvent(["ISSUE_CREATED"], "SLA_BREACHED", true)).toEqual([
      "ISSUE_CREATED",
      "SLA_BREACHED",
    ]);
    expect(toggleSlackNotificationEvent(["ISSUE_CREATED", "SLA_BREACHED"], "ISSUE_CREATED", false)).toEqual([
      "SLA_BREACHED",
    ]);
  });

  it("waliduje wybór przestrzeni, kanału i co najmniej jednego zdarzenia", () => {
    expect(validateSlackChannelSelection({ installationId: "", channelId: "C01", events: ["ISSUE_CREATED"] })).toBe(
      "Wybierz przestrzeń Slack.",
    );
    expect(validateSlackChannelSelection({ installationId: "inst-1", channelId: "", events: ["ISSUE_CREATED"] })).toBe(
      "Wybierz kanał Slack.",
    );
    expect(validateSlackChannelSelection({ installationId: "inst-1", channelId: "C01", events: [] })).toBe(
      "Wybierz co najmniej jedno zdarzenie.",
    );
    expect(
      validateSlackChannelSelection({ installationId: "inst-1", channelId: "C01", events: ["ISSUE_CREATED"] }),
    ).toBeNull();
  });

  it("wykrywa zmiany ustawień kanału oraz pozwala zapisać ponownie wstrzymany kanał", () => {
    const saved: TeamSlackChannel = {
      installationId: "inst-1",
      slackTeamName: "Acme",
      channelId: "C01",
      channelName: "magazyn",
      isPrivate: false,
      events: ["ISSUE_CREATED", "SLA_BREACHED"],
      pausedReason: null,
      pausedAt: null,
      updatedAt: "2026-12-15T10:00:00.000Z",
    };

    expect(
      teamSlackChannelChanged(saved, {
        installationId: "inst-1",
        channelId: "C01",
        events: ["SLA_BREACHED", "ISSUE_CREATED"],
      }),
    ).toBe(false);

    expect(
      teamSlackChannelChanged(saved, {
        installationId: "inst-1",
        channelId: "C02",
        events: ["ISSUE_CREATED", "SLA_BREACHED"],
      }),
    ).toBe(true);

    expect(
      teamSlackChannelChanged(saved, {
        installationId: "inst-1",
        channelId: "C01",
        events: ["ISSUE_CREATED"],
      }),
    ).toBe(true);

    expect(
      teamSlackChannelChanged(
        { ...saved, pausedReason: "CHANNEL_UNAVAILABLE", pausedAt: "2026-12-15T11:00:00.000Z" },
        {
          installationId: "inst-1",
          channelId: "C01",
          events: ["ISSUE_CREATED", "SLA_BREACHED"],
        },
      ),
    ).toBe(true);

    expect(teamSlackChannelChanged(null, { installationId: "inst-1", channelId: "", events: ["ISSUE_CREATED"] })).toBe(
      false,
    );
    expect(
      teamSlackChannelChanged(null, { installationId: "inst-1", channelId: "C01", events: ["ISSUE_CREATED"] }),
    ).toBe(true);
  });
});

describe("wyszukiwanie kanałów i walidacja linku wiadomości Slack", () => {
  const channels: SlackChannelOption[] = [
    { id: "C01", name: "magazyn-zadania", isPrivate: false },
    { id: "C02", name: "łódź-operacje", isPrivate: true },
    { id: "C03", name: "ogólne", isPrivate: false },
  ];

  it("filtruje kanały po nazwie z pominięciem # i polskich znaków", () => {
    expect(filterSlackChannels(channels, "")).toHaveLength(3);
    expect(filterSlackChannels(channels, "#magazyn").map((item) => item.id)).toEqual(["C01"]);
    expect(filterSlackChannels(channels, "LODZ").map((item) => item.id)).toEqual(["C02"]);
    expect(filterSlackChannels(channels, "ogolne").map((item) => item.id)).toEqual(["C03"]);
  });

  it("akceptuje wyłącznie bezpieczne adresy http i https dla linku wiadomości", () => {
    expect(isSafeSlackMessageUrl("https://acme.slack.com/archives/C01/p1734264000000100")).toBe(true);
    expect(isSafeSlackMessageUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeSlackMessageUrl(null)).toBe(false);
    expect(isSafeSlackMessageUrl(undefined)).toBe(false);
  });

  it("tłumaczy błąd 404 przy podglądzie linku połączenia konta Slack", () => {
    const notFound = new ApiError(404, { code: "NOT_FOUND", message: "Nie znaleziono", details: [] });
    expect(formatSlackLinkError(notFound, "Błąd")).toBe(SLACK_LINK_NOT_CONNECTED_MESSAGE);

    const conflict = new ApiError(409, {
      code: "CONFLICT",
      message: "To konto Slack jest już połączone z innym kontem KivoTasks.",
      details: [],
    });
    expect(formatSlackLinkError(conflict, "Błąd")).toBe("To konto Slack jest już połączone z innym kontem KivoTasks.");
  });
});
