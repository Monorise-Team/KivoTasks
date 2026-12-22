import { afterEach, describe, expect, it } from "vitest";
import { createSlackConnectState, verifySlackConnectState } from "@/server/slack-connect-state";
import { createSlackLinkToken } from "@/server/slack-link-token";
import {
  buildChannelNotificationMessage,
  buildCreatedIssueEphemeralMessage,
  buildLinkUnfurlBlocks,
  buildSlackAccountLinkUrl,
  buildSlackIssueModalView,
  buildSlackLinkAccountBlocks,
  buildSlackMessagePermalink,
  buildThreadReplyMessage,
  decodeSlackModalMetadata,
  encodeSlackModalMetadata,
  extractInitialIssueTitle,
  extractSlackModalValues,
  parseKivotasksIssueUrl,
  SLACK_MODAL_ACTIONS,
  SLACK_MODAL_BLOCKS,
} from "@/server/slack-modal";
import { computeSlackOutboxBackoffMs } from "@/server/slack-outbox-job";

const APP_URL = "https://kivotasks.monorise.studio";
const ORIGINAL_STATE_SECRET = process.env.SLACK_STATE_SECRET;

afterEach(() => {
  if (ORIGINAL_STATE_SECRET === undefined) delete process.env.SLACK_STATE_SECRET;
  else process.env.SLACK_STATE_SECRET = ORIGINAL_STATE_SECRET;
});

describe("pomocniki Block Kit, adresów i stanu OAuth Slacka", () => {
  it("buduje okno Nowe zadanie, zachowuje wartości i parsuje stan formularza", () => {
    const metadata = {
      channelId: "C0MAGAZYN",
      messageTs: "1734250000.123456",
      permalink: "https://acme.slack.com/archives/C0MAGAZYN/p1734250000123456",
      fromShortcut: true,
    };
    const view = buildSlackIssueModalView({
      teams: [{ id: "019a0000-0000-7000-8000-000000000001", key: "MAG", name: "Magazyn" }],
      selectedTeamId: "019a0000-0000-7000-8000-000000000001",
      assignees: [{ accountId: "019a0000-0000-7000-8000-000000000002", name: "Anna Magazynowa" }],
      title: extractInitialIssueTitle("\n  Pierwsza linia\nDruga linia"),
      description: "Treść",
      priority: 2,
      includeReplyInThread: true,
      replyInThreadChecked: true,
      metadata,
    });

    expect(view.title.text).toBe("Nowe zadanie");
    expect(view.submit?.text).toBe("Utwórz");
    expect(decodeSlackModalMetadata(view.private_metadata)).toEqual(metadata);

    const parsed = extractSlackModalValues({
      [SLACK_MODAL_BLOCKS.team]: {
        [SLACK_MODAL_ACTIONS.team]: { selected_option: { value: "019a0000-0000-7000-8000-000000000001" } },
      },
      [SLACK_MODAL_BLOCKS.title]: {
        [SLACK_MODAL_ACTIONS.title]: { value: "  Wymiana skanera  " },
      },
      [SLACK_MODAL_BLOCKS.priority]: {
        [SLACK_MODAL_ACTIONS.priority]: { selected_option: { value: "1" } },
      },
      [SLACK_MODAL_BLOCKS.replyInThread]: {
        [SLACK_MODAL_ACTIONS.replyInThread]: { selected_options: [{ value: "reply" }] },
      },
    });
    expect(parsed).toEqual({
      teamId: "019a0000-0000-7000-8000-000000000001",
      title: "Wymiana skanera",
      description: null,
      priority: 1,
      priorityValid: true,
      assigneeAccountId: null,
      replyInThread: true,
    });
  });

  it("rozpoznaje linki do zadań na originie aplikacji i buduje permalinki Slacka", () => {
    expect(parseKivotasksIssueUrl(`${APP_URL}/issue/MAG-12`, APP_URL)).toEqual({
      key: "MAG",
      number: 12,
      url: `${APP_URL}/issue/MAG-12`,
    });
    expect(parseKivotasksIssueUrl("https://evil.example/issue/MAG-12", APP_URL)).toBeNull();
    expect(
      buildSlackMessagePermalink({ teamDomain: "acme", channelId: "C0MAGAZYN", messageTs: "1734250000.123456" }),
    ).toBe("https://acme.slack.com/archives/C0MAGAZYN/p1734250000123456");
    expect(buildSlackAccountLinkUrl(APP_URL, "tok.123")).toBe(`${APP_URL}/settings/slack?link=tok.123`);
    expect(buildSlackLinkAccountBlocks(`${APP_URL}/settings/slack?link=tok.123`)).toHaveLength(2);
    expect(encodeSlackModalMetadata({ channelId: "C0MAGAZYN", permalink: "http://evil.test/x" })).toBe(
      '{"c":"C0MAGAZYN"}',
    );
  });

  it("składa powiadomienia kanału, odpowiedzi w wątku i podglądy linków z ucieczką znaków mrkdwn", () => {
    const channelMsg = buildChannelNotificationMessage(
      "SLA_BREACHED",
      {
        identifier: "MAG-7",
        title: "Sprawdź <@U123> & paletę",
        stateName: "W toku",
        priority: 1,
        assigneeName: "Anna Magazynowa",
      },
      APP_URL,
    );
    expect(channelMsg.text).toBe("Przekroczony termin SLA: MAG-7 Sprawdź <@U123> & paletę");
    const serializedChannel = JSON.stringify(channelMsg.blocks);
    expect(serializedChannel).toContain("Otwórz w KivoTasks");
    expect(serializedChannel).toContain("&lt;@U123&gt; &amp; paletę");

    const ephemeral = buildCreatedIssueEphemeralMessage({ identifier: "MAG-7", title: "Test" }, APP_URL);
    expect(ephemeral.text).toBe("Utworzono zadanie MAG-7: Test");

    const reply = buildThreadReplyMessage({ identifier: "MAG-7", title: "Test" }, APP_URL);
    expect(reply.text).toBe("Zadanie MAG-7: Test");

    const unfurl = buildLinkUnfurlBlocks(
      { identifier: "MAG-7", title: "Test", stateName: "Do zrobienia", priority: 2, assigneeName: null },
      APP_URL,
    );
    const serializedUnfurl = JSON.stringify(unfurl);
    expect(serializedUnfurl).toContain("Wysoki");
    expect(serializedUnfurl).toContain("Nieprzypisane");
  });

  it("oddziela podpisany stan OAuth od tokenu Połącz konto i liczy wykładnicze opóźnienie kolejki", () => {
    process.env.SLACK_STATE_SECRET = "sekret-stanu-slack-unit-test";
    const now = new Date("2026-12-15T12:00:00.000Z");
    const actor = {
      organizationId: "019a0000-0000-7000-8000-000000000010",
      accountId: "019a0000-0000-7000-8000-000000000020",
    };

    const created = createSlackConnectState(actor, now);
    expect(verifySlackConnectState(created.state, { ...actor, nonce: created.nonce }, now)).toBe(true);
    expect(verifySlackConnectState(created.state, { ...actor, nonce: "zly-nonce" }, now)).toBe(false);

    // Token „Połącz konto” ma inny przedrostek celu i nie przechodzi weryfikacji stanu OAuth
    const linkToken = createSlackLinkToken(
      { slackTeamId: "T0123ABCD", slackUserId: "U0456EFGH", slackUserName: "jan" },
      now,
    );
    expect(verifySlackConnectState(linkToken, { ...actor, nonce: created.nonce }, now)).toBe(false);

    expect(computeSlackOutboxBackoffMs(0)).toBe(30_000);
    expect(computeSlackOutboxBackoffMs(1)).toBe(60_000);
    expect(computeSlackOutboxBackoffMs(6)).toBe(1_920_000);
    expect(computeSlackOutboxBackoffMs(7)).toBe(3_600_000);
    expect(computeSlackOutboxBackoffMs(12)).toBe(3_600_000);
  });
});
