/**
 * Terminy reakcji (SLA) zadań wzorem Linear (etap 4e, plan `Plans/kivotasks-stage-4/plan.md`). Zespół ustala dla
 * każdego priorytetu czas na zamknięcie zadania w godzinach zegarowych albo dniach roboczych, np. w zespole MAG
 * „Pilny: 1 dzień roboczy”. Termin liczy serwer (dni wolne firmy z Core, ADR-0107); tutaj są schematy i stan SLA
 * wspólny dla serwera i przeglądarki.
 */
import { z } from "zod";

/** Godziny zegarowe (cała doba) albo dni robocze (poniedziałek-piątek bez dni wolnych firmy). */
export const SLA_DURATION_UNITS = ["HOURS", "BUSINESS_DAYS"] as const;
export const SlaDurationUnit = z.enum(SLA_DURATION_UNITS);
export type SlaDurationUnit = z.infer<typeof SlaDurationUnit>;

/** Dozwolony zakres liczby godzin albo dni roboczych w regule (jak CHECK w bazie). */
export const SLA_AMOUNT_LIMITS: Record<SlaDurationUnit, { readonly min: number; readonly max: number }> = {
  HOURS: { min: 1, max: 720 },
  BUSINESS_DAYS: { min: 1, max: 60 },
};

/** Część czasu SLA, po której zadanie jest zagrożone i osoba przypisana dostaje ostrzeżenie (jak budżety: 80%). */
export const SLA_WARNING_RATIO = 0.8;

/** Priorytety z SLA: 1 pilny, 2 wysoki, 3 średni, 4 niski. „Brak priorytetu” (0) nie ma SLA. */
export const SLA_PRIORITIES = [1, 2, 3, 4] as const;
export const SlaPriority = z.literal(SLA_PRIORITIES, { error: "Podaj priorytet od 1 (pilny) do 4 (niski)" });
export type SlaPriority = z.infer<typeof SlaPriority>;

export const TeamSlaRule = z.object({
  priority: SlaPriority,
  unit: SlaDurationUnit,
  amount: z.number().int("Podaj liczbę całkowitą"),
});
export type TeamSlaRule = z.infer<typeof TeamSlaRule>;

/** Reguły SLA zespołu, od najwyższego priorytetu. Pusta lista: zespół nie używa SLA. */
export const TeamSlaSettings = z.object({
  rules: z.array(TeamSlaRule),
});
export type TeamSlaSettings = z.infer<typeof TeamSlaSettings>;

/**
 * Nowe reguły SLA zespołu (zastępują dotychczasowe). Działają przy nowych startach SLA i zmianach priorytetu;
 * istniejące terminy zadań zostają.
 */
export const UpdateTeamSlaSettingsInput = z
  .object({
    rules: z.array(TeamSlaRule).max(SLA_PRIORITIES.length, "Podaj najwyżej jedną regułę na priorytet"),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<number>();
    value.rules.forEach((rule, index) => {
      if (seen.has(rule.priority)) {
        ctx.addIssue({
          code: "custom",
          path: ["rules", index, "priority"],
          message: "Każdy priorytet może mieć tylko jedną regułę",
        });
      }
      seen.add(rule.priority);
      const limits = SLA_AMOUNT_LIMITS[rule.unit];
      if (rule.amount < limits.min || rule.amount > limits.max) {
        ctx.addIssue({
          code: "custom",
          path: ["rules", index, "amount"],
          message:
            rule.unit === "HOURS"
              ? `Podaj od ${limits.min} do ${limits.max} godzin`
              : `Podaj od ${limits.min} do ${limits.max} dni roboczych`,
        });
      }
    });
  });
export type UpdateTeamSlaSettingsInput = z.input<typeof UpdateTeamSlaSettingsInput>;

/**
 * Stan SLA zadania: `ON_TRACK` (jest czas), `AT_RISK` (minęło 80% czasu), `BREACHED` (po terminie, także zamknięte
 * po terminie) i `MET` (zamknięte w terminie).
 */
export const SLA_STATUSES = ["ON_TRACK", "AT_RISK", "BREACHED", "MET"] as const;
export const SlaStatus = z.enum(SLA_STATUSES);
export type SlaStatus = z.infer<typeof SlaStatus>;

export const IssueSla = z.object({
  startedAt: z.string(),
  dueAt: z.string(),
  /** Przekroczenie (równe terminowi), zapisane przez zadanie w tle albo przy zamknięciu po terminie. */
  breachedAt: z.string().nullable(),
  /** Stan w chwili odpowiedzi; przeglądarka może go przeliczyć funkcją `issueSlaStatus`. */
  status: SlaStatus,
});
export type IssueSla = z.infer<typeof IssueSla>;

/**
 * Filtr listy według SLA: `active` (zadania z SLA), `at_risk` (otwarte, po 80% czasu, przed terminem),
 * `breached` (przekroczone, otwarte albo zamknięte po terminie).
 */
export const ISSUE_SLA_FILTERS = ["active", "at_risk", "breached"] as const;
export const IssueSlaFilter = z.enum(ISSUE_SLA_FILTERS);
export type IssueSlaFilter = z.infer<typeof IssueSlaFilter>;

/** Chwila, od której zadanie jest zagrożone (80% czasu od startu do terminu). */
export function slaWarningAt(startedAt: Date, dueAt: Date): Date {
  const start = startedAt.getTime();
  return new Date(start + Math.floor((dueAt.getTime() - start) * SLA_WARNING_RATIO));
}

/**
 * Stan SLA w chwili `now`. `closedAt` to zamknięcie albo anulowanie zadania (`null`, gdy otwarte): SLA wtedy
 * stoi i zostaje `MET` albo `BREACHED`.
 */
export function issueSlaStatus(
  sla: { readonly startedAt: string | Date; readonly dueAt: string | Date; readonly breachedAt: string | Date | null },
  closedAt: string | Date | null,
  now: Date,
): SlaStatus {
  if (sla.breachedAt !== null) return "BREACHED";
  const startedAt = new Date(sla.startedAt);
  const dueAt = new Date(sla.dueAt);
  if (closedAt !== null) {
    return new Date(closedAt).getTime() <= dueAt.getTime() ? "MET" : "BREACHED";
  }
  if (now.getTime() >= dueAt.getTime()) return "BREACHED";
  if (now.getTime() >= slaWarningAt(startedAt, dueAt).getTime()) return "AT_RISK";
  return "ON_TRACK";
}
