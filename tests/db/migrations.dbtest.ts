import { readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, json, type TestDb } from "./harness";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

describe("migrations on a fresh database", () => {
  it("apply, every one of them", async () => {
    const files = readdirSync(path.resolve(__dirname, "../../supabase/migrations")).filter((f) => f.endsWith(".sql"));
    expect(files.length).toBeGreaterThanOrEqual(7);
    // One object from the first migration and one only the last pre-existing one creates.
    const found = await db.admin<{ ledger: string | null; check_name: string | null }>(`
      select to_regclass('public.expense_entries')::text as ledger,
             (select conname from pg_constraint where conname = 'imported_transactions_linked_table_chk')::text as check_name`);
    expect(found).toEqual([
      { ledger: "expense_entries", check_name: "imported_transactions_linked_table_chk" },
    ]);
  });

  it("give a new user a profile and 8 categories", async () => {
    const user = await db.createUser();
    expect(await db.select(user, "select id from public.profiles")).toEqual([{ id: user }]);
    expect(await db.select(user, "select name from public.categories")).toHaveLength(8);
  });

  it("stop a user from reading or writing another user's expenses", async () => {
    const [owner, other] = [await db.createUser(), await db.createUser()];
    const insert = `insert into public.expense_entries (user_id, month, amount_paise) values ('${owner}', '2026-10-01', 100)`;
    await db.exec(owner, insert);
    expect(await db.select(owner, "select id from public.expense_entries")).toHaveLength(1);
    expect(await db.select(other, "select id from public.expense_entries")).toEqual([]);
    await expect(db.exec(other, insert)).rejects.toThrow(/row-level security/);
  });

  it("report the Postgres message when a statement fails, and keep nothing from it", async () => {
    const user = await db.createUser();
    await expect(
      db.exec(
        user,
        `insert into public.categories (user_id, name) values ('${user}', 'Kept?');
         do $$ begin raise exception 'month_closed:2026-10'; end $$`,
      ),
    ).rejects.toThrow("month_closed:2026-10");
    expect(await db.select(user, "select name from public.categories where name = 'Kept?'")).toEqual([]);
  });

  it("quote json safely", async () => {
    const value = { text: "O'Neil \\ $$ \"x\" ₹", n: 12050 };
    expect(await db.admin(`select ${json(value)} as v`)).toEqual([{ v: value }]);
  });
});
