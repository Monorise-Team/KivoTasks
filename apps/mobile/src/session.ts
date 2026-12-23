import { createAppSession, createExpoSignIn, createSecureTokenStore } from "@monorise-team/mobile";
import Constants from "expo-constants";
import pkg from "../package.json";

const extra = Constants.expoConfig?.extra as
  { apiUrl?: string; apiResource?: string; coreAuthUrl?: string; coreApiUrl?: string } | undefined;

/** Wersja aplikacji wysyłana w każdym żądaniu, żeby serwer mógł zatrzymać wersję z luką (ADR-0124). */
export const APP_VERSION = pkg.version;
export const API_URL = extra?.apiUrl ?? "http://127.0.0.1:3500";
export const CORE_API = extra?.coreApiUrl ?? "http://localhost:3200";

/** Sesja telefonu: logowanie kontem Monorise, osobne tokeny dla API KivoTasks i dla Core API. */
export const session = createAppSession(
  createExpoSignIn({
    issuer: extra?.coreAuthUrl ?? "http://localhost:3100",
    clientId: "kivotasks-mobile",
    scheme: "kivotasks",
    resources: [extra?.apiResource ?? "http://kivo.localhost:3500", CORE_API],
  }),
  createSecureTokenStore("kivotasks.refresh-token"),
);
