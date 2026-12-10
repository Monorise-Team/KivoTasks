/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core,
 * zadanie w tle synchronizacji cykli zespołów, zadanie w tle archiwum zadań i zadanie w tle SLA (etap 4e).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startCoreEventPolling }, { startCyclesJob }, { startArchiveJob }, { startSlaJob }] = await Promise.all([
      import("./server/event-feed"),
      import("./server/cycles-job"),
      import("./server/issue-archive-job"),
      import("./server/sla-job"),
    ]);
    startCoreEventPolling();
    startCyclesJob();
    startArchiveJob();
    startSlaJob();
  }
}
