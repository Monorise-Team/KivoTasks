import type { IssueTemplate, PersonListKind, PersonListRuleTemplate } from "@kivotasks/client";
import { formatSubtaskCount } from "./issue-template-ui";

export const PERSON_LISTS_SECTION_TITLE = "Przyjęcia i odejścia";

export const PERSON_LISTS_SECTION_DESCRIPTION =
  "KivoTasks sam tworzy zadanie z podzadaniami z wybranego szablonu, gdy osoba przychodzi albo odchodzi. Terminy podzadań liczą się w dniach roboczych od pierwszego albo ostatniego dnia pracy.";

export const PERSON_LIST_DISABLED_LABEL = "Wyłączone";

export const PERSON_LIST_COMPANY_WIDE_HINT = "Zmienić to może osoba, która zarządza zespołami w całej firmie.";

export const PERSON_LIST_ZERO_SUBTASKS_HINT = "Ten szablon nie ma podzadań, więc powstanie samo zadanie.";

export const PERSON_LIST_NO_TEMPLATES_PREFIX = "Najpierw dodaj szablon w zakładce";

export interface PersonListRuleMeta {
  readonly label: string;
  readonly description: string;
  readonly companyWide: boolean;
}

/** Etykiety, opisy i zakres uprawnień dla trzech rodzajów automatycznych list przyjęć i odejść. */
export const PERSON_LIST_RULE_META: Record<PersonListKind, PersonListRuleMeta> = {
  COMPANY_JOIN: {
    label: "Nowa osoba w firmie",
    description: "Gdy kadry zapiszą umowę w HiraHR, a bez HiraHR po dodaniu osoby w Portalu.",
    companyWide: true,
  },
  TEAM_JOIN: {
    label: "Nowa osoba w dziale",
    description: "Gdy ktoś dołącza do działu tego zespołu. Zmiana roli w dziale nie tworzy listy.",
    companyWide: false,
  },
  COMPANY_LEAVE: {
    label: "Odejście z firmy",
    description:
      "Najwcześniej 30 dni przed ostatnim dniem pracy z HiraHR, a bez HiraHR po oznaczeniu osoby jako byłej.",
    companyWide: true,
  },
};

export function getPersonListRuleMeta(kind: PersonListKind): PersonListRuleMeta {
  return PERSON_LIST_RULE_META[kind];
}

/** Krótkie podsumowanie liczby podzadań wybranego szablonu (z poprawną polską odmianą). */
export function formatPersonListTemplateSummary(subtaskCount: number): string {
  if (subtaskCount <= 0) {
    return PERSON_LIST_ZERO_SUBTASKS_HINT;
  }
  return formatSubtaskCount(subtaskCount);
}

export interface PersonListTemplateOption {
  readonly value: string;
  readonly label: string;
}

/**
 * Buduje opcje listy wyboru szablonu dla reguły przyjęć i odejść:
 * zawsze zaczyna się od „Wyłączone”, a przy brakującym bieżącym szablonie zachowuje jego pozycję.
 */
export function buildPersonListTemplateOptions(
  templates: readonly Pick<IssueTemplate, "id" | "name">[],
  currentTemplate?: Pick<PersonListRuleTemplate, "id" | "name"> | null,
): readonly PersonListTemplateOption[] {
  const options: PersonListTemplateOption[] = [{ value: "", label: PERSON_LIST_DISABLED_LABEL }];
  let hasCurrent = false;
  for (const template of templates) {
    options.push({ value: template.id, label: template.name });
    if (currentTemplate && template.id === currentTemplate.id) {
      hasCurrent = true;
    }
  }
  if (currentTemplate && !hasCurrent) {
    options.push({ value: currentTemplate.id, label: currentTemplate.name });
  }
  return options;
}

/** Tekst potwierdzenia (toast) po natychmiastowym zapisie reguły przyjęć i odejść. */
export function formatPersonListRuleSavedToast(
  kind: PersonListKind,
  previousTemplateId: string | null,
  nextTemplateId: string | null,
): string {
  const { label } = PERSON_LIST_RULE_META[kind];
  if (previousTemplateId === null && nextTemplateId !== null) {
    return `Włączono listę: ${label}`;
  }
  if (previousTemplateId !== null && nextTemplateId === null) {
    return `Wyłączono listę: ${label}`;
  }
  return `Zmieniono szablon: ${label}`;
}
