import "server-only";
import { MULTIPART_CONTENT_LENGTH_OVERHEAD_BYTES } from "./attachment-helpers";

const list = (value: string | undefined, fallback = "") =>
  (value ?? fallback)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const parseEventFeedIntervalMs = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const trimmed = value.trim();
  if (!/^(0|[1-9][0-9]*)$/.test(trimmed)) return 0;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : 0;
};

const parseBoolean = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return fallback;
};

const parsePositiveSafeInt = (value: string | undefined, fallback: number): number => {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  if (!/^[1-9][0-9]*$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * Limit bufora treści w `apps/web/next.config.ts` (`experimental.proxyClientMaxBodySize: "27mb"`,
 * czyli 27 MiB = 28 311 552 B). Maksymalny rozmiar pliku nie może przekroczyć tej wartości
 * pomniejszonej o narzut nagłówków `multipart/form-data`.
 */
export const PROXY_CLIENT_MAX_BODY_SIZE_BYTES = 27 * 1024 * 1024; // 28_311_552

/** Maksymalny bezpieczny limit pojedynczego załącznika w ramach limitu proxy Next.js. */
export const MAX_ALLOWED_ATTACHMENT_MAX_BYTES =
  PROXY_CLIENT_MAX_BODY_SIZE_BYTES - MULTIPART_CONTENT_LENGTH_OVERHEAD_BYTES;

/** Domyślny interwał zadania w tle synchronizacji cykli: 10 minut. */
export const DEFAULT_CYCLES_INTERVAL_MS = 600_000;

/** Domyślny interwał zadania w tle archiwum zadań: 1 godzina. */
export const DEFAULT_ARCHIVE_INTERVAL_MS = 3_600_000;

/** Domyślny interwał zadania w tle SLA (etap 4e): 5 minut. */
export const DEFAULT_SLA_INTERVAL_MS = 300_000;

/** Domyślny interwał zadania w tle kolejki wiadomości Slacka (etap 4h): 5 sekund. */
export const DEFAULT_SLACK_OUTBOX_INTERVAL_MS = 5_000;
/** Domyślny interwał pętli wysyłki e-maili o wpisach w skrzynce przez Core (K-14): 10 sekund. */
export const DEFAULT_INBOX_EMAIL_INTERVAL_MS = 10_000;
/** Domyślny interwał zadania w tle przypomnień o terminach zadań (K-14): 5 minut. */
export const DEFAULT_DUE_REMINDERS_INTERVAL_MS = 300_000;
/** Domyślny interwał zadania w tle liczników czasu pracy (5 min, K-09). */
export const DEFAULT_TIMER_INTERVAL_MS = 300_000;
/** Domyślny interwał zadania w tle list przyjęć i odejść (30 s, K-07, ADR-0123). */
export const DEFAULT_PERSON_LISTS_INTERVAL_MS = 30_000;

/** Co ile domyślnie sprawdzać zlecenia usunięcia danych osób (15 sekund). */
export const DEFAULT_PERSON_REMOVALS_INTERVAL_MS = 15_000;

/** Co ile domyślnie pytać Core o zlecone eksporty danych firmy (5 minut); zwykle budzi je zdarzenie. */
export const DEFAULT_DATA_EXPORTS_INTERVAL_MS = 5 * 60_000;
/** Co ile domyślnie pytać Core o zlecone usunięcia danych firm (5 minut); zwykle budzi je zdarzenie. */
export const DEFAULT_DATA_DELETIONS_INTERVAL_MS = 5 * 60_000;

/** Domyślny maksymalny rozmiar pojedynczego załącznika: 25 MB. */
export const DEFAULT_ATTACHMENT_MAX_BYTES = 26_214_400;

/** Domyślny interwał przeliczania zużycia miejsca na pliki (24 h, K-22, ADR-0121). */
export const DEFAULT_STORAGE_USAGE_INTERVAL_MS = 86_400_000;

/** Domyślny odstęp wysyłki zmian projektów i czasu na projektach do HiraHR i FynraFinance (5 min, K-19, ADR-0128). */
export const DEFAULT_PROJECT_EVENTS_INTERVAL_MS = 5 * 60_000;

let attachmentMaxBytesClampWarned = false;

/** Resetuje jednorazowe ostrzeżenie o obcięciu `KIVOTASKS_ATTACHMENT_MAX_BYTES` (do testów). */
export function resetConfigWarningsForTests(): void {
  attachmentMaxBytesClampWarned = false;
}

/** Ustawienia serwera ze zmiennych środowiskowych (lokalnie `.env.local`, tworzy go `pnpm setup:env`). */
export const config = {
  /** Baza kivo_tasks, rola aplikacji kivo_tasks_app (bez omijania RLS). */
  get databaseUrl() {
    return process.env.DATABASE_URL ?? "";
  },
  /** Dodatkowe adresy aplikacji, które mogą wołać API z tokenem. */
  get allowedOrigins() {
    return list(process.env.KIVOTASKS_ALLOWED_ORIGINS);
  },
  /** Najniższa obsługiwana wersja aplikacji na telefon, np. `1.2.0`; puste nic nie blokuje (ADR-0047). */
  get mobileMinVersion() {
    return (process.env.KIVOTASKS_MOBILE_MIN_VERSION ?? "").trim();
  },

  // ── Logowanie przez MonoriseCore (ADR-0103) ────────────────────────────────────────────────────────
  /** Serwer logowania Core (wystawca tokenów), np. https://auth.monorise.studio. */
  get coreAuthUrl() {
    return process.env.CORE_AUTH_URL ?? "http://localhost:3100";
  },
  /** Core API, np. https://api.monorise.studio. */
  get coreApiUrl() {
    return process.env.CORE_API_URL ?? "http://localhost:3200";
  },
  /** Aplikacja w przeglądarce (BFF), np. https://kivotasks.monorise.studio. */
  get appUrl() {
    return process.env.KIVOTASKS_APP_URL ?? "http://kivotasks.localhost:3500";
  },
  /** API KivoTasks, odbiorca tokenów z Core, np. https://kivo.monorise.studio. */
  get apiUrl() {
    return process.env.KIVOTASKS_API_URL ?? "http://kivo.localhost:3500";
  },
  get oauthClientId() {
    return process.env.KIVOTASKS_OAUTH_CLIENT_ID ?? "kivotasks-web";
  },
  /** Sekret klienta z Core (lokalnie z `pnpm oauth:seed` w MonoriseCore). */
  get oauthClientSecret() {
    return process.env.KIVOTASKS_OAUTH_CLIENT_SECRET ?? "";
  },
  /** Sekret szyfrujący sesje (co najmniej 32 znaki); przy wymianie „nowy,stary”. */
  get sessionSecrets() {
    return list(process.env.KIVOTASKS_SESSION_SECRET);
  },
  /** Klucze publiczne Core wpisane na stałe (JWKS w JSON) zamiast pobierania z Core: testy. */
  get coreJwks() {
    return process.env.KIVOTASKS_CORE_JWKS ?? "";
  },
  /** Interwał odpytywania kanału zdarzeń Core w ms (0 wyłącza; domyślnie 5000, a w testach 0). */
  get eventFeedIntervalMs() {
    const fallback = process.env.NODE_ENV === "test" ? 0 : 5000;
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_EVENT_FEED_INTERVAL_MS, fallback);
  },
  /** Interwał zadania w tle cykli w ms (domyślnie 600000 = 10 min; 0 wyłącza). */
  get cyclesIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_CYCLES_INTERVAL_MS, DEFAULT_CYCLES_INTERVAL_MS);
  },
  /** Interwał zadania w tle archiwum zadań w ms (domyślnie 3600000 = 1 h; 0 wyłącza). */
  get archiveIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_ARCHIVE_INTERVAL_MS, DEFAULT_ARCHIVE_INTERVAL_MS);
  },
  /** Interwał zadania w tle SLA w ms (domyślnie 300000 = 5 min; 0 wyłącza). */
  get slaIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_SLA_INTERVAL_MS, DEFAULT_SLA_INTERVAL_MS);
  },
  /** Interwał zadania w tle kolejki wiadomości Slacka w ms (domyślnie 5000 = 5 s; 0 wyłącza). */
  get slackOutboxIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_SLACK_OUTBOX_INTERVAL_MS, DEFAULT_SLACK_OUTBOX_INTERVAL_MS);
  },
  /**
   * Interwał pętli wysyłki e-maili o wpisach w skrzynce w ms (domyślnie 10000 = 10 s; 0 wyłącza pętlę i wysyłkę
   * zaraz po zapisie, np. w testach).
   */
  get inboxEmailIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_INBOX_EMAIL_INTERVAL_MS, DEFAULT_INBOX_EMAIL_INTERVAL_MS);
  },
  /** Interwał zadania w tle przypomnień o terminach zadań w ms (domyślnie 300000 = 5 min; 0 wyłącza). */
  get dueRemindersIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_DUE_REMINDERS_INTERVAL_MS, DEFAULT_DUE_REMINDERS_INTERVAL_MS);
  },
  /** Interwał zadania w tle liczników czasu pracy w ms (zatrzymanie po 12 h; domyślnie 300000 = 5 min; 0 wyłącza). */
  get timerIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_TIMER_INTERVAL_MS, DEFAULT_TIMER_INTERVAL_MS);
  },
  /** Interwał zadania w tle list przyjęć i odejść w ms (domyślnie 30000 = 30 s; 0 wyłącza). */
  get personListsIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_PERSON_LISTS_INTERVAL_MS, DEFAULT_PERSON_LISTS_INTERVAL_MS);
  },
  /** Co ile sprawdzać zlecenia usunięcia danych osób w ms (K-26, ADR-0120; domyślnie 15000 = 15 s; 0 wyłącza). */
  get personRemovalsIntervalMs() {
    return parseEventFeedIntervalMs(
      process.env.KIVOTASKS_PERSON_REMOVALS_INTERVAL_MS,
      DEFAULT_PERSON_REMOVALS_INTERVAL_MS,
    );
  },
  /** Co ile pytać Core o zlecone eksporty danych firmy w ms (K-26, ADR-0120; domyślnie 300000 = 5 min; 0 wyłącza). */
  get dataExportsIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_DATA_EXPORTS_INTERVAL_MS, DEFAULT_DATA_EXPORTS_INTERVAL_MS);
  },
  /** Co ile pytać Core o zlecone usunięcia danych firm w ms (K-26, ADR-0120; domyślnie 300000 = 5 min; 0 wyłącza). */
  get dataDeletionsIntervalMs() {
    return parseEventFeedIntervalMs(
      process.env.KIVOTASKS_DATA_DELETIONS_INTERVAL_MS,
      DEFAULT_DATA_DELETIONS_INTERVAL_MS,
    );
  },
  /** Co ile wysyłać zmiany projektów i czasu na projektach w ms (K-19, ADR-0128; domyślnie 300000 = 5 min; 0 wyłącza). */
  get projectEventsIntervalMs() {
    return parseEventFeedIntervalMs(
      process.env.KIVOTASKS_PROJECT_EVENTS_INTERVAL_MS,
      DEFAULT_PROJECT_EVENTS_INTERVAL_MS,
    );
  },
  /** Interwał ponawiania wysyłki outboxu zdarzeń do Core w ms (0 wyłącza; domyślnie 5000, a w testach 0). */
  get outboxIntervalMs() {
    const fallback = process.env.NODE_ENV === "test" ? 0 : 5000;
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_OUTBOX_INTERVAL_MS, fallback);
  },

  // ── Magazyn plików zgodny z S3 (etap 2b, ADR-0103) ────────────────────────────────────────────────
  /** Adres punktu końcowego S3 (pusty = domyślny AWS S3; lokalnie http://127.0.0.1:9036 dla MinIO). */
  get s3Endpoint() {
    return process.env.KIVOTASKS_S3_ENDPOINT?.trim() || "";
  },
  /** Region S3 (domyślnie eu-central-1). */
  get s3Region() {
    return process.env.KIVOTASKS_S3_REGION?.trim() || "eu-central-1";
  },
  /** Nazwa zasobnika (bucket) na załączniki. */
  get s3Bucket() {
    return process.env.KIVOTASKS_S3_BUCKET?.trim() || "kivo-tasks-attachments";
  },
  /** Czy wymuszać adresowanie ścieżkowe S3 (`true` dla lokalnego MinIO, domyślnie `false`). */
  get s3ForcePathStyle() {
    return parseBoolean(process.env.KIVOTASKS_S3_FORCE_PATH_STYLE, false);
  },
  /** Statyczny klucz dostępu S3 (oba puste = domyślny łańcuch poświadczeń AWS, np. rola IAM). */
  get s3AccessKeyId() {
    return process.env.KIVOTASKS_S3_ACCESS_KEY_ID?.trim() || "";
  },
  /** Statyczny sekret dostępu S3 (oba puste = domyślny łańcuch poświadczeń AWS, np. rola IAM). */
  get s3SecretAccessKey() {
    return process.env.KIVOTASKS_S3_SECRET_ACCESS_KEY?.trim() || "";
  },
  /** Maksymalny rozmiar pojedynczego załącznika w bajtach (domyślnie 25 MB; maks. limit proxy minus narzut multipart). */
  get attachmentMaxBytes() {
    const configured = parsePositiveSafeInt(process.env.KIVOTASKS_ATTACHMENT_MAX_BYTES, DEFAULT_ATTACHMENT_MAX_BYTES);
    if (configured > MAX_ALLOWED_ATTACHMENT_MAX_BYTES) {
      if (!attachmentMaxBytesClampWarned) {
        attachmentMaxBytesClampWarned = true;
        console.warn(
          `[kivotasks.config] KIVOTASKS_ATTACHMENT_MAX_BYTES (${configured} B) przekracza limit proxy Next.js (${PROXY_CLIENT_MAX_BODY_SIZE_BYTES} B minus narzut multipart); ograniczono do ${MAX_ALLOWED_ATTACHMENT_MAX_BYTES} B.`,
        );
      }
      return MAX_ALLOWED_ATTACHMENT_MAX_BYTES;
    }
    return configured;
  },
  /** Interwał przeliczania zużycia miejsca na pliki w ms (domyślnie 86400000 = 24 h; 0 wyłącza). */
  get storageUsageIntervalMs() {
    return parseEventFeedIntervalMs(process.env.KIVOTASKS_STORAGE_USAGE_INTERVAL_MS, DEFAULT_STORAGE_USAGE_INTERVAL_MS);
  },

  // ── Integracja z GitHubem (etap 4g, ADR-0112) ─────────────────────────────────────────────────────
  /** Sekret podpisu HMAC SHA-256 webhooków GitHub (`X-Hub-Signature-256`; pusty = nieskonfigurowany, 503). */
  get githubWebhookSecret() {
    return process.env.GITHUB_WEBHOOK_SECRET?.trim() || "";
  },
  /** Numer aplikacji GitHub tego środowiska (lokalnie zapisuje go `pnpm github:app`). */
  get githubAppId() {
    return process.env.GITHUB_APP_ID?.trim() || "";
  },
  /** Krótka nazwa aplikacji z adresu `github.com/apps/<slug>` (strona instalacji). */
  get githubAppSlug() {
    return process.env.GITHUB_APP_SLUG?.trim() || "";
  },
  /** Identyfikator klienta aplikacji: wystawca JWT aplikacji i wymiana kodu na token osoby. */
  get githubClientId() {
    return process.env.GITHUB_APP_CLIENT_ID?.trim() || "";
  },
  /** Sekret klienta aplikacji (tylko na serwerze; wymiana kodu na token osoby). */
  get githubClientSecret() {
    return process.env.GITHUB_APP_CLIENT_SECRET?.trim() || "";
  },
  /**
   * Klucz prywatny aplikacji w PEM. Zmienna `GITHUB_APP_PRIVATE_KEY` zawiera PEM zakodowany w base64
   * (tak zapisuje go `pnpm github:app`) albo PEM z `\n` zamiast końców linii. Niepoprawna wartość = brak klucza.
   */
  get githubPrivateKey() {
    const raw = process.env.GITHUB_APP_PRIVATE_KEY?.trim() || "";
    if (!raw) return "";
    if (raw.startsWith("-----BEGIN")) return raw.replace(/\\n/g, "\n");
    const decoded = Buffer.from(raw, "base64").toString("utf8").trim();
    return decoded.startsWith("-----BEGIN") ? `${decoded}\n` : "";
  },
  /** Sekret podpisu jednorazowego `state` przy „Połącz z GitHubem” (osobny od sekretów GitHuba). */
  get githubConnectStateSecret() {
    return process.env.GITHUB_CONNECT_STATE_SECRET?.trim() || "";
  },
  /** Adres GitHub REST API (w testach podmieniany na lokalny serwer). */
  get githubApiUrl() {
    return (process.env.GITHUB_API_URL?.trim() || "https://api.github.com").replace(/\/+$/, "");
  },
  /** Adres strony GitHuba: instalacja aplikacji i wymiana kodu na token osoby (w testach podmieniany). */
  get githubWebUrl() {
    return (process.env.GITHUB_WEB_URL?.trim() || "https://github.com").replace(/\/+$/, "");
  },
  /** Połączenie z GitHubem jest możliwe: są wszystkie ustawienia aplikacji i sekret webhooka. */
  get githubAppConfigured() {
    return Boolean(
      this.githubWebhookSecret &&
      this.githubAppId &&
      this.githubAppSlug &&
      this.githubClientId &&
      this.githubClientSecret &&
      this.githubPrivateKey &&
      this.githubConnectStateSecret,
    );
  },

  // ── Integracja ze Slackiem (etap 4h, ADR-0114) ────────────────────────────────────────────────────
  /** Sekret podpisywania aplikacji Slack (`X-Slack-Signature`, wersja `v0`; pusty = nieskonfigurowany, 503). */
  get slackSigningSecret() {
    return process.env.SLACK_SIGNING_SECRET?.trim() || "";
  },
  /** Sekret HMAC naszych tokenów: link „Połącz konto” ze Slacka i `state` przy „Połącz ze Slackiem” (4h-2). */
  get slackStateSecret() {
    return process.env.SLACK_STATE_SECRET?.trim() || "";
  },
  /**
   * Klucze szyfrowania tokenów Slacka (AES-256-GCM) w formacie `id:base64,id:base64` (32 bajty każdy). Pierwszy
   * szyfruje, wszystkie odszyfrowują, więc klucz da się wymienić bez przestoju (jak klucze pól w HiraHR).
   */
  get slackTokenEncryptionKeys(): readonly string[] {
    return (process.env.SLACK_TOKEN_ENCRYPTION_KEYS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  },
  /** Identyfikator klienta aplikacji Slack (OAuth, etap 4h-2). */
  get slackClientId() {
    return process.env.SLACK_CLIENT_ID?.trim() || "";
  },
  /** Sekret klienta aplikacji Slack (wymiana kodu OAuth i odświeżanie tokenów, etap 4h-2). */
  get slackClientSecret() {
    return process.env.SLACK_CLIENT_SECRET?.trim() || "";
  },
  /**
   * Adres powrotu z autoryzacji Slacka (OAuth `redirect_uri`). Domyślnie `<KIVOTASKS_APP_URL>/api/integrations/slack/callback`.
   * Slack przyjmuje tylko adresy HTTPS, więc lokalnie `pnpm slack:app` wpisuje tu adres HTTPS przekaźnika
   * `pnpm slack:relay`, który odsyła przeglądarkę pod adres domyślny. Wartość inna niż `https://` bez `#` jest pomijana.
   */
  get slackRedirectUrl() {
    const fallback = `${new URL(this.appUrl).origin}/api/integrations/slack/callback`;
    const configured = process.env.SLACK_REDIRECT_URL?.trim();
    if (!configured) return fallback;
    try {
      const url = new URL(configured);
      return url.protocol === "https:" && !url.hash && !url.username && !url.password ? url.href : fallback;
    } catch {
      return fallback;
    }
  },
  /** Adres Web API Slacka (lokalnie i w testach atrapa). */
  get slackApiUrl() {
    return (process.env.SLACK_API_URL?.trim() || "https://slack.com/api").replace(/\/+$/, "");
  },
  /** Serwer przyjmuje żądania Slacka: ma sekret podpisywania, sekret stanu i klucze szyfrowania tokenów. */
  get slackConfigured() {
    return Boolean(this.slackSigningSecret && this.slackStateSecret && this.slackTokenEncryptionKeys.length > 0);
  },
  /** Działa „Połącz ze Slackiem” (etap 4h-2): do tego identyfikator i sekret klienta. */
  get slackConnectAvailable() {
    return Boolean(this.slackConfigured && this.slackClientId && this.slackClientSecret);
  },
};
