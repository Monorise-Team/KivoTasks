export function todayDateOnlyString(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const shortDateFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const fullDateFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const dateTimeFormatter = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Termin zadania, np. „8 sty”; rok dopisuje tylko wtedy, gdy różni się od roku `reference`. */
export function formatDueDate(dueDate: string, reference?: Date | string): string {
  const parsed = new Date(`${dueDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return dueDate;
  let referenceYear: number | null;
  if (typeof reference === "string") {
    referenceYear = reference.length >= 4 ? Number(reference.slice(0, 4)) : null;
  } else {
    referenceYear = (reference ?? new Date()).getUTCFullYear();
  }
  return referenceYear !== null && parsed.getUTCFullYear() === referenceYear
    ? shortDateFormatter.format(parsed)
    : fullDateFormatter.format(parsed);
}

export function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return dateTimeFormatter.format(parsed);
}
