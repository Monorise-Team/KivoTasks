/**
 * Wspólne pomocniki powiadomień KivoTasks. E-maile o wpisach w skrzynce (przypisania, wzmianki, komentarze, SLA,
 * terminy) wysyła kolejka `inbox-email-job.ts` (K-14); treści są w `inbox-email-messages.ts`.
 */

/**
 * Buduje adres zadania na originie aplikacji KivoTasks (`KIVOTASKS_APP_URL`), np.
 * `http://kivotasks.localhost:3500/issue/MAG-3`. Zwraca `null`, gdy adres bazowy jest niepoprawny.
 */
export function buildIssueActionUrl(appUrl: string, identifier: string): string | null {
  try {
    const parsed = new URL(appUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const normalizedIdentifier = identifier.trim();
    if (!normalizedIdentifier) {
      return null;
    }
    return `${parsed.origin}/issue/${encodeURIComponent(normalizedIdentifier)}`;
  } catch {
    return null;
  }
}

/**
 * Rozstrzyga, czy przypisanie daje powiadomienie: tylko dla nowej osoby innej niż sprawca zmiany (ta sama reguła co
 * wpis `ASSIGNED` w skrzynce).
 */
export function shouldNotifyIssueAssignment(params: {
  previousAssigneeAccountId: string | null;
  nextAssigneeAccountId: string | null;
  actorAccountId: string;
}): boolean {
  if (!params.nextAssigneeAccountId) return false;
  if (params.nextAssigneeAccountId === params.previousAssigneeAccountId) return false;
  if (params.nextAssigneeAccountId === params.actorAccountId) return false;
  return true;
}
