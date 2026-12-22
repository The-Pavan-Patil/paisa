import { readdirSync, readFileSync } from "node:fs";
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

  it("hold nothing of month close: no locks, no carry-forward, no close or reopen, no month-open trigger", async () => {
    expect(
      await db.admin(
        `select to_regclass('public.month_locks') as locks, to_regclass('public.carry_forward_entries') as carry,
                to_regprocedure('public.close_month(date)') as close, to_regprocedure('public.reopen_months_from(date)') as reopen,
                to_regprocedure('public.assert_month_open()') as trigger_fn,
                (select count(*)::int from pg_trigger where tgname like '%_month_open') as triggers`,
      ),
    ).toEqual([{ locks: null, carry: null, close: null, reopen: null, trigger_fn: null, triggers: 0 }]);
  });

  it("give a new user a profile and 14 categories", async () => {
    const user = await db.createUser();
    expect(await db.select(user, "select id from public.profiles")).toEqual([{ id: user }]);
    expect(await db.select(user, "select name from public.categories")).toHaveLength(14);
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
         do $$ begin raise exception 'refused:2026-10'; end $$`,
      ),
    ).rejects.toThrow("refused:2026-10");
    expect(await db.select(user, "select name from public.categories where name = 'Kept?'")).toEqual([]);
  });

  it("quote json safely", async () => {
    const value = { text: "O'Neil \\ $$ \"x\" ₹", n: 12050 };
    expect(await db.admin(`select ${json(value)} as v`)).toEqual([{ v: value }]);
  });
});

/** Drops month close. The stage 1 and 2A checks read objects it drops, so their tests stop before it. */
const MONTH_CLOSE_CUT = "20261222120000";

/** Runs a go-live check. Each of its rows comes back as "section | item | detail". */
async function runCheck(target: TestDb, file: string): Promise<string[]> {
  const check = readFileSync(path.resolve(__dirname, "../../supabase/checks", file), "utf8");
  // A read-only transaction fails on any write.
  await target.admin(`begin read only;\n${check}\ncommit;`);
  const query = check.replace(/^--.*$/gm, "").trim().replace(/;$/, "");
  const rows = await target.admin<{ section: string; item: string; detail: string }>(query);
  return rows.map((r) => `${r.section} | ${r.item} | ${r.detail}`);
}

describe("stage 1 go-live", () => {
  const STAGE_1 = "20261216";
  const report = (target: TestDb) => runCheck(target, "stage1-preflight.sql");

  it("check reads a fresh database", async () => {
    const fresh = await createTestDb({ migrationsBefore: MONTH_CLOSE_CUT });
    try {
      expect(await report(fresh)).toEqual([
        "1 database | unique index on repeated rows | present",
        "1 database | check on linked tables | present",
        "1 database | commit function | p_batch_id uuid, p_ids uuid[], p_salary_choices jsonb",
        "2 rows | monthly_salary | 0",
        "2 rows | additional_credit_entries | 0",
        "2 rows | expense_entries | 0",
        "2 rows | investment_entries | 0",
        "2 rows | import_batches | 0",
        "2 rows | imported_transactions | 0",
        "3 saved under another month | none | ",
        "4 closed months | none | ",
        "5 salary also added as extra credit | none | ",
      ]);
    } finally {
      await fresh.drop();
    }
  });

  it("check reads the old database, and the migrations apply over its data", async () => {
    const old = await createTestDb({ migrationsBefore: STAGE_1 });
    try {
      const user = await old.createUser();
      const batch = "00000000-0000-4000-8000-000000000001";
      await old.exec(
        user,
        `insert into public.import_batches (id, user_id, source_provider, status, month)
         values ('${batch}', '${user}', 'hdfc_xls', 'reviewing', '2026-12-01');
         insert into public.imported_transactions
           (batch_id, user_id, upstream_txn_id, txn_date, amount_paise, direction, resolution_type, review_status, dedup_key)
         values ('${batch}', '${user}', gen_random_uuid()::text, '2026-11-30', 45050, 'debit', 'expense', 'pending', 'old-1'),
                ('${batch}', '${user}', gen_random_uuid()::text, '2026-12-01', 20000, 'debit', 'expense', 'pending', 'old-2'),
                ('${batch}', '${user}', gen_random_uuid()::text, '2026-12-04', 8500000, 'credit', 'salary_credit', 'pending', 'old-3');
         insert into public.monthly_salary (user_id, month, amount_paise) values ('${user}', '2026-12-01', 8500000);
         insert into public.month_locks (user_id, month) values ('${user}', '2026-10-01')`,
      );
      // The function that is live today files every row under the month picked at upload, and adds a salary
      // that is already set as extra credit.
      await old.exec(
        user,
        `select public.commit_statement_import_batch('${user}', '${batch}', '2026-12-01',
           (select array_agg(id) from public.imported_transactions))`,
      );

      const before = await report(old);
      expect(before).toContain(
        "1 database | commit function | p_user_id uuid, p_batch_id uuid, p_batch_month date, p_ids uuid[]",
      );
      expect(before).toContain("2 rows | expense_entries | 2");
      expect(before.filter((r) => /^[345]/.test(r))).toEqual([
        "3 saved under another month | 2026-11-30 | 450.50 in expense_entries, saved under 2026-12",
        "4 closed months | 2026-10 | ",
        "5 salary also added as extra credit | 2026-12 | 85000.00 as extra credit, salary is 85000.00",
      ]);

      await old.migrateFrom(STAGE_1, MONTH_CLOSE_CUT);
      const after = await report(old);
      expect(after).toContain("1 database | commit function | p_batch_id uuid, p_ids uuid[], p_salary_choices jsonb");
      expect(after.filter((r) => /^[2-5]/.test(r))).toEqual(before.filter((r) => /^[2-5]/.test(r)));
    } finally {
      await old.drop();
    }
  });
});

describe("stage 2A go-live", () => {
  const report = (target: TestDb) => runCheck(target, "stage2a-preflight.sql");
  const none = ["2 categories | users with both Transport and Travel | 0", "3 waiting rows | none | "];

  it("check says that stage 1 is missing, applied, or already followed by stage 2A", async () => {
    const target = await createTestDb({ migrationsBefore: "20261216" });
    try {
      const database = async () => (await report(target)).filter((r) => r.startsWith("1 "));
      expect(await database()).toEqual(["1 database | stage 1 | MISSING", "1 database | stage 2A | not applied"]);
      await target.migrateFrom("20261216", MONTH_CLOSE_CUT);
      expect(await database()).toEqual(["1 database | stage 1 | applied", "1 database | stage 2A | APPLIED"]);
    } finally {
      await target.drop();
    }
    const stage1 = await createTestDb({ migrationsBefore: "20261217" });
    try {
      expect(await report(stage1)).toEqual([
        "1 database | stage 1 | applied",
        "1 database | stage 2A | not applied",
        ...none,
        "4 investments | without a holding | 0, worth 0.00",
      ]);
    } finally {
      await stage1.drop();
    }
  });

  it("check counts what the owner has to know about, before and after the migrations", async () => {
    const old = await createTestDb({ migrationsBefore: "20261217" });
    try {
      const [user, other] = [await old.createUser(), await old.createUser()];
      const batch = "00000000-0000-4000-8000-000000000002";
      const row = (amount: number, type: string, status = "pending") =>
        `('${batch}', '${user}', gen_random_uuid()::text, '2026-12-01', ${amount}, 'debit', '${type}', '${status}')`;
      await old.exec(
        user,
        `insert into public.categories (user_id, name, is_expense) values ('${user}', 'Travel', true) on conflict do nothing;
         insert into public.categories (user_id, name, is_expense) values ('${user}', 'transport', true) on conflict do nothing;
         insert into public.import_batches (id, user_id, source_provider, status) values ('${batch}', '${user}', 'hdfc_xls', 'reviewing');
         insert into public.imported_transactions
           (batch_id, user_id, upstream_txn_id, txn_date, amount_paise, direction, resolution_type, review_status)
         values ${[row(100, "expense"), row(200, "expense"), row(300, "investment_debit"), row(400, "expense", "imported")].join(", ")};
         insert into public.investment_entries (user_id, month, kind, amount_paise) values ('${user}', '2026-12-01', 'other', 500050)`,
      );
      await old.exec(other, `insert into public.categories (user_id, name, is_expense) values ('${other}', 'Pets', true)`);

      const expected = [
        "2 categories | users with both Transport and Travel | 1",
        "3 waiting rows | expense | 2",
        "3 waiting rows | investment_debit | 1",
        "4 investments | without a holding | 1, worth 5000.50",
      ];
      expect((await report(old)).slice(2)).toEqual(expected);
      await old.migrateFrom("20261217");
      expect((await report(old)).slice(2)).toEqual(expected);
    } finally {
      await old.drop();
    }
  });
});
