import "server-only";
import {
  PERSON_LIST_KINDS,
  PersonListKind as PersonListKindSchema,
  UpdatePersonListRuleInput,
  type PersonListKind,
  type PersonListRule,
  type TeamPersonListRules,
} from "@kivotasks/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getIssuesStore } from "./issues-store";
import {
  canManagePersonListRule,
  canReadTeam,
  PERMISSION_DENIED_MESSAGE,
  requireAuthorizedSnapshot,
} from "./permissions";
import { listTeamPersonListRules, setTeamPersonListRule } from "./person-list-rules-store-prisma";

const TEAM_NOT_FOUND_MESSAGE = "Nie znaleziono zespołu";

export function parsePersonListKindParam(raw: string): PersonListKind {
  const parsed = PersonListKindSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "kind", message: "Niepoprawny rodzaj reguły przyjęć i odejść" },
    ]);
  }
  return parsed.data;
}

/**
 * Zwraca wszystkie trzy reguły przyjęć i odejść zespołu w stałej kolejności
 * (`COMPANY_JOIN`, `TEAM_JOIN`, `COMPANY_LEAVE`); wymaga odczytu zespołu.
 */
export async function getTeamPersonListRules(caller: Caller, teamId: string): Promise<TeamPersonListRules> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  if (!canReadTeam(snapshot, teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
  }
  const stored = await listTeamPersonListRules(caller, teamId);
  if (!stored) {
    throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
  }
  const byKind = new Map(stored.map((rule) => [rule.kind, rule]));
  return {
    rules: PERSON_LIST_KINDS.map((kind) => {
      const rule = byKind.get(kind);
      return {
        kind,
        template: rule?.template ?? null,
        updatedAt: rule?.updatedAt ?? null,
        canManage: canManagePersonListRule(snapshot, teamId, kind),
      };
    }),
  };
}

/**
 * Ustawia albo wyłącza (`templateId: null`) jedną regułę przyjęć i odejść zespołu.
 * `TEAM_JOIN` wymaga `teams.manage` na zespole, a `COMPANY_JOIN` i `COMPANY_LEAVE`
 * wymagają `teams.manage` w zakresie całej firmy (`ORGANIZATION`).
 */
export async function updateTeamPersonListRule(
  caller: Caller,
  teamId: string,
  kind: PersonListKind,
  rawInput: unknown,
): Promise<PersonListRule> {
  const snapshot = await requireAuthorizedSnapshot(caller);
  if (!canReadTeam(snapshot, teamId)) {
    throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
  }
  const team = await getIssuesStore().findTeamById(caller, teamId);
  if (!team) {
    throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
  }
  if (!canManagePersonListRule(snapshot, teamId, kind)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", PERMISSION_DENIED_MESSAGE);
  }
  const input = UpdatePersonListRuleInput.parse(rawInput);
  const saved = await setTeamPersonListRule(caller, teamId, kind, input.templateId);
  if (!saved) {
    throw new ApiFailure(404, "NOT_FOUND", TEAM_NOT_FOUND_MESSAGE);
  }
  return {
    kind: saved.kind,
    template: saved.template,
    updatedAt: saved.updatedAt,
    canManage: true,
  };
}
