import { afterAll, describe, expect, it } from "vitest";
import { createDb, uuidv7, withUser } from "../src/index.js";

const url =
  process.env.KIVOTASKS_TEST_APP_DATABASE_URL ??
  "postgresql://kivo_tasks_app:kivo_tasks_app@localhost:5436/kivo_tasks_test";
const db = createDb(url);

/** Kolejkę zdarzeń czyta proces wysyłający dla wszystkich firm, więc tam indeks firmy nie wystarcza. */
const CROSS_COMPANY_TABLES = ["outbox_events"];

afterAll(() => db.$disconnect());

describe("RLS i indeksy", () => {
  it("odczyt danych firmy zaczyna się od indeksu firmy, a nie od wierszy wszystkich firm", async () => {
    const tables = await db.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS "name" FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'organization_id'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relrowsecurity
      ORDER BY c.relname`;
    expect(tables.length).toBeGreaterThan(0);

    // Baza łączy polityki jednej operacji przez OR, więc polityka bez warunku firmy wyłącza indeks całej tabeli
    const withoutIndex: string[] = [];
    await withUser(db, { organizationId: uuidv7(), accountId: uuidv7() }, async (tx) => {
      await tx.$executeRaw`SELECT set_config('enable_seqscan', 'off', true)`;
      for (const { name } of tables) {
        const plan = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
          `EXPLAIN (COSTS OFF) SELECT * FROM "public"."${name}"`,
        );
        if (!plan.some((row) => /Index Cond: .*organization_id/.test(row["QUERY PLAN"]))) withoutIndex.push(name);
      }
    });
    expect(withoutIndex).toEqual(CROSS_COMPANY_TABLES);
  });
});
