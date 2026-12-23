import type { TeamMember } from "@kivotasks/client";
import {
  findActiveMentionQuery,
  formatMemberName,
  insertMentionToken,
  type ActiveMentionQuery,
} from "@kivotasks/client/display";

/** Osoba wybrana z podpowiedzi: w polu widać `@Anna Nowak`, a identyfikator dochodzi przy wysyłaniu. */
export interface PickedMention {
  readonly name: string;
  readonly member: TeamMember;
}

const WORD = /[\p{L}\p{N}_]/u;

const plainName = (member: TeamMember): string =>
  formatMemberName(member)
    .replace(/[[\]()\r\n]/g, "")
    .trim();

/** Wpisywana wzmianka przed kursorem; gotowa `@Anna Nowak` nie otwiera podpowiedzi drugi raz. */
export function activeMention(
  text: string,
  cursor: number,
  picked: readonly PickedMention[],
): ActiveMentionQuery | null {
  const query = findActiveMentionQuery(text, cursor);
  if (!query) return null;
  return picked.some(({ name }) => `${query.query} `.startsWith(`${name} `)) ? null : query;
}

export interface MentionInsert {
  readonly text: string;
  readonly cursor: number;
  readonly picked: readonly PickedMention[];
}

/** Wstawia wybraną osobę w miejsce wpisanego `@zapytania`. */
export function insertMention(
  text: string,
  range: Pick<ActiveMentionQuery, "start" | "end">,
  member: TeamMember,
  picked: readonly PickedMention[],
): MentionInsert {
  const name = plainName(member);
  const taken = picked.some((other) => other.name === name && other.member.accountId !== member.accountId);
  if (!name || taken) {
    // Dwie osoby o tym samym nazwisku: druga dostaje pełny zapis, bo sam tekst by ich nie odróżnił
    const { nextText, nextCursorPos } = insertMentionToken(text, range, member);
    return { text: nextText, cursor: nextCursorPos, picked };
  }
  const label = `@${name} `;
  return {
    text: `${text.slice(0, range.start)}${label}${text.slice(range.end)}`,
    cursor: range.start + label.length,
    picked: picked.some((other) => other.name === name) ? picked : [...picked, { name, member }],
  };
}

/** Treść do wysłania: `@Anna Nowak` zamienione na zapis wzmianki `@[Anna Nowak](identyfikator)`. */
export function withMentionTokens(text: string, picked: readonly PickedMention[]): string {
  // Najdłuższe najpierw, żeby „Anna Nowak-Lis” nie stała się wzmianką „Anna Nowak”
  const names = [...picked].sort((a, b) => b.name.length - a.name.length);
  let result = "";
  let position = 0;
  while (position < text.length) {
    const match = names.find(({ name }) => {
      if (text[position] !== "@" || !text.startsWith(name, position + 1)) return false;
      const before = text[position - 1] ?? "";
      const after = text[position + 1 + name.length] ?? "";
      return !WORD.test(before) && !WORD.test(after);
    });
    if (match) {
      result += `@[${match.name}](${match.member.accountId})`;
      position += 1 + match.name.length;
    } else {
      result += text[position]!;
      position += 1;
    }
  }
  return result;
}
