import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DECEMBER, type FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { createTestDb, type TestDb } from "./harness";
import { stage, stageSql, type StageResult } from "./statements";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const masked = DECEMBER.map((t) => ({ ...t, text: t.text.replace("Q111122223", "***2223") }));
const rowCount = async (user: string) =>
  (await db.select(user, "select id from public.imported_transactions")).length;

describe("stage_statement_import", () => {
  // 12 rows end on 16 December. 11 cuts that day in half, 6 falls between two identical rows.
  for (const cut of [12, 11, 6]) {
    it(`adds only the new rows when the first ${cut} rows were uploaded before`, async () => {
      const user = await db.createUser();
      const first = await stage(db, user, DECEMBER.slice(0, cut));
      expect(first).toMatchObject({ total: cut, new: cut, repeats: 0, waiting: [] });

      const second = await stage(db, user, DECEMBER);
      expect(second).toMatchObject({ total: 15, new: 15 - cut, repeats: cut });
      expect(await rowCount(user)).toBe(15);
    });
  }

  it("recognises rows whose text the bank masked the second time", async () => {
    expect(masked).not.toEqual(DECEMBER);
    const user = await db.createUser();
    await stage(db, user, DECEMBER.slice(0, 12));
    expect(await stage(db, user, masked)).toMatchObject({ new: 3, repeats: 12 });
    expect(await rowCount(user)).toBe(15);
  });

  it("says where repeated rows still wait for review", async () => {
    const user = await db.createUser();
    const first = await stage(db, user, DECEMBER.slice(0, 12));
    await db.exec(
      user,
      `update public.imported_transactions set review_status = 'skipped' where txn_date = '2026-12-16'`,
    );
    const second = await stage(db, user, DECEMBER);
    expect(second.waiting).toEqual([{ batch_id: first.batch_id, rows: 10 }]);
  });

  it("reports nothing waiting once the first part was saved", async () => {
    const user = await db.createUser();
    await stage(db, user, DECEMBER.slice(0, 12));
    await db.exec(user, "update public.imported_transactions set review_status = 'imported'");
    expect((await stage(db, user, DECEMBER)).waiting).toEqual([]);
  });

  it("accepts the same file twice and adds nothing", async () => {
    const user = await db.createUser();
    await stage(db, user, DECEMBER);
    const again = await stage(db, user, DECEMBER);
    expect(again).toMatchObject({ total: 15, new: 0, repeats: 15 });
    expect(await rowCount(user)).toBe(15);
    expect(
      await db.select(
        user,
        `select status, raw_count, duplicate_count, month from public.import_batches where id = '${again.batch_id}'`,
      ),
    ).toEqual([{ status: "committed", raw_count: 15, duplicate_count: 15, month: null }]);
  });

  it("stores what the file says, and no guess", async () => {
    const user = await db.createUser();
    const [staged] = await db.select<{ r: StageResult }>(user, stageSql(DECEMBER));
    const { batch_id } = staged!.r;
    expect(
      await db.select(
        user,
        `select status, source_provider, source_filename, statement_from, statement_to, raw_count, duplicate_count,
                opening_balance_paise, closing_balance_paise, statement_check, month
         from public.import_batches where id = '${batch_id}'`,
      ),
    ).toEqual([
      {
        status: "reviewing",
        source_provider: "hdfc_xls",
        source_filename: "statement.xls",
        statement_from: "2026-12-01",
        statement_to: "2026-12-31",
        raw_count: 15,
        duplicate_count: 0,
        opening_balance_paise: 10_000_000,
        closing_balance_paise: null,
        statement_check: { status: "ok" },
        month: null,
      },
    ]);
    expect(
      await db.select(
        user,
        `select txn_date, amount_paise, direction, bank_ref, dedup_key, upstream_txn_id, merchant_raw, description_raw,
                narration_raw, normalized_merchant, review_status, resolution_type, detected_type, resolved_category_name,
                suggested_category_id, confidence_score, closing_balance_paise, staging_meta
         from public.imported_transactions where amount_paise = 500000`,
      ),
    ).toEqual([
      {
        txn_date: "2026-12-05",
        amount_paise: 500_000,
        direction: "debit",
        bank_ref: "400005",
        dedup_key: "v2|2026-12-05|500000|debit|400005|1",
        upstream_txn_id: "v2|2026-12-05|500000|debit|400005|1",
        merchant_raw: "ACH Auto-Debit (SIP/EMI)",
        description_raw: "ACH D- T00001000000000001-PARAG PARIKH",
        narration_raw: "ACH D- T00001000000000001-PARAG PARIKH",
        normalized_merchant: "ACH Auto-Debit (SIP/EMI)",
        review_status: "pending",
        resolution_type: "pending",
        detected_type: null,
        resolved_category_name: null,
        suggested_category_id: null,
        confidence_score: null,
        closing_balance_paise: 16_196_000,
        staging_meta: { own_account: false },
      },
    ]);
  });

  it("keeps two identical rows without a reference", async () => {
    const user = await db.createUser();
    const cash: FixtureTxn = { date: "07/12/26", text: "ATM CASH", withdrawal: 500 };
    expect(await stage(db, user, [cash, cash])).toMatchObject({ total: 2, new: 2, repeats: 0 });
  });

  describe("with rows from before this change", () => {
    const shop: FixtureTxn = { date: "05/11/26", text: "UPI-SHOP", ref: "0000000000500001", withdrawal: 20 };
    const BALANCE = 9_998_000; // ₹1,00,000 less ₹20

    async function oldRow(user: string, key: string, status: string, balance = BALANCE): Promise<string> {
      const id = crypto.randomUUID();
      await db.exec(
        user,
        `with b as (insert into public.import_batches (user_id, month, status) values ('${user}', '2026-11-01', 'committed') returning id)
         insert into public.imported_transactions
           (id, user_id, batch_id, upstream_txn_id, txn_date, amount_paise, direction, dedup_key, closing_balance_paise, review_status)
         select '${id}', '${user}', b.id, 'old', '2026-11-05', 2000, 'debit', '${key}', ${balance}, '${status}' from b`,
      );
      return id;
    }

    it("recognises an old row by its balance and gives it the new key", async () => {
      const user = await db.createUser();
      const old = await oldRow(user, "2026-11-05|2000|debit|UPI-SHOP", "imported");
      expect(await stage(db, user, [shop])).toMatchObject({ new: 0, repeats: 1, waiting: [] });
      expect(await db.select(user, "select id, dedup_key, bank_ref from public.imported_transactions")).toEqual([
        { id: old, dedup_key: "v2|2026-11-05|2000|debit|500001|1", bank_ref: "500001" },
      ]);
    });

    it("does not recognise an old row with another balance", async () => {
      const user = await db.createUser();
      await oldRow(user, "2026-11-05|2000|debit|UPI-SHOP", "imported", BALANCE - 2000);
      expect(await stage(db, user, [shop])).toMatchObject({ new: 1, repeats: 0 });
    });

    it("matches two old look-alikes with two new rows, one each", async () => {
      const user = await db.createUser();
      await oldRow(user, "2026-11-05|2000|debit|UPI-SHOP A", "imported");
      await oldRow(user, "2026-11-05|2000|debit|UPI-SHOP B", "imported");
      // A refund in between brings the running balance back to the same figure.
      const refund = { ...shop, ref: "0000000000500002", withdrawal: -20 };
      const later = { ...shop, ref: "0000000000500003" };
      expect(await stage(db, user, [shop, refund, later])).toMatchObject({ total: 3, new: 1, repeats: 2 });
      expect(await stage(db, user, [shop, refund, later])).toMatchObject({ new: 0, repeats: 3 });
      expect(await rowCount(user)).toBe(3);
    });

    it("prefers the old row that was not marked as a duplicate", async () => {
      const user = await db.createUser();
      await oldRow(user, "2026-11-05|2000|debit|UPI-SHOP A", "duplicate");
      const real = await oldRow(user, "2026-11-05|2000|debit|UPI-SHOP B", "imported");
      await stage(db, user, [shop]);
      expect(
        await db.select(user, "select id from public.imported_transactions where dedup_key like 'v2|%'"),
      ).toEqual([{ id: real }]);
    });
  });

  it("stores each row once when two uploads arrive together", async () => {
    const user = await db.createUser();
    const results = await Promise.all([stage(db, user, DECEMBER), stage(db, user, DECEMBER)]);
    expect(results.map((r) => r.new).sort((a, b) => a - b)).toEqual([0, 15]);
    expect(await rowCount(user)).toBe(15);
  });

  it("waits for an upload that has not finished, then recognises its rows", async () => {
    const user = await db.createUser();
    // Keeps the first transaction open after staging, so the second one is certain to overlap it.
    const slow = db.exec(user, `${stageSql(DECEMBER)}; select pg_sleep(1)`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await rowCount(user)).toBe(0);
    const [second] = await Promise.all([stage(db, user, DECEMBER), slow]);
    expect(second).toMatchObject({ new: 0, repeats: 15 });
    expect(await rowCount(user)).toBe(15);
  });

  it("keeps two users apart", async () => {
    const [a, b] = [await db.createUser(), await db.createUser()];
    await stage(db, a, DECEMBER);
    expect(await stage(db, b, DECEMBER)).toMatchObject({ new: 15, repeats: 0, waiting: [] });
    expect(await rowCount(a)).toBe(15);
    expect(await rowCount(b)).toBe(15);
  });
});
