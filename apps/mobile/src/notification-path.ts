import { ISSUE_IDENTIFIER_REGEX } from "@kivotasks/client";

/** Numer zadania ze ścieżki powiadomienia, np. `/issue/MAG-12`. Inne ścieżki, np. z nowszego serwera, daje `null`. */
export function issueFromPath(path: string): string | null {
  const identifier = /^\/issue\/([^/?#]+)$/.exec(path)?.[1];
  return identifier && ISSUE_IDENTIFIER_REGEX.test(identifier) ? identifier.toUpperCase() : null;
}
