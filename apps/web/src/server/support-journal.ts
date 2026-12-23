import "server-only";
import type { SupportModeOptions } from "@monorise-team/auth";
import { uuidv7 } from "@kivotasks/db";
import { getAuditCoreClient } from "./core";

const JOURNAL_TIMEOUT_MS = 3_000;

/**
 * Zapisuje w dzienniku firmy, co obejrzał operator w trybie wsparcia (ADR-0105, ADR-0119). Każde wywołanie to osobny
 * wpis (własny `Idempotency-Key`). Błąd idzie dalej: bez wpisu w dzienniku operator nie dostaje danych.
 */
export const recordSupportView: SupportModeOptions["record"] = async (entry) => {
  const action = "kivotasks.support.viewed" as const;
  await getAuditCoreClient().createProductAuditEntry({
    path: { organizationId: entry.organizationId },
    body: {
      action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      actorAccountId: entry.actorAccountId,
      metadata: { ...entry.metadata },
    },
    headers: { "Idempotency-Key": `${action}:${uuidv7()}` },
    signal: AbortSignal.timeout(JOURNAL_TIMEOUT_MS),
  });
};
