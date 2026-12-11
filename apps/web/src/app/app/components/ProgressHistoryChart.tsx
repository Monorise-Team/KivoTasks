"use client";

import type { ProgressHistory } from "@kivotasks/contracts";
import { Banner, LineChart, Skeleton } from "@monorise-team/ui";
import { useEffect, useMemo, useState } from "react";
import { formatApiError } from "../app-views";
import { formatChartDay, formatDayTitle, padProgressDays, padProgressWeeks } from "../insights-ui";
import { useKivoTasks } from "../KivoTasksContext";

/**
 * Przebieg cyklu albo projektu (etap 4d-2): zakres (szary) i ukończone (zielone) w czasie. Z `padUntil` oś sięga do
 * końca cyklu albo daty docelowej projektu, a czas po dzisiejszym dniu zostaje pusty.
 */
export function ProgressHistoryChart({
  kind,
  id,
  label,
  padUntil,
  height = 200,
}: {
  kind: "cycle" | "project";
  id: string;
  label: string;
  padUntil?: string;
  height?: number;
}) {
  const { client, issuesRevision } = useKivoTasks();
  const fetchKey = `${kind}:${id}#${issuesRevision}`;
  const [state, setState] = useState<{
    readonly key: string;
    readonly history: ProgressHistory | null;
    readonly error: string | null;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const request = kind === "cycle" ? client.insights.cycleProgress(id) : client.insights.projectProgress(id);
    request
      .then((history) => {
        if (!cancelled) setState({ key: fetchKey, history, error: null });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ key: fetchKey, history: null, error: formatApiError(error, "Nie udało się wczytać przebiegu.") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, kind, id, fetchKey]);

  // Przy odświeżeniu po zmianie zadań zostawiamy poprzedni wykres, aż przyjdą nowe dane
  const current = state;
  const points = useMemo(() => {
    const raw = current?.history?.points ?? [];
    if (!padUntil) return raw;
    return current?.history?.interval === "day" ? padProgressDays(raw, padUntil) : padProgressWeeks(raw, padUntil);
  }, [current, padUntil]);

  if (!current) {
    return <Skeleton className="w-full" style={{ height }} aria-label={`Wczytywanie: ${label}`} />;
  }
  if (current.error) {
    return <Banner tone="warning" message={current.error} />;
  }
  if (points.length === 0) {
    return (
      <p className="text-sm text-text-secondary">
        {kind === "cycle" ? "Przebieg pojawi się, gdy cykl się zacznie." : "Przebieg pojawi się po starcie projektu."}
      </p>
    );
  }

  const weekly = current.history?.interval === "week";
  return (
    <LineChart
      label={label}
      area
      height={height}
      categories={points.map((point) => formatChartDay(point.date))}
      categoryTitles={points.map((point) =>
        weekly ? `Stan na ${formatDayTitle(point.date)}` : formatDayTitle(point.date),
      )}
      series={[
        { key: "scope", label: "Zakres", values: points.map((point) => point.scope), color: "muted" },
        { key: "completed", label: "Ukończone", values: points.map((point) => point.completed), color: 3 },
      ]}
    />
  );
}
