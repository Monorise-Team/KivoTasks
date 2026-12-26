export const MAX_PHOTO_DIMENSION = 2048;
export const MAX_PHOTOS_PER_PICK = 10;
export const PHOTO_COMPRESS_QUALITY = 0.8;
export const MAX_INLINE_PREVIEW_BYTES = 10 * 1024 * 1024;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Wylicza docelowy rozmiar zdjęcia tak, aby dłuższy bok miał najwyżej `maxDimension` px.
 * Zwraca `null`, gdy zdjęcie mieści się w limicie (nie powiększamy mniejszych zdjęć).
 */
export function computeResizedDimensions(
  width: number,
  height: number,
  maxDimension = MAX_PHOTO_DIMENSION,
): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  const longer = Math.max(width, height);
  if (longer <= maxDimension) {
    return null;
  }
  const scale = maxDimension / longer;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Bazowa nazwa pliku ASCII, bo Expo koduje nazwy w `multipart` procentami. */
export function buildPhotoBaseName(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  const seconds = pad2(date.getSeconds());
  return `zdjecie-${year}-${month}-${day}-${hours}${minutes}${seconds}`;
}

/** Unikalna nazwa pliku `.jpg`, np. `zdjecie-2026-12-26-143205.jpg`, a przy kolizji `-2.jpg`. */
export function nextPhotoFileName(date: Date, usedNames: ReadonlySet<string>): string {
  const base = buildPhotoBaseName(date);
  const first = `${base}.jpg`;
  if (!usedNames.has(first)) return first;
  let suffix = 2;
  while (usedNames.has(`${base}-${suffix}.jpg`)) {
    suffix += 1;
  }
  return `${base}-${suffix}.jpg`;
}

/** Chroni przed usuwaniem czegokolwiek spoza katalogu podręcznego aplikacji. */
export function isUriInCacheDirectory(uri: string, cacheDirUri: string): boolean {
  if (!uri || !cacheDirUri) return false;
  const normalizedCache = cacheDirUri.endsWith("/") ? cacheDirUri : `${cacheDirUri}/`;
  if (!uri.startsWith(normalizedCache)) return false;
  const relative = uri.slice(normalizedCache.length);
  if (!relative) return false;
  return !relative.split("/").some((segment) => segment === "..");
}

/** Koduje bajty do Base64 w czystym JS (bez przepełnienia stosu i bez `Buffer` w Hermes). */
export function encodeBase64(bytes: Uint8Array): string {
  let output = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1]! : 0;
    const c = hasC ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    output += BASE64_ALPHABET[(triple >> 18) & 0x3f]!;
    output += BASE64_ALPHABET[(triple >> 12) & 0x3f]!;
    output += hasB ? BASE64_ALPHABET[(triple >> 6) & 0x3f]! : "=";
    output += hasC ? BASE64_ALPHABET[triple & 0x3f]! : "=";
  }
  return output;
}

/** Buduje adres `data:` trzymany wyłącznie w pamięci na czas otwartego podglądu. */
export function arrayBufferToDataUri(buffer: ArrayBuffer, contentType: string): string {
  return `data:${contentType};base64,${encodeBase64(new Uint8Array(buffer))}`;
}
