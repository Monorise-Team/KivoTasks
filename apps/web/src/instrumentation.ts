/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core,
 * zadanie w tle synchronizacji cykli zespołów, zadanie w tle archiwum zadań, zadanie w tle SLA (etap 4e)
 * zadanie w tle kolejki wiadomości Slacka (etap 4h), zadanie w tle liczników czasu pracy oraz wysyłkę outboxu dziennych
 * sum czasu pracy do Core (K-09, ADR-0115), wysyłkę e-maili o wpisach w skrzynce przez Core i przypomnienia o terminach
 * zadań (K-14).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [
      { startCoreEventPolling },
      { startCyclesJob },
      { startArchiveJob },
      { startSlaJob },
      { startSlackOutboxJob },
      { startTimerJob },
      { startTimeOutboxPolling },
      { startInboxEmailJob },
      { startDueRemindersJob },
    ] = await Promise.all([
      import("./server/event-feed"),
      import("./server/cycles-job"),
      import("./server/issue-archive-job"),
      import("./server/sla-job"),
      import("./server/slack-outbox-job"),
      import("./server/timer-job"),
      import("./server/time-events"),
      import("./server/inbox-email-job"),
      import("./server/due-reminders-job"),
    ]);
    startCoreEventPolling();
    startCyclesJob();
    startArchiveJob();
    startSlaJob();
    startSlackOutboxJob();
    startTimerJob();
    startTimeOutboxPolling();
    startInboxEmailJob();
    startDueRemindersJob();
  }
}
