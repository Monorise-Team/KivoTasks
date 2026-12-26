import type { StorageUsage } from "@kivotasks/contracts";

const ONE_KB = 1024;
const ONE_MB = 1024 * 1024;
const ONE_GB = 1024 * 1024 * 1024;

function formatPlNumber(value: number, maximumFractionDigits: number): string {
  return new Intl.NumberFormat("pl-PL", {
    minimumFractionDigits: 0,
    maximumFractionDigits,
  }).format(value);
}

/**
 * Formatuje rozmiar pliku po polsku (`pl-PL`), np. `512 B`, `340 kB`, `1,2 MB`, `1 GB`.
 */
export function formatFileSize(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < ONE_KB) {
    return `${Math.round(safe)} B`;
  }
  if (safe < ONE_MB) {
    const kb = safe / ONE_KB;
    return `${formatPlNumber(kb, kb < 10 ? 1 : 0)} kB`;
  }
  if (safe < ONE_GB) {
    return `${formatPlNumber(safe / ONE_MB, 1)} MB`;
  }
  return `${formatPlNumber(safe / ONE_GB, 2)} GB`;
}

export interface StorageBannerInfo {
  readonly tone: "warning" | "danger";
  readonly message: string;
}

/**
 * Buduje komunikat paska ostrzegawczego limitu miejsca firmy (`WARNING` od 80%, `FULL` od 100%).
 */
export function formatStorageBanner(usage: StorageUsage): StorageBannerInfo | null {
  if (usage.quotaBytes === null) return null;
  if (usage.state === "FULL") {
    return {
      tone: "danger",
      message: `Firma wykorzystała miejsce na pliki (${formatFileSize(usage.quotaBytes)}). Usuń niepotrzebne pliki albo poproś Ownera o więcej miejsca.`,
    };
  }
  if (usage.state === "WARNING") {
    const percent = Math.min(100, Math.round(usage.usedRatio * 100));
    return {
      tone: "warning",
      message: `Firma wykorzystała ${percent}% miejsca na pliki we wszystkich aplikacjach (${formatFileSize(usage.usedBytes)} z ${formatFileSize(usage.quotaBytes)}).`,
    };
  }
  return null;
}
