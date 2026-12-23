import { definePermissions, type PermissionKeyOf } from "@monorise-team/permissions";

/**
 * Uprawnienia KivoTasks deklarowane w kodzie produktu (ADR-0036, ADR-0103, karta produktu KivoTasks).
 * Manifest i gotowe role są rejestrowane w MonoriseCore poleceniem `pnpm permissions:register`.
 * Zespół w KivoTasks odpowiada jednostce organizacyjnej Core (zakres `UNIT` lub `ORGANIZATION`).
 *
 * `support: true` dostaje operator Monorise, gdy Owner zgodzi się na dostęp serwisowy (ADR-0119): tylko odczyt,
 * w zakresie całej firmy, bez pobierania plików.
 */
export const KIVOTASKS_PERMISSIONS = definePermissions("kivotasks", {
  "issues.read": { description: "Podgląd zadań w dostępnych zespołach i projektach", support: true },
  "issues.write": "Tworzenie i edycja zadań w dostępnych zespołach",
  "issues.comment": "Komentowanie i reakcje w dostępnych zadaniach",
  "teams.manage": "Ustawienia zespołów: klucze, statusy i etykiety",
  "projects.manage": "Tworzenie i zarządzanie projektami",
  "integrations.manage": {
    description: "Połączenie firmy z GitHubem i innymi integracjami (tylko w zakresie całej firmy)",
    mfa: true,
  },
  "time.log": "Zapisywanie własnego czasu pracy przy zadaniach, które osoba może edytować",
  "time.read": {
    description: "Podgląd wpisów czasu pracy innych osób w zespołach w zakresie uprawnienia",
    support: true,
  },
});

export const KIVOTASKS_PERMISSION_MANIFEST = KIVOTASKS_PERMISSIONS.manifest;

export type KivotasksPermissionKey = PermissionKeyOf<typeof KIVOTASKS_PERMISSIONS>;

export interface KivotasksRoleTemplate {
  readonly key: `kivotasks.${string}`;
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly [KivotasksPermissionKey, ...KivotasksPermissionKey[]];
}

/**
 * Gotowe role (szablony) KivoTasks wysyłane do MonoriseCore zaraz po manifeście uprawnień (ADR-0033, ADR-0036).
 */
export const KIVOTASKS_ROLE_TEMPLATES = [
  {
    key: "kivotasks.member",
    name: "Członek KivoTasks",
    description: "Przegląda, tworzy i edytuje zadania we własnych zespołach oraz zapisuje przy nich swój czas pracy",
    permissions: [
      KIVOTASKS_PERMISSIONS.keys["issues.read"],
      KIVOTASKS_PERMISSIONS.keys["issues.write"],
      KIVOTASKS_PERMISSIONS.keys["time.log"],
    ],
  },
  {
    key: "kivotasks.admin",
    name: "Administrator KivoTasks",
    description:
      "Zarządza zespołami, obiegami statusów, etykietami, projektami, zadaniami i integracjami firmy oraz widzi czas pracy osób",
    permissions: [
      KIVOTASKS_PERMISSIONS.keys["issues.read"],
      KIVOTASKS_PERMISSIONS.keys["issues.write"],
      KIVOTASKS_PERMISSIONS.keys["teams.manage"],
      KIVOTASKS_PERMISSIONS.keys["projects.manage"],
      KIVOTASKS_PERMISSIONS.keys["integrations.manage"],
      KIVOTASKS_PERMISSIONS.keys["time.log"],
      KIVOTASKS_PERMISSIONS.keys["time.read"],
    ],
  },
  {
    key: "kivotasks.guest",
    name: "Gość",
    description: "Przegląda zadania i komentuje je w udostępnionych projektach lub zespołach",
    permissions: [KIVOTASKS_PERMISSIONS.keys["issues.read"], KIVOTASKS_PERMISSIONS.keys["issues.comment"]],
  },
] as const satisfies readonly KivotasksRoleTemplate[];
