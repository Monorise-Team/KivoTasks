/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core,
 * zadanie w tle synchronizacji cykli zespołów oraz zadanie w tle archiwum zadań.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startCoreEventPolling }, { startCyclesJob }, { startArchiveJob }] = await Promise.all([
      import("./server/event-feed"),
      import("./server/cycles-job"),
      import("./server/issue-archive-job"),
    ]);
    startCoreEventPolling();
    startCyclesJob();
    startArchiveJob();
  }
}
