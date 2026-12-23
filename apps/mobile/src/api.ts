import { ApiError, createClient } from "@kivotasks/client";
import { CoreApiError, createCoreClient, type Me as CoreMe } from "@monorise-team/sdk";
import { API_URL, APP_VERSION, CORE_API, session } from "./session";

export const client = createClient({
  baseUrl: API_URL,
  getToken: () => session.accessToken(),
  mobileVersion: APP_VERSION,
});

/** Dane osoby i firmy czytamy wprost z Core, bo telefon ma do niego osobny token. */
export const coreClient = createCoreClient({
  baseUrl: CORE_API,
  getAccessToken: () => session.accessToken(CORE_API),
});

export const isUpdateRequired = (error: unknown): boolean =>
  error instanceof ApiError && error.code === "CLIENT_VERSION_UNSUPPORTED";

export const isAccessDenied = (error: unknown): boolean => error instanceof ApiError && error.status === 403;

export const errorMessage = (error: unknown): string =>
  error instanceof ApiError || error instanceof CoreApiError
    ? error.message
    : "Brak połączenia z serwerem KivoTasks. Sprawdź internet i spróbuj ponownie.";

/** Imię i nazwisko z kartoteki, a bez nich adres konta. */
export const fullName = ({ employee, account }: CoreMe): string =>
  `${employee.firstName} ${employee.lastName}`.trim() || account.email;

/** Osoba i firma w jednym wierszu, np. „Jan Kowalski · Acme”. */
export const personLine = (me: CoreMe): string => `${fullName(me)} · ${me.organization.name}`;
