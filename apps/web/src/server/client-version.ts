import { MOBILE_CLIENT_ID } from "@kivotasks/contracts";

type Version = readonly [major: number, minor: number, patch: number];

/** Wersja `1.2.3` jako liczby; dopisek po myślniku (np. `-dev.4`) nie ma znaczenia. */
function parseVersion(value: string): Version | null {
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+].*)?$/.exec(value.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function isOlder(version: Version, minimum: Version): boolean {
  for (const [index, part] of version.entries()) {
    const required = minimum[index] ?? 0;
    if (part !== required) return part < required;
  }
  return false;
}

/**
 * Czy żądanie przyszło z aplikacji na telefon starszej niż najniższa obsługiwana wersja (ADR-0047, ADR-0124).
 * `client` to nagłówek `X-Monorise-Client`, np. `kivotasks-mobile/1.2.0`. Bez nagłówka (przeglądarka) i bez
 * ustawionej najniższej wersji nic nie blokujemy, a wersję nie do odczytania traktujemy jak za starą.
 */
export function isUnsupportedMobileClient(client: string | null, minimumVersion: string): boolean {
  if (!client || !minimumVersion) return false;
  const [name, version = ""] = client.split("/", 2);
  if (name !== MOBILE_CLIENT_ID) return false;
  const minimum = parseVersion(minimumVersion);
  // Literówka w ustawieniu nie może po cichu wyłączyć blokady.
  if (!minimum) throw new Error("KIVOTASKS_MOBILE_MIN_VERSION musi mieć postać 1.2.3");
  const current = parseVersion(version);
  return !current || isOlder(current, minimum);
}
