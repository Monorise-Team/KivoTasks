/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core
 * oraz zadanie w tle synchronizacji cykli zespołów.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startCoreEventPolling }, { startCyclesJob }] = await Promise.all([
      import("./server/event-feed"),
      import("./server/cycles-job"),
    ]);
    startCoreEventPolling();
    startCyclesJob();
  }
}
