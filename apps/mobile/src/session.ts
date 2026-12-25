import { createAppSession, createExpoSignIn, createSecureTokenStore } from "@monorise-team/mobile";
import { createPushNotifications } from "@monorise-team/mobile/push";
import { createQrScanner } from "@monorise-team/mobile/scanner";
import Constants from "expo-constants";
import pkg from "../package.json";

const extra = Constants.expoConfig?.extra as
  | {
      apiUrl?: string;
      apiResource?: string;
      coreAuthUrl?: string;
      coreApiUrl?: string;
      eas?: { projectId?: string };
    }
  | undefined;

/** Wersja aplikacji wysyłana w każdym żądaniu, żeby serwer mógł zatrzymać wersję z luką (ADR-0124). */
export const APP_VERSION = pkg.version;
export const API_URL = extra?.apiUrl ?? "http://127.0.0.1:3500";
export const CORE_API = extra?.coreApiUrl ?? "http://localhost:3200";
/** Identyfikator API w Core to zarazem adres KivoTasks w przeglądarce. */
const WEB_URL = extra?.apiResource ?? "http://kivo.localhost:3500";

/** Adres tego samego miejsca w przeglądarce, np. `webUrl("/issue/MAG-12")`. */
export const webUrl = (path: string): string => `${WEB_URL}${path}`;

/** Sesja telefonu: logowanie kontem Monorise, osobne tokeny dla API KivoTasks i dla Core API. */
export const session = createAppSession(
  createExpoSignIn({
    issuer: extra?.coreAuthUrl ?? "http://localhost:3100",
    clientId: "kivotasks-mobile",
    scheme: "kivotasks",
    resources: [WEB_URL, CORE_API],
  }),
  createSecureTokenStore("kivotasks.refresh-token"),
);

/** Skaner kodu QR z komputera (ADR-0126); `undefined` w telefonie bez skanera systemowego. */
export const scanQrCode = createQrScanner();

/** Powiadomienia na telefon (ADR-0124). Wylogowuj przez `push.signOut()`, bo usuwa też telefon z Core. */
export const push = createPushNotifications({
  session,
  coreApiUrl: CORE_API,
  projectId: extra?.eas?.projectId,
  channelName: "Powiadomienia",
  storageKey: "kivotasks.push-device",
  // Bez zapisu telefonu aplikacja działa dalej, a następne otwarcie próbuje ponownie
  onError: (error) => {
    if (__DEV__) console.warn("Powiadomienia:", error);
  },
});
