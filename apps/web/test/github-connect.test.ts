import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAppJwt,
  deleteAppInstallation,
  exchangeUserCode,
  getInstallationToken,
  getRepositoryPullRequest,
  GithubApiError,
  resetGithubInstallationTokenCacheForTests,
  userCanAccessInstallation,
} from "@/server/github-app";
import {
  createGithubConnectState,
  GITHUB_CONNECT_STATE_TTL_MS,
  verifyGithubConnectState,
} from "@/server/github-connect-state";

const ORG_A = "019a0000-0000-7000-8000-000000000010";
const ORG_B = "019a0000-0000-7000-8000-000000000020";
const ACC_A = "019a0000-0000-7000-8000-000000000101";
const ACC_B = "019a0000-0000-7000-8000-000000000102";

const SAVED_ENV_KEYS = [
  "GITHUB_CONNECT_STATE_SECRET",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_API_URL",
  "GITHUB_WEB_URL",
] as const;

const originalEnv = Object.fromEntries(SAVED_ENV_KEYS.map((key) => [key, process.env[key]]));

function restoreEnv() {
  for (const key of SAVED_ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

afterEach(() => {
  restoreEnv();
  resetGithubInstallationTokenCacheForTests();
  vi.restoreAllMocks();
});

describe("podpisany state połączenia z GitHubem (github-connect-state)", () => {
  it("przechodzi round trip i odrzuca zmodyfikowany podpis, wygaśnięcie, inne konto, inną firmę i inny nonce", () => {
    process.env.GITHUB_CONNECT_STATE_SECRET = "sekret-state-tylko-do-testow-32-znaki";
    const now = new Date("2026-12-13T12:00:00.000Z");

    const created = createGithubConnectState({ organizationId: ORG_A, accountId: ACC_A }, now);
    expect(created.expiresAt.getTime()).toBe(now.getTime() + GITHUB_CONNECT_STATE_TTL_MS);

    expect(
      verifyGithubConnectState(
        created.state,
        { organizationId: ORG_A, accountId: ACC_A, nonce: created.nonce },
        new Date(now.getTime() + 60_000),
      ),
    ).toBe(true);

    // Zmodyfikowany podpis: pierwszy znak, bo ostatni znak base64url ma dwa bity bez znaczenia
    const [payloadPart, signaturePart] = created.state.split(".") as [string, string];
    const tamperedSig = `${signaturePart.startsWith("A") ? "B" : "A"}${signaturePart.slice(1)}`;
    expect(
      verifyGithubConnectState(
        `${payloadPart}.${tamperedSig}`,
        { organizationId: ORG_A, accountId: ACC_A, nonce: created.nonce },
        now,
      ),
    ).toBe(false);

    // Wygasły state (dokładnie w chwili wygaśnięcia i po niej)
    expect(
      verifyGithubConnectState(
        created.state,
        { organizationId: ORG_A, accountId: ACC_A, nonce: created.nonce },
        created.expiresAt,
      ),
    ).toBe(false);
    expect(
      verifyGithubConnectState(
        created.state,
        { organizationId: ORG_A, accountId: ACC_A, nonce: created.nonce },
        new Date(created.expiresAt.getTime() + 1_000),
      ),
    ).toBe(false);

    // Inne konto, inna firma, inny nonce
    expect(
      verifyGithubConnectState(created.state, { organizationId: ORG_A, accountId: ACC_B, nonce: created.nonce }, now),
    ).toBe(false);
    expect(
      verifyGithubConnectState(created.state, { organizationId: ORG_B, accountId: ACC_A, nonce: created.nonce }, now),
    ).toBe(false);
    expect(
      verifyGithubConnectState(created.state, { organizationId: ORG_A, accountId: ACC_A, nonce: "inny-nonce" }, now),
    ).toBe(false);

    // Zniekształcone wejścia nie rzucają wyjątku
    for (const invalid of ["", "tylko-jedna-czesc", "a.b.c", "!!!.???", "."]) {
      expect(
        verifyGithubConnectState(invalid, { organizationId: ORG_A, accountId: ACC_A, nonce: created.nonce }, now),
      ).toBe(false);
    }
  });
});

describe("GitHub App JWT i klient API (github-app)", () => {
  it("podpisuje JWT RS256 kluczem prywatnym z GITHUB_APP_PRIVATE_KEY (base64 PEM) i przechodzi weryfikację kluczem publicznym", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    process.env.GITHUB_APP_PRIVATE_KEY = Buffer.from(privatePem, "utf8").toString("base64");
    process.env.GITHUB_APP_CLIENT_ID = "Iv23liTestClientId";

    const now = new Date("2026-12-13T12:00:00.000Z");
    const jwt = createAppJwt(now);
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);

    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8")) as Record<string, unknown>;
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as Record<string, unknown>;

    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    const nowSec = Math.floor(now.getTime() / 1000);
    expect(payload).toEqual({
      iat: nowSec - 60,
      exp: nowSec + 9 * 60,
      iss: "Iv23liTestClientId",
    });

    const verified = createVerify("RSA-SHA256")
      .update(`${headerPart}.${payloadPart}`)
      .verify(publicKey, Buffer.from(signaturePart, "base64url"));
    expect(verified).toBe(true);
  });

  it("buforuje token instalacji, sprawdza dostęp użytkownika i poprawnie traktuje 404 dla PR i usunięcia instalacji", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    process.env.GITHUB_APP_PRIVATE_KEY = Buffer.from(privatePem, "utf8").toString("base64");
    process.env.GITHUB_APP_CLIENT_ID = "Iv23liTestClientId";
    process.env.GITHUB_APP_CLIENT_SECRET = "sekret-klienta-github-test";
    process.env.GITHUB_API_URL = "https://api.github.test";
    process.env.GITHUB_WEB_URL = "https://github.test";

    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.test/app/installations/42/access_tokens") {
        return new Response(JSON.stringify({ token: "ghs_test_token", expires_at: expiresAt }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://api.github.test/user/installations")) {
        return new Response(JSON.stringify({ total_count: 1, installations: [{ id: 42 }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://github.test/login/oauth/access_token") {
        return new Response(JSON.stringify({ error: "bad_verification_code" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.test/repos/acme/skaner/pulls/999") {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (url === "https://api.github.test/app/installations/42") {
        return new Response(null, { status: 404 });
      }
      return new Response(null, { status: 500 });
    });

    expect(await getInstallationToken(42n)).toBe("ghs_test_token");
    expect(await getInstallationToken(42n)).toBe("ghs_test_token");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    expect(await userCanAccessInstallation("ghu_user_token", 42n)).toBe(true);
    expect(await userCanAccessInstallation("ghu_user_token", 99n)).toBe(false);

    await expect(exchangeUserCode("zly-kod")).rejects.toBeInstanceOf(GithubApiError);
    expect(await getRepositoryPullRequest(42n, "acme/skaner", 999)).toBeNull();
    await expect(deleteAppInstallation(42n)).resolves.toBeUndefined();
  });
});
