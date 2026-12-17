"use client";

import { useSyncExternalStore } from "react";
import { formatElapsed } from "../time-ui";

// Jeden wspólny zegar sekundowy dla wszystkich liczników na stronie (pasek boczny i karta zadania)
const listeners = new Set<() => void>();
let currentMs = 0;
let intervalId: number | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (intervalId === null) {
    currentMs = Date.now();
    intervalId = window.setInterval(() => {
      currentMs = Date.now();
      for (const notify of listeners) notify();
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
  };
}

function getSnapshot(): number {
  if (currentMs === 0) currentMs = Date.now();
  return currentMs;
}

function getServerSnapshot(): number {
  return 0;
}

/** Czas od uruchomienia licznika, odświeżany co sekundę („1:02:03”). */
export function ElapsedTime({ startedAt, className }: { startedAt: string; className?: string }) {
  const nowMs = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return (
    <time dateTime={startedAt} className={className}>
      {nowMs === 0 ? "0:00:00" : formatElapsed(startedAt, nowMs)}
    </time>
  );
}
