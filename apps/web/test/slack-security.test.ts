import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { config } from "@/server/config";
import { createSlackLinkToken, SLACK_LINK_TOKEN_TTL_MS, verifySlackLinkToken } from "@/server/slack-link-token";
import { computeSlackSignature, verifySlackSignature } from "@/server/slack-signature";
import {
  decryptSlackToken,
  decryptSlackTokenWith,
  encryptSlackToken,
  encryptSlackTokenWith,
  parseSlackKeyring,
} from "@/server/slack-tokens";

const ORG_A = "019a0000-0000-7000-8000-000000000010";
const ORG_B = "019a0000-0000-7000-8000-000000000020";
const INSTALLATION_A = "019a0000-0000-7000-8000-000000000301";
const INSTALLATION_B = "019a0000-0000-7000-8000-000000000302";

const SAVED_ENV_KEYS = [
  "SLACK_STATE_SECRET",
  "SLACK_TOKEN_ENCRYPTION_KEYS",
  "SLACK_REDIRECT_URL",
  "KIVOTASKS_APP_URL",
] as const;
const originalEnv = Object.fromEntries(SAVED_ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of SAVED_ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function keyEntry(id: string): string {
  return `${id}:${randomBytes(32).toString("base64")}`;
}

describe("podpis żądań Slacka", () => {
  const secret = "sekret-podpisywania-tylko-do-testow";
  const body = "token=x&team_id=T0123ABCD&command=%2Fkivotasks&text=Wymiana+skanera";
  const now = new Date("2026-12-15T12:00:00Z");
  const timestamp = String(Math.floor(now.getTime() / 1000));

  it("przyjmuje poprawny podpis i odrzuca zmienioną treść, inny sekret i stary znacznik czasu", () => {
    const signature = computeSlackSignature(secret, timestamp, body);
    expect(signature).toMatch(/^v0=[0-9a-f]{64}$/);
    expect(verifySlackSignature({ secret, timestamp, signature, rawBody: body, now })).toBe(true);
    expect(verifySlackSignature({ secret, timestamp, signature, rawBody: new TextEncoder().encode(body), now })).toBe(
      true,
    );

    expect(verifySlackSignature({ secret, timestamp, signature, rawBody: `${body}&x=1`, now })).toBe(false);
    expect(verifySlackSignature({ secret: "inny-sekret", timestamp, signature, rawBody: body, now })).toBe(false);
    const sixMinutesLater = new Date(now.getTime() + 6 * 60_000);
    expect(verifySlackSignature({ secret, timestamp, signature, rawBody: body, now: sixMinutesLater })).toBe(false);
    const sixMinutesEarlier = new Date(now.getTime() - 6 * 60_000);
    expect(verifySlackSignature({ secret, timestamp, signature, rawBody: body, now: sixMinutesEarlier })).toBe(false);
  });

  it("odrzuca brakujące i źle zbudowane nagłówki bez wyjątku", () => {
    const signature = computeSlackSignature(secret, timestamp, body);
    expect(verifySlackSignature({ secret, timestamp: null, signature, rawBody: body, now })).toBe(false);
    expect(verifySlackSignature({ secret, timestamp, signature: undefined, rawBody: body, now })).toBe(false);
    expect(verifySlackSignature({ secret, timestamp: "12a", signature, rawBody: body, now })).toBe(false);
    expect(verifySlackSignature({ secret, timestamp, signature: signature.slice(0, -2), rawBody: body, now })).toBe(
      false,
    );
    expect(
      verifySlackSignature({ secret, timestamp, signature: signature.replace("v0=", "v1="), rawBody: body, now }),
    ).toBe(false);
    expect(verifySlackSignature({ secret: "", timestamp, signature, rawBody: body, now })).toBe(false);
  });
});

describe("szyfrowanie tokenów Slacka", () => {
  const contextA = { organizationId: ORG_A, installationId: INSTALLATION_A, field: "bot_token" as const };

  it("odszyfrowuje tylko w tej samej firmie, instalacji i polu", () => {
    const ring = parseSlackKeyring([keyEntry("k1")])!;
    const token = "xoxb-test-tylko-do-testow";
    const stored = encryptSlackTokenWith(ring, token, contextA);
    expect(stored.startsWith("v1.k1.")).toBe(true);
    expect(stored).not.toContain(token);
    expect(decryptSlackTokenWith(ring, stored, contextA)).toBe(token);

    expect(() => decryptSlackTokenWith(ring, stored, { ...contextA, organizationId: ORG_B })).toThrow();
    expect(() => decryptSlackTokenWith(ring, stored, { ...contextA, installationId: INSTALLATION_B })).toThrow();
    expect(() => decryptSlackTokenWith(ring, stored, { ...contextA, field: "refresh_token" })).toThrow();

    const parts = stored.split(".");
    parts[4] = parts[4]!.slice(0, 8);
    expect(() => decryptSlackTokenWith(ring, parts.join("."), contextA)).toThrow();
  });

  it("wymiana klucza: nowy klucz szyfruje, stary nadal odszyfrowuje", () => {
    const oldEntry = keyEntry("old");
    const oldRing = parseSlackKeyring([oldEntry])!;
    const stored = encryptSlackTokenWith(oldRing, "xoxe-1-test", contextA);
    const rotated = parseSlackKeyring([keyEntry("new"), oldEntry])!;
    expect(rotated.activeKeyId).toBe("new");
    expect(decryptSlackTokenWith(rotated, stored, contextA)).toBe("xoxe-1-test");
    expect(encryptSlackTokenWith(rotated, "xoxe-1-test", contextA).startsWith("v1.new.")).toBe(true);
  });

  it("odrzuca błędne klucze i bez kluczy zwraca 503", () => {
    expect(() => parseSlackKeyring(["k1:krótki"])).toThrow(/32 bajtami/);
    expect(() => parseSlackKeyring([keyEntry("k1"), keyEntry("k1")])).toThrow(/Powtórzony/);
    expect(parseSlackKeyring([])).toBeNull();

    delete process.env.SLACK_TOKEN_ENCRYPTION_KEYS;
    expect(() => encryptSlackToken("xoxb-test", contextA)).toThrow(expect.objectContaining({ status: 503 }));

    process.env.SLACK_TOKEN_ENCRYPTION_KEYS = keyEntry("env1");
    const stored = encryptSlackToken("xoxb-test", contextA);
    expect(decryptSlackToken(stored, contextA)).toBe("xoxb-test");
    expect(() => decryptSlackToken(stored, { ...contextA, installationId: INSTALLATION_B })).toThrow(
      expect.objectContaining({ status: 500 }),
    );
  });
});

describe("token „Połącz konto”", () => {
  const subject = { slackTeamId: "T0123ABCD", slackUserId: "U0456EFGH", slackUserName: "jan" };
  const now = new Date("2026-12-15T12:00:00Z");

  it("jest ważny 10 minut i mówi, której przestrzeni i osoby dotyczy", () => {
    process.env.SLACK_STATE_SECRET = "sekret-stanu-slack-tylko-do-testow";
    const token = createSlackLinkToken(subject, now);
    const verified = verifySlackLinkToken(token, new Date(now.getTime() + 60_000));
    expect(verified).toEqual({ ...subject, expiresAt: new Date(now.getTime() + SLACK_LINK_TOKEN_TTL_MS) });
    expect(verifySlackLinkToken(token, new Date(now.getTime() + SLACK_LINK_TOKEN_TTL_MS))).toBeNull();
  });

  it("odrzuca podmieniony token, inny sekret i brak sekretu", () => {
    process.env.SLACK_STATE_SECRET = "sekret-stanu-slack-tylko-do-testow";
    const token = createSlackLinkToken(subject, now);
    const [payload, signature] = token.split(".") as [string, string];
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString("utf8")), u: "U0999ZZZZ" }),
    ).toString("base64url");
    expect(verifySlackLinkToken(`${forged}.${signature}`, now)).toBeNull();
    expect(verifySlackLinkToken(`${token}.x`, now)).toBeNull();
    expect(verifySlackLinkToken("", now)).toBeNull();

    process.env.SLACK_STATE_SECRET = "inny-sekret-stanu";
    expect(verifySlackLinkToken(token, now)).toBeNull();
    delete process.env.SLACK_STATE_SECRET;
    expect(verifySlackLinkToken(token, now)).toBeNull();
    expect(() => createSlackLinkToken(subject, now)).toThrow();
  });

  it("czyści nazwę osoby ze Slacka i odrzuca złe identyfikatory", () => {
    process.env.SLACK_STATE_SECRET = "sekret-stanu-slack-tylko-do-testow";
    const token = createSlackLinkToken({ ...subject, slackUserName: "  jan\u0007  " }, now);
    expect(verifySlackLinkToken(token, now)?.slackUserName).toBe("jan");
    expect(() => createSlackLinkToken({ ...subject, slackTeamId: "acme" }, now)).toThrow();
  });
});

describe("adres powrotu z autoryzacji Slacka", () => {
  const fallback = "http://kivotasks.localhost:3500/api/integrations/slack/callback";

  it("domyślnie wskazuje trasę KivoTasks, a SLACK_REDIRECT_URL przyjmuje tylko HTTPS", () => {
    process.env.KIVOTASKS_APP_URL = "http://kivotasks.localhost:3500";
    delete process.env.SLACK_REDIRECT_URL;
    expect(config.slackRedirectUrl).toBe(fallback);

    process.env.SLACK_REDIRECT_URL = " https://localhost:3797/slack/oauth/callback ";
    expect(config.slackRedirectUrl).toBe("https://localhost:3797/slack/oauth/callback");

    for (const value of [
      "http://localhost:3797/slack/oauth/callback",
      "https://localhost:3797/slack/oauth/callback#x",
      "https://anna:haslo@localhost:3797/slack/oauth/callback",
      "nie-adres",
    ]) {
      process.env.SLACK_REDIRECT_URL = value;
      expect(config.slackRedirectUrl).toBe(fallback);
    }
  });
});
