import type { TeamMember } from "@kivotasks/client";
import { describe, expect, it } from "vitest";
import { activeMention, insertMention, withMentionTokens, type PickedMention } from "../src/mentions";

const person = (accountId: string, firstName: string, lastName: string): TeamMember => ({
  accountId,
  employeeId: `employee-${accountId}`,
  firstName,
  lastName,
  absence: null,
});

const anna = person("11111111-1111-4111-8111-111111111111", "Anna", "Nowak");
const annaLis = person("22222222-2222-4222-8222-222222222222", "Anna", "Nowak-Lis");
const secondAnna = person("33333333-3333-4333-8333-333333333333", "Anna", "Nowak");

const picked = (member: TeamMember): PickedMention => ({ name: `${member.firstName} ${member.lastName}`, member });

describe("wzmianki w komentarzu na telefonie", () => {
  it("w polu widać nazwisko, a identyfikator dochodzi przy wysyłaniu", () => {
    const text = "Cześć @an, zerknij";
    const query = activeMention(text, 9, []);
    expect(query).toMatchObject({ start: 6, query: "an" });
    const inserted = insertMention(text, query!, anna, []);
    expect(inserted.text).toBe("Cześć @Anna Nowak , zerknij");
    expect(inserted.cursor).toBe("Cześć @Anna Nowak ".length);
    expect(withMentionTokens(inserted.text, inserted.picked)).toBe(`Cześć @[Anna Nowak](${anna.accountId}) , zerknij`);
  });

  it("gotowa wzmianka nie otwiera podpowiedzi drugi raz", () => {
    const text = "@Anna Nowak ";
    expect(activeMention(text, text.length, [picked(anna)])).toBeNull();
    expect(activeMention(text, text.length, [])).not.toBeNull();
    // Po wzmiance można wpisać następną osobę
    expect(activeMention(`${text}i @ja`, text.length + 5, [picked(anna)])).toMatchObject({ query: "ja" });
  });

  it("podobne nazwiska i adresy e-mail zostają nietknięte", () => {
    const people = [picked(anna), picked(annaLis)];
    expect(withMentionTokens("@Anna Nowak-Lis i @Anna Nowak.", people)).toBe(
      `@[Anna Nowak-Lis](${annaLis.accountId}) i @[Anna Nowak](${anna.accountId}).`,
    );
    expect(withMentionTokens("@Anna Nowakowska, a@Anna Nowak", people)).toBe("@Anna Nowakowska, a@Anna Nowak");
  });

  it("skasowana wzmianka nie wraca przy wysyłaniu", () => {
    expect(withMentionTokens("Jednak bez wzmianki", [picked(anna)])).toBe("Jednak bez wzmianki");
  });

  it("druga osoba o tym samym nazwisku dostaje pełny zapis", () => {
    const inserted = insertMention("@Anna", { start: 0, end: 5 }, secondAnna, [picked(anna)]);
    expect(inserted.text).toBe(`@[Anna Nowak](${secondAnna.accountId}) `);
    expect(withMentionTokens(inserted.text, inserted.picked)).toBe(inserted.text);
  });
});
