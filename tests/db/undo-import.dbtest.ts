import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DECEMBER, type FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { createTestDb, type TestDb } from "./harness";
import { ledger, rowIds, save, setSalary, stage, type SaveResult } from "./statements";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const EMPTY = { salary: [], credits: [], expenses: [], investments: [] };
const shop = (date: string, withdrawal: number): FixtureTxn => ({
  date,
  text: "UPI-CORNER SHOP-SHOP@EXAMPLE-THINGS",
  ref: `SHOP${date.replace(/\//g, "")}${withdrawal}`,
  withdrawal,
});
const PAY: FixtureTxn = {
  date: "04/12/26",
  text: "NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL",
  ref: "EXMPN00000400004",
  deposit: 85000,
};

const call = (fn: string) => async (user: string, batchId: string) => {
  const [row] = await db.select<{ r: SaveResult }>(user, `select public.${fn}('${batchId}') as r`);
  return row!.r;
};
const undo = call("undo_statement_import_batch");
const remove = call("delete_statement_import_batch");

const statuses = async (user: string) =>
  db.select(
    user,
    "select review_status, count(*) as rows from public.imported_transactions group by 1 order by 1",
  );
const age = (user: string, days: number) =>
  db.exec(user, `update public.import_batches set committed_at = now() - interval '${days} days' where committed_at is not null`);
const close = (user: string, month: string) =>
  db.exec(user, `insert into public.month_locks (user_id, month) values ('${user}', '${month}-01')`);

describe("undo_statement_import_batch", () => {
  it("takes back everything a part-saved upload wrote", async () => {
    const user = await db.createUser();
    await db.exec(
      user,
      `insert into public.expense_entries (user_id, month, amount_paise, merchant_name) values ('${user}', '2026-12-01', 100, 'By hand')`,
    );
    const before = await ledger(db, user);
    const { batch_id } = await stage(db, user, DECEMBER);
    const ids = await rowIds(db, user, batch_id);
    expect(await save(db, user, batch_id, ids.slice(0, 8))).toMatchObject({ saved: 7, left_out: 1, waiting: 7 });

    expect(await undo(user, batch_id)).toEqual({ status: "done", removed: 7 });
    expect(await ledger(db, user)).toEqual(before);
    expect(await statuses(user)).toEqual([{ review_status: "pending", rows: 15 }]);
    expect(
      await db.select(
        user,
        `select status, committed_at, imported_count, skipped_count from public.import_batches where id = '${batch_id}'`,
      ),
    ).toEqual([{ status: "reviewing", committed_at: null, imported_count: 0, skipped_count: 0 }]);
    expect(
      await db.select(
        user,
        `select id from public.imported_transactions
         where linked_table is not null or linked_row_id is not null or linked_expense_id is not null
            or linked_credit_id is not null or linked_investment_id is not null
            or staging_meta ?| array['salary_outcome', 'previous_salary_paise']`,
      ),
    ).toEqual([]);
  });

  it("gives the same months again after a new save", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, DECEMBER);
    await save(db, user, batch_id);
    const first = await ledger(db, user);
    await undo(user, batch_id);
    expect(await ledger(db, user)).toEqual(EMPTY);
    await save(db, user, batch_id);
    expect(await ledger(db, user)).toEqual(first);
  });

  it("brings back rows that were left out, but not old duplicates", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 10), shop("03/12/26", 20), shop("04/12/26", 30)]);
    await db.exec(
      user,
      `update public.imported_transactions set resolution_type = 'ignore' where amount_paise = 1000;
       update public.imported_transactions set review_status = 'duplicate' where amount_paise = 2000`,
    );
    expect(await save(db, user, batch_id)).toMatchObject({ saved: 1, left_out: 1 });
    expect(await undo(user, batch_id)).toEqual({ status: "done", removed: 1 });
    expect(await statuses(user)).toEqual([
      { review_status: "pending", rows: 2 },
      { review_status: "duplicate", rows: 1 },
    ]);
  });

  it("records which entries it removed", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 10)]);
    await save(db, user, batch_id);
    const [entry] = await db.select<{ id: string }>(user, "select id from public.expense_entries");
    const [row] = await rowIds(db, user, batch_id);
    await undo(user, batch_id);
    expect(
      await db.select(
        user,
        `select entity_id, old_value_json->'ledger_rows_removed' as removed, old_value_json->'imported_transaction_ids' as rows
         from public.audit_events where action = 'statement_import_undo'`,
      ),
    ).toEqual([{ entity_id: batch_id, removed: [{ table: "expense_entries", id: entry!.id }], rows: [row] }]);
  });

  it("has nothing to undo before a save, after an undo, or for another user", async () => {
    const [user, other] = [await db.createUser(), await db.createUser()];
    const { batch_id } = await stage(db, user, [shop("02/12/26", 10)]);
    expect(await undo(user, batch_id)).toEqual({ status: "nothing_to_undo" });
    await save(db, user, batch_id);
    expect(await undo(other, batch_id)).toEqual({ status: "nothing_to_undo" });
    expect((await ledger(db, user)).expenses).toHaveLength(1);
    await undo(user, batch_id);
    expect(await undo(user, batch_id)).toEqual({ status: "nothing_to_undo" });
    expect(await db.select(user, "select id from public.audit_events where action = 'statement_import_undo'")).toHaveLength(1);
  });

  describe("and salary", () => {
    async function savedWith(setTo: number | null, choice?: "keep" | "use_statement") {
      const user = await db.createUser();
      if (setTo !== null) await setSalary(db, user, "2026-12", setTo);
      const { batch_id } = await stage(db, user, [PAY]);
      const [row] = await rowIds(db, user, batch_id);
      expect(await save(db, user, batch_id, undefined, choice ? { [row!]: choice } : {})).toMatchObject({ saved: 1 });
      return { user, batch_id };
    }
    const salaryAfterUndo = async ({ user, batch_id }: { user: string; batch_id: string }) => {
      expect(await undo(user, batch_id)).toMatchObject({ status: "done" });
      return (await ledger(db, user)).salary.map((s) => s.rupees);
    };

    it("restores the amount it replaced", async () => {
      expect(await salaryAfterUndo(await savedWith(82000, "use_statement"))).toEqual([82000]);
    });

    it("removes a salary the upload set", async () => {
      expect(await salaryAfterUndo(await savedWith(null))).toEqual([]);
    });

    it("leaves a salary it only confirmed or kept", async () => {
      expect(await salaryAfterUndo(await savedWith(85000))).toEqual([85000]);
      expect(await salaryAfterUndo(await savedWith(82000, "keep"))).toEqual([82000]);
    });

    it("removes a salary saved before outcomes were stored", async () => {
      const saved = await savedWith(null);
      await db.exec(saved.user, "update public.imported_transactions set staging_meta = '{}'");
      expect(await salaryAfterUndo(saved)).toEqual([]);
    });

    it("leaves a salary the owner changed by hand afterwards", async () => {
      for (const saved of [await savedWith(null), await savedWith(82000, "use_statement")]) {
        await setSalary(db, saved.user, "2026-12", 87000);
        expect(await salaryAfterUndo(saved)).toEqual([87000]);
      }
    });
  });
});

describe("delete_statement_import_batch", () => {
  it("removes a part-saved upload, so the file can be uploaded again from scratch", async () => {
    const [user, whole] = [await db.createUser(), await db.createUser()];
    const { batch_id } = await stage(db, user, DECEMBER);
    const ids = await rowIds(db, user, batch_id);
    await save(db, user, batch_id, ids.slice(0, 8));
    expect(await remove(user, batch_id)).toEqual({ status: "done", removed: 7 });
    expect(await ledger(db, user)).toEqual(EMPTY);
    expect(await db.select(user, "select id from public.import_batches")).toEqual([]);

    const again = await stage(db, user, DECEMBER);
    expect(again).toMatchObject({ new: 15, repeats: 0 });
    await save(db, user, again.batch_id);
    await save(db, whole, (await stage(db, whole, DECEMBER)).batch_id);
    expect(await ledger(db, user)).toEqual(await ledger(db, whole));
    expect(
      await db.select(
        user,
        `select entity_id, jsonb_array_length(old_value_json->'ledger_rows_removed') as removed
         from public.audit_events where action = 'statement_import_delete'`,
      ),
    ).toEqual([{ entity_id: batch_id, removed: 7 }]);
  });

  it("removes an upload with nothing saved at any age", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 10)]);
    await db.exec(user, "update public.imported_transactions set resolution_type = 'ignore'");
    expect(await save(db, user, batch_id)).toMatchObject({ saved: 0, left_out: 1 });
    await age(user, 30);
    expect(await remove(user, batch_id)).toEqual({ status: "done", removed: 0 });
    expect(await db.select(user, "select id from public.import_batches")).toEqual([]);
  });

  it("does not touch another user's upload", async () => {
    const [user, other] = [await db.createUser(), await db.createUser()];
    const { batch_id } = await stage(db, user, [shop("02/12/26", 10)]);
    expect(await remove(other, batch_id)).toEqual({ status: "nothing_to_undo" });
    expect(await db.select(user, "select id from public.import_batches")).toHaveLength(1);
  });

  it("makes an upload of the same rows wait, so they are new again", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 10)]);
    const slow = db.exec(user, `select public.delete_statement_import_batch('${batch_id}'); select pg_sleep(1)`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const [again] = await Promise.all([stage(db, user, [shop("02/12/26", 10)]), slow]);
    expect(again).toMatchObject({ new: 1, repeats: 0 });
    expect(await statuses(user)).toEqual([{ review_status: "pending", rows: 1 }]);
  });

  it("leaves a later, overlapping upload alone", async () => {
    const user = await db.createUser();
    const first = await stage(db, user, DECEMBER.slice(0, 12));
    await save(db, user, first.batch_id);
    const second = await stage(db, user, DECEMBER);
    await save(db, user, second.batch_id);

    expect(await remove(user, first.batch_id)).toEqual({ status: "done", removed: 10 });
    expect(await rowIds(db, user, second.batch_id, "review_status = 'imported'")).toHaveLength(3);
    const left = await ledger(db, user);
    expect(left.expenses.map((e) => e.rupees)).toEqual([800, 2200]);
    expect(left.credits.map((c) => c.rupees)).toEqual([1500]);
  });
});

describe("undo and delete", () => {
  for (const [name, act] of [
    ["undo", undo],
    ["delete", remove],
  ] as const) {
    it(`${name} is refused 8 days after the last save, and works after 6`, async () => {
      const user = await db.createUser();
      const { batch_id } = await stage(db, user, [shop("02/12/26", 10)]);
      await save(db, user, batch_id);
      await age(user, 8);
      expect(await act(user, batch_id)).toEqual({ status: "too_late" });
      expect((await ledger(db, user)).expenses).toHaveLength(1);
      await age(user, 6);
      expect(await act(user, batch_id)).toEqual({ status: "done", removed: 1 });
    });

    it(`${name} is refused when a month it would change is closed`, async () => {
      const user = await db.createUser();
      const { batch_id } = await stage(db, user, [shop("31/10/26", 100), shop("01/11/26", 200)]);
      await save(db, user, batch_id);
      const before = await ledger(db, user);
      await close(user, "2026-10");
      expect(await act(user, batch_id)).toEqual({ status: "month_closed", months: ["2026-10"] });
      expect(await ledger(db, user)).toEqual(before);
      expect(await statuses(user)).toEqual([{ review_status: "imported", rows: 2 }]);
    });

    it(`${name} ignores a closed month it would not change`, async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-12", 85000);
      const { batch_id } = await stage(db, user, [PAY]);
      await save(db, user, batch_id); // only confirms the salary
      await close(user, "2026-12");
      expect(await act(user, batch_id)).toEqual({ status: "done", removed: 0 });
      expect((await ledger(db, user)).salary).toHaveLength(1);
    });
  }
});
