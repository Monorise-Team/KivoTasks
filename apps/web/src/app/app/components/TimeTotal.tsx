"use client";

import { Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { useKivoTasks } from "../KivoTasksContext";
import { formatMinutes } from "../time-ui";

/**
 * Suma czasu na zadaniach projektu albo cyklu (K-09, ADR-0115): wiersz w panelu właściwości projektu albo
 * w podsumowaniu cyklu. Bez dostępu (np. gość projektu) albo przy błędzie nic się nie pokazuje: suma jest pomocnicza.
 */
export function TimeTotal({ kind, id }: { kind: "project" | "cycle"; id: string }) {
  const { client, timeRevision } = useKivoTasks();
  const [result, setResult] = useState<{ readonly key: string; readonly minutes: number | null } | null>(null);
  const key = `${kind}:${id}`;

  useEffect(() => {
    let cancelled = false;
    const request = kind === "project" ? client.time.projectTotal(id) : client.time.cycleTotal(id);
    request.then(
      (total) => {
        if (!cancelled) setResult({ key, minutes: total.totalMinutes });
      },
      () => {
        if (!cancelled) setResult({ key, minutes: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, kind, id, key, timeRevision]);

  if (!result || result.key !== key || result.minutes === null) return null;
  const value = formatMinutes(result.minutes);

  if (kind === "project") {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm text-text-secondary">Czas pracy</span>
        <span className="inline-flex items-center gap-1.5 text-sm font-medium text-text-primary tabular-nums">
          <Clock className="size-4 text-text-tertiary" aria-hidden />
          {value}
        </span>
        <p className="text-xs text-text-tertiary">Suma wpisów przy zadaniach projektu.</p>
      </div>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums" title="Suma wpisów przy zadaniach cyklu">
      <Clock className="size-4 text-text-tertiary" aria-hidden />
      Czas pracy: {value}
    </span>
  );
}
