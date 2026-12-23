import type { PushState } from "@monorise-team/mobile/push";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import { push } from "./session";

/** Czy osoba odpowiedziała już na zaproszenie nad zadaniami; później włączy powiadomienia w ustawieniach. */
const INVITE_KEY = "kivotasks.push-invite";

function readAnswered(): boolean {
  try {
    return SecureStore.getItem(INVITE_KEY) !== null;
  } catch {
    // Nieczytelny wpis, np. po odtworzeniu telefonu z kopii: pytamy jeszcze raz
    return false;
  }
}

export interface PhoneNotifications {
  /** Zgoda na powiadomienia w telefonie; `null`, dopóki jej nie sprawdzimy. */
  readonly state: PushState | null;
  /** Czy zapytać nad listą zadań. */
  readonly invite: boolean;
  /** Pyta o zgodę w oknie systemu. */
  readonly enable: () => void;
  readonly dismissInvite: () => void;
}

/** Zgoda na powiadomienia, sprawdzana też po powrocie do aplikacji, np. z ustawień telefonu. */
export function usePhoneNotifications(): PhoneNotifications {
  const [state, setState] = useState<PushState | null>(null);
  const [answered, setAnswered] = useState(readAnswered);

  const refresh = useCallback(
    () =>
      push.state().then(setState, () => {
        // Bez odpowiedzi systemu zostaje poprzedni stan
      }),
    [],
  );
  useEffect(() => {
    void refresh();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  const dismissInvite = useCallback(() => {
    setAnswered(true);
    // Bez zapisu zaproszenie wróci po ponownym uruchomieniu, a powiadomienia działają tak samo
    void SecureStore.setItemAsync(INVITE_KEY, "answered").catch(() => undefined);
  }, []);
  const enable = useCallback(() => {
    dismissInvite();
    void push.enable().then(setState, refresh);
  }, [dismissInvite, refresh]);

  return useMemo(
    () => ({ state, invite: state === "ask" && !answered, enable, dismissInvite }),
    [state, answered, enable, dismissInvite],
  );
}
