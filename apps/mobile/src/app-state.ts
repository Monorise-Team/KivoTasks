import type { Capabilities } from "@kivotasks/client";
import type { Me as CoreMe } from "@monorise-team/sdk";
import type { MobileAppearance } from "@monorise-team/mobile/ui";
import { createContext, useContext } from "react";

/** Wspólny stan zalogowanej aplikacji; żyje tylko w pamięci i znika przy wylogowaniu (ADR-0124). */
export interface AppState {
  /** Osoba i firma z Core; `null`, gdy Core chwilowo nie odpowiada. */
  readonly me: CoreMe | null;
  readonly capabilities: Capabilities;
  /** Nieprzeczytane wpisy skrzynki. */
  readonly unread: number;
  readonly refreshUnread: () => Promise<void>;
  readonly appearance: MobileAppearance;
  readonly changeAppearance: (appearance: MobileAppearance) => void;
  readonly signOut: () => void;
  /** Komunikat dla osoby; przy blokadzie starej wersji pokazuje też ekran aktualizacji. */
  readonly describeError: (error: unknown) => string;
}

export const AppStateContext = createContext<AppState | null>(null);

export function useAppState(): AppState {
  const state = useContext(AppStateContext);
  if (!state) throw new Error("Brak <AppStateContext> nad tym ekranem.");
  return state;
}
