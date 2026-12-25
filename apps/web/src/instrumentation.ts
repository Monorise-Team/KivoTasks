/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core,
 * zadanie w tle synchronizacji cykli zespołów, zadanie w tle archiwum zadań, zadanie w tle SLA (etap 4e)
 * zadanie w tle kolejki wiadomości Slacka (etap 4h), zadanie w tle liczników czasu pracy oraz wysyłkę outboxu dziennych
 * sum czasu pracy do Core (K-09, ADR-0115), wysyłkę projektów i czasu na projektach dla HiraHR i FynraFinance (K-19,
 * ADR-0128), wysyłkę e-maili o wpisach w skrzynce przez Core, przypomnienia o terminach
 * zadań (K-14), zadanie w tle automatycznych list przyjęć i odejść (K-07, ADR-0123), przeliczanie zużycia miejsca
 * na pliki raz na dobę (K-22, ADR-0121), potwierdzanie usunięcia danych osób, eksport danych firmy i ich usunięcie
 * po końcu umowy (K-26, ADR-0120).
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
      { startProjectEventsJob },
      { startInboxEmailJob },
      { startDueRemindersJob },
      { startPersonListsJob },
      { startStorageUsageJob },
      { startPersonRemovals },
      { startDataExports },
      { startDataDeletions },
    ] = await Promise.all([
      import("./server/event-feed"),
      import("./server/cycles-job"),
      import("./server/issue-archive-job"),
      import("./server/sla-job"),
      import("./server/slack-outbox-job"),
      import("./server/timer-job"),
      import("./server/time-events"),
      import("./server/project-events"),
      import("./server/inbox-email-job"),
      import("./server/due-reminders-job"),
      import("./server/person-lists-job"),
      import("./server/storage-usage-job"),
      import("./server/person-removals"),
      import("./server/data-exports"),
      import("./server/data-deletions"),
    ]);
    startCoreEventPolling();
    startCyclesJob();
    startArchiveJob();
    startSlaJob();
    startSlackOutboxJob();
    startTimerJob();
    startTimeOutboxPolling();
    startProjectEventsJob();
    startInboxEmailJob();
    startDueRemindersJob();
    startPersonListsJob();
    startStorageUsageJob();
    startPersonRemovals();
    startDataExports();
    startDataDeletions();
  }
}
