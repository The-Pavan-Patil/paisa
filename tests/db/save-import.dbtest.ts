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
const pay = (date: string, deposit: number): FixtureTxn => ({
  date,
  text: "NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL",
  ref: `PAY${date.replace(/\//g, "")}${deposit}`,
  deposit,
});
const shop = (date: string, withdrawal: number): FixtureTxn => ({
  date,
  text: "UPI-CORNER SHOP-SHOP@EXAMPLE-THINGS",
  ref: `SHOP${date.replace(/\//g, "")}${withdrawal}`,
  withdrawal,
});
const batchOf = async (user: string, batchId: string) =>
  (
    await db.select<{ status: string; committed: boolean; imported_count: number; skipped_count: number }>(
      user,
      `select status, committed_at is not null as committed, imported_count, skipped_count
       from public.import_batches where id = '${batchId}'`,
    )
  )[0];
const commits = async (user: string) =>
  (await db.select(user, "select id from public.audit_events where action = 'statement_import_commit'")).length;

describe("commit_statement_import_batch", () => {
  it("files every row under the month of its own date", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("31/10/26", 100), shop("01/11/26", 200)]);
    expect(await save(db, user, batch_id)).toMatchObject({ status: "saved", saved: 2, left_out: 0, waiting: 0 });
    expect((await ledger(db, user)).expenses).toEqual([
      { month: "2026-10", rupees: 100, merchant_name: "UPI from Corner Shop" },
      { month: "2026-11", rupees: 200, merchant_name: "UPI from Corner Shop" },
    ]);
  });

  it("writes each kind of entry, links it, and leaves out own transfers", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [
      shop("02/12/26", 20),
      { date: "05/12/26", text: "ACH D- T0001-PARAG PARIKH", ref: "900001", withdrawal: 5000 },
      { date: "06/12/26", text: "IMPS-1-A FRIEND-BANK-DINNER", ref: "900002", deposit: 1500 },
      { date: "07/12/26", text: "SELF TO SELF", ref: "900003", withdrawal: 700 },
    ]);
    await db.exec(
      user,
      `update public.imported_transactions set resolution_type = 'own_transfer' where amount_paise = 70000;
       update public.imported_transactions set staging_meta = '{"fund_name":"Example Fund"}' where amount_paise = 500000`,
    );
    expect(await save(db, user, batch_id)).toMatchObject({ saved: 3, left_out: 1, waiting: 0, salary: [] });
    expect(await ledger(db, user)).toEqual({
      salary: [],
      credits: [{ month: "2026-12", rupees: 1500, description: "IMPS from A Friend" }],
      expenses: [{ month: "2026-12", rupees: 20, merchant_name: "UPI from Corner Shop" }],
      investments: [
        {
          month: "2026-12",
          rupees: 5000,
          kind: "other",
          account_source: "Example Fund",
          notes: "Imported: Example Fund",
        },
      ],
    });
    expect(
      await db.select(
        user,
        `select t.review_status, t.linked_table, coalesce(e.id, i.id, c.id) = t.linked_row_id as linked
         from public.imported_transactions t
         left join public.expense_entries e on e.imported_transaction_id = t.id and e.id = t.linked_expense_id
         left join public.investment_entries i on i.imported_transaction_id = t.id and i.id = t.linked_investment_id
         left join public.additional_credit_entries c on c.imported_transaction_id = t.id and c.id = t.linked_credit_id
         order by t.txn_date`,
      ),
    ).toEqual([
      { review_status: "imported", linked_table: "expense_entries", linked: true },
      { review_status: "imported", linked_table: "investment_entries", linked: true },
      { review_status: "imported", linked_table: "additional_credit_entries", linked: true },
      { review_status: "skipped", linked_table: null, linked: null },
    ]);
    expect(await batchOf(user, batch_id)).toEqual({
      status: "committed",
      committed: true,
      imported_count: 3,
      skipped_count: 1,
    });
  });

  it("keeps the upload open until every row is saved or left out", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [1, 2, 3, 4, 5].map((n) => shop(`0${n}/12/26`, n * 10)));
    const ids = await rowIds(db, user, batch_id);

    expect(await save(db, user, batch_id, ids.slice(0, 3))).toMatchObject({ saved: 3, waiting: 2 });
    expect(await batchOf(user, batch_id)).toMatchObject({ status: "reviewing", committed: true, imported_count: 3 });

    expect(await save(db, user, batch_id, ids.slice(3))).toMatchObject({ saved: 2, waiting: 0 });
    expect(await batchOf(user, batch_id)).toMatchObject({ status: "committed", imported_count: 5 });
    expect((await ledger(db, user)).expenses).toHaveLength(5);
    expect(await commits(user)).toBe(2);
  });

  it("leaves rows without a type waiting", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20), shop("03/12/26", 30)]);
    await db.exec(user, "update public.imported_transactions set resolution_type = 'pending' where amount_paise = 3000");
    expect(await save(db, user, batch_id)).toMatchObject({ saved: 1, waiting: 1 });
    expect(await batchOf(user, batch_id)).toMatchObject({ status: "reviewing" });
  });

  // 12 rows end on 16 December. 11 cuts that day in half, 6 falls between two identical rows.
  for (const cut of [12, 11, 6]) {
    it(`gives the same December from ${cut} rows and then the full month as from the full file alone`, async () => {
      const [parts, whole] = [await db.createUser(), await db.createUser()];
      await save(db, parts, (await stage(db, parts, DECEMBER.slice(0, cut))).batch_id);
      await save(db, parts, (await stage(db, parts, DECEMBER)).batch_id);
      await save(db, whole, (await stage(db, whole, DECEMBER)).batch_id);

      const result = await ledger(db, parts);
      expect(result).toEqual(await ledger(db, whole));
      expect(result.salary).toEqual([{ month: "2026-12", rupees: 85000 }]);
      // The returned payment and its refund are both left out.
      expect(result.credits.map((c) => c.rupees)).toEqual([1500]);
      expect(result.investments).toHaveLength(1);
      expect(result.expenses).toHaveLength(10);
    });
  }

  it("writes nothing when the same save arrives again", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, DECEMBER);
    const ids = await rowIds(db, user, batch_id);
    expect(await save(db, user, batch_id, ids)).toMatchObject({ saved: 13, left_out: 2 });
    const [once, saved] = [await ledger(db, user), await batchOf(user, batch_id)];

    expect(await save(db, user, batch_id, ids)).toMatchObject({ status: "saved", saved: 0, left_out: 0, waiting: 0 });
    expect(await ledger(db, user)).toEqual(once);
    expect(await batchOf(user, batch_id)).toEqual(saved);
    expect(await commits(user)).toBe(1);
  });

  it("writes entries once when two saves arrive together", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, DECEMBER);
    const ids = await rowIds(db, user, batch_id);
    const list = ids.map((id) => `'${id}'`).join(",");
    const slow = db.exec(
      user,
      `select public.commit_statement_import_batch('${batch_id}', array[${list}]::uuid[]); select pg_sleep(1)`,
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    const [second] = await Promise.all([save(db, user, batch_id, ids), slow]);
    expect(second).toMatchObject({ status: "saved", saved: 0 });
    expect((await ledger(db, user)).expenses).toHaveLength(10);
  });

  describe("salary", () => {
    it("confirms a salary already set to the same amount", async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-12", 85000);
      const { batch_id } = await stage(db, user, [pay("04/12/26", 85000)]);
      expect(await save(db, user, batch_id)).toMatchObject({
        saved: 1,
        salary: [{ month: "2026-12", outcome: "confirmed" }],
      });
      expect(await ledger(db, user)).toEqual({ ...EMPTY, salary: [{ month: "2026-12", rupees: 85000 }] });
    });

    it("asks before touching a salary set to another amount, and writes nothing until then", async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-12", 82000);
      const { batch_id } = await stage(db, user, [shop("02/12/26", 20), pay("04/12/26", 85000)]);
      const [salaryRow] = await rowIds(db, user, batch_id, "direction = 'credit'");
      expect(await save(db, user, batch_id)).toEqual({
        status: "salary_choice_needed",
        rows: [{ id: salaryRow, month: "2026-12", current_paise: 8_200_000, statement_paise: 8_500_000 }],
      });
      expect(await ledger(db, user)).toEqual({ ...EMPTY, salary: [{ month: "2026-12", rupees: 82000 }] });
      expect(await rowIds(db, user, batch_id, "review_status = 'pending'")).toHaveLength(2);
      expect(await batchOf(user, batch_id)).toMatchObject({ status: "reviewing", committed: false });
    });

    for (const [choice, rupees, outcome] of [
      ["keep", 82000, "kept"],
      ["use_statement", 85000, "updated"],
    ] as const) {
      it(`leaves ₹${rupees} after "${choice}"`, async () => {
        const user = await db.createUser();
        await setSalary(db, user, "2026-12", 82000);
        const { batch_id } = await stage(db, user, [shop("02/12/26", 20), pay("04/12/26", 85000)]);
        const [salaryRow] = await rowIds(db, user, batch_id, "direction = 'credit'");
        expect(await save(db, user, batch_id, undefined, { [salaryRow!]: choice })).toMatchObject({
          saved: 2,
          salary: [{ month: "2026-12", outcome }],
        });
        const result = await ledger(db, user);
        expect(result.salary).toEqual([{ month: "2026-12", rupees }]);
        expect(result.credits).toEqual([]);
        expect(
          await db.select(
            user,
            `select staging_meta->>'salary_outcome' as outcome, (staging_meta->>'previous_salary_paise')::bigint as previous,
                    linked_table from public.imported_transactions where id = '${salaryRow}'`,
          ),
        ).toEqual([
          choice === "keep"
            ? { outcome, previous: null, linked_table: null }
            : { outcome, previous: 8_200_000, linked_table: "monthly_salary" },
        ]);
      });
    }

    it("takes the largest credit as the salary when none is set", async () => {
      const user = await db.createUser();
      const { batch_id } = await stage(db, user, [pay("01/12/26", 4500), pay("04/12/26", 85000)]);
      expect(await save(db, user, batch_id)).toMatchObject({
        saved: 2,
        salary: [
          { month: "2026-12", outcome: "extra_credit" },
          { month: "2026-12", outcome: "set" },
        ],
      });
      const result = await ledger(db, user);
      expect(result.salary).toEqual([{ month: "2026-12", rupees: 85000 }]);
      expect(result.credits.map((c) => c.rupees)).toEqual([4500]);
    });

    it("prefers the credit that equals the set salary over a larger one", async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-12", 85000);
      const { batch_id } = await stage(db, user, [pay("04/12/26", 85000), pay("20/12/26", 120000)]);
      expect(await save(db, user, batch_id)).toMatchObject({
        salary: [
          { month: "2026-12", outcome: "confirmed" },
          { month: "2026-12", outcome: "extra_credit" },
        ],
      });
      const result = await ledger(db, user);
      expect(result.salary).toEqual([{ month: "2026-12", rupees: 85000 }]);
      expect(result.credits.map((c) => c.rupees)).toEqual([120000]);
    });

    it("counts a later salary row as extra credit once the month has one from a statement", async () => {
      const user = await db.createUser();
      await save(db, user, (await stage(db, user, [pay("04/12/26", 85000)])).batch_id);
      const later = await stage(db, user, [pay("04/12/26", 85000), pay("20/12/26", 15000)]);
      expect(await save(db, user, later.batch_id)).toMatchObject({
        saved: 1,
        salary: [{ month: "2026-12", outcome: "extra_credit" }],
      });
      const result = await ledger(db, user);
      expect(result.salary).toEqual([{ month: "2026-12", rupees: 85000 }]);
      expect(result.credits.map((c) => c.rupees)).toEqual([15000]);
    });

    it("treats each month's salary on its own", async () => {
      const user = await db.createUser();
      const { batch_id } = await stage(db, user, [pay("30/11/26", 80000), pay("31/12/26", 85000)]);
      await save(db, user, batch_id);
      expect((await ledger(db, user)).salary).toEqual([
        { month: "2026-11", rupees: 80000 },
        { month: "2026-12", rupees: 85000 },
      ]);
    });

    it("recognises a salary saved before this change", async () => {
      const user = await db.createUser();
      await save(db, user, (await stage(db, user, [pay("04/12/26", 85000)])).batch_id);
      await db.exec(user, "update public.imported_transactions set staging_meta = staging_meta - 'salary_outcome'");
      const later = await stage(db, user, [pay("04/12/26", 85000), pay("20/12/26", 15000)]);
      expect(await save(db, user, later.batch_id)).toMatchObject({
        salary: [{ month: "2026-12", outcome: "extra_credit" }],
      });
    });
  });

  describe("salary across uploads", () => {
    // The employer pays a small amount before the salary, so a part-month upload sees it first.
    const MONTH = [
      pay("01/12/26", 4500),
      shop("02/12/26", 20),
      pay("04/12/26", 85000),
      shop("05/12/26", 30),
      pay("20/12/26", 1200),
    ];
    const outcomes = (r: SaveResult) => (r.salary as { outcome: string }[]).map((s) => s.outcome);

    /** Stages and saves, giving the same answer each time a salary question comes back. */
    async function upload(user: string, txns: FixtureTxn[], answer?: string) {
      const { batch_id } = await stage(db, user, txns);
      const choices: Record<string, string> = {};
      for (;;) {
        const result = await save(db, user, batch_id, undefined, choices);
        if (result.status !== "salary_choice_needed" || !answer) return { batch_id, result };
        for (const row of result.rows as { id: string }[]) {
          if (choices[row.id]) throw new Error("the same question came back");
          choices[row.id] = answer;
        }
      }
    }
    const income = async (user: string) => {
      const l = await ledger(db, user);
      return { salary: l.salary.map((s) => s.rupees), credits: l.credits.map((c) => c.rupees) };
    };
    const RIGHT = { salary: [85000], credits: [1200, 4500] };

    for (const cut of [1, 2, 3, 4]) {
      it(`gives the right income from ${cut} rows and then the rest, with the salary set by hand`, async () => {
        for (const answer of ["keep", "extra_credit"]) {
          const user = await db.createUser();
          await setSalary(db, user, "2026-12", 85000);
          await upload(user, MONTH.slice(0, cut), answer);
          await upload(user, MONTH, answer);
          expect(await income(user)).toEqual(RIGHT);
        }
      });

      it(`gives the right income from ${cut} rows and then the rest, with no salary set`, async () => {
        const user = await db.createUser();
        await upload(user, MONTH.slice(0, cut), "use_statement");
        await upload(user, MONTH, "use_statement");
        expect(await income(user)).toEqual(RIGHT);
      });
    }

    it("asks when a larger salary arrives after a statement set a smaller one", async () => {
      const user = await db.createUser();
      await upload(user, [MONTH[0]!]);
      const { batch_id } = await stage(db, user, MONTH.slice(0, 3));
      const [row] = await rowIds(db, user, batch_id, "direction = 'credit'");
      expect(await save(db, user, batch_id)).toEqual({
        status: "salary_choice_needed",
        rows: [{ id: row, month: "2026-12", current_paise: 450_000, statement_paise: 8_500_000 }],
      });
      expect(await income(user)).toEqual({ salary: [4500], credits: [] });

      expect(await save(db, user, batch_id, undefined, { [row!]: "use_statement" })).toMatchObject({
        saved: 2,
        salary: [{ month: "2026-12", outcome: "set", moved_paise: 450_000 }],
      });
      expect(await income(user)).toEqual({ salary: [85000], credits: [4500] });
    });

    for (const answer of ["keep", "extra_credit"]) {
      it(`adds the larger one as extra credit after "${answer}"`, async () => {
        const user = await db.createUser();
        await upload(user, [MONTH[0]!]);
        const { result } = await upload(user, MONTH.slice(0, 3), answer);
        expect(outcomes(result)).toEqual(["extra_credit"]);
        expect(await income(user)).toEqual({ salary: [4500], credits: [85000] });
      });
    }

    it("adds a row that is not the salary as extra credit, and leaves the set salary alone", async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-12", 85000);
      const { result } = await upload(user, [MONTH[0]!], "extra_credit");
      expect(outcomes(result)).toEqual(["extra_credit"]);
      expect(await income(user)).toEqual({ salary: [85000], credits: [4500] });
    });

    it("asks about the next row when the first is not the salary", async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-12", 85000);
      const { batch_id } = await stage(db, user, [pay("04/12/26", 84900), pay("20/12/26", 90000)]);
      const [salary, bonus] = await rowIds(db, user, batch_id);
      expect(await save(db, user, batch_id)).toMatchObject({ rows: [{ id: bonus }] });
      const choices = { [bonus!]: "extra_credit" };
      expect(await save(db, user, batch_id, undefined, choices)).toMatchObject({ rows: [{ id: salary }] });
      await save(db, user, batch_id, undefined, { ...choices, [salary!]: "keep" });
      expect(await income(user)).toEqual({ salary: [85000], credits: [90000] });
    });

    it("confirms the real salary after the owner corrected a wrong one by hand", async () => {
      const user = await db.createUser();
      await upload(user, [MONTH[0]!]);
      await setSalary(db, user, "2026-12", 85000);
      const { result } = await upload(user, MONTH.slice(0, 3));
      expect(result).toMatchObject({ salary: [{ outcome: "confirmed", moved_paise: 450_000 }] });
      expect(await income(user)).toEqual({ salary: [85000], credits: [4500] });
    });

    it("does not ask about a smaller credit once the owner kept their own figure", async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-12", 82000);
      await upload(user, [MONTH[2]!], "keep");
      const { result } = await upload(user, MONTH.slice(2));
      expect(outcomes(result)).toEqual(["extra_credit"]);
      expect(await income(user)).toEqual({ salary: [82000], credits: [1200] });
    });

    it("asks when a larger salary follows one saved before outcomes were stored", async () => {
      const user = await db.createUser();
      await upload(user, [MONTH[0]!]);
      await db.exec(user, "update public.imported_transactions set staging_meta = staging_meta - 'salary_outcome'");
      await upload(user, MONTH.slice(0, 3), "use_statement");
      expect(await income(user)).toEqual({ salary: [85000], credits: [4500] });
    });

    it("never counts a row twice when either upload is undone and saved again", async () => {
      for (const undone of ["first", "second"] as const) {
        const user = await db.createUser();
        const first = await upload(user, [MONTH[0]!]);
        const second = await upload(user, MONTH.slice(0, 3), "use_statement");
        const { batch_id } = undone === "first" ? first : second;
        await db.select(user, `select public.undo_statement_import_batch('${batch_id}') as r`);
        expect(await income(user)).toEqual(
          undone === "first" ? { salary: [85000], credits: [] } : { salary: [], credits: [4500] },
        );
        await save(db, user, batch_id);
        expect(await income(user)).toEqual({ salary: [85000], credits: [4500] });
      }
    });

    it("names a closed month when confirming the salary would move an earlier row", async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-12", 85000);
      await upload(user, [MONTH[0]!], "keep");
      await db.exec(user, `insert into public.month_locks (user_id, month) values ('${user}', '2026-12-01')`);
      const { result } = await upload(user, [MONTH[0]!, MONTH[2]!]);
      expect(result).toEqual({ status: "month_closed", months: ["2026-12"] });
    });

    it("waits for a save of another upload that has not finished", async () => {
      const user = await db.createUser();
      const first = await stage(db, user, [pay("04/12/26", 85000)]);
      const second = await stage(db, user, [pay("20/12/26", 1200)]);
      const [row] = await rowIds(db, user, first.batch_id);
      const slow = db.exec(
        user,
        `select public.commit_statement_import_batch('${first.batch_id}', array['${row}']::uuid[]); select pg_sleep(1)`,
      );
      await new Promise((resolve) => setTimeout(resolve, 400));
      const [result] = await Promise.all([save(db, user, second.batch_id), slow]);
      expect(outcomes(result)).toEqual(["extra_credit"]);
      expect(await income(user)).toEqual({ salary: [85000], credits: [1200] });
    });
  });

  describe("closed months", () => {
    const close = (user: string, month: string) =>
      db.exec(user, `insert into public.month_locks (user_id, month) values ('${user}', '${month}-01')`);

    it("name the closed month and write nothing, not even for the open one", async () => {
      const user = await db.createUser();
      const { batch_id } = await stage(db, user, [shop("31/10/26", 100), shop("01/11/26", 200)]);
      await close(user, "2026-10");
      expect(await save(db, user, batch_id)).toEqual({ status: "month_closed", months: ["2026-10"] });
      expect(await ledger(db, user)).toEqual(EMPTY);

      const november = await rowIds(db, user, batch_id, "txn_date >= '2026-11-01'");
      expect(await save(db, user, batch_id, november)).toMatchObject({ saved: 1, waiting: 1 });
      expect((await ledger(db, user)).expenses).toMatchObject([{ month: "2026-11" }]);
    });

    it("do not matter for rows that write no entry", async () => {
      const user = await db.createUser();
      await setSalary(db, user, "2026-10", 85000);
      const { batch_id } = await stage(db, user, [pay("04/10/26", 85000), shop("05/10/26", 50)]);
      await db.exec(user, "update public.imported_transactions set resolution_type = 'ignore' where direction = 'debit'");
      await close(user, "2026-10");
      expect(await save(db, user, batch_id)).toMatchObject({
        status: "saved",
        saved: 1,
        left_out: 1,
        salary: [{ month: "2026-10", outcome: "confirmed" }],
      });
    });
  });

  it("asks for a missing fund name and writes nothing", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [
      shop("02/12/26", 20),
      { date: "05/12/26", text: "ACH D- T0002-SOME MANDATE", ref: "900004", withdrawal: 5000 },
    ]);
    await db.exec(
      user,
      `update public.imported_transactions set staging_meta = '{"requires_fund_name":true}' where resolution_type = 'investment_debit'`,
    );
    const ids = await rowIds(db, user, batch_id, "resolution_type = 'investment_debit'");
    expect(await save(db, user, batch_id)).toEqual({ status: "fund_name_needed", ids });
    expect(await ledger(db, user)).toEqual(EMPTY);
  });

  it("does not find another user's upload", async () => {
    const [owner, other] = [await db.createUser(), await db.createUser()];
    const { batch_id } = await stage(db, owner, [shop("02/12/26", 20)]);
    const ids = await rowIds(db, owner, batch_id);
    expect(await save(db, other, batch_id, ids)).toEqual({ status: "rows_not_found", ids });
    expect(await ledger(db, owner)).toEqual(EMPTY);
    expect(await ledger(db, other)).toEqual(EMPTY);
  });

  it("saves nothing when one of the rows belongs to another upload", async () => {
    const user = await db.createUser();
    const first = await stage(db, user, [shop("02/12/26", 20)]);
    const second = await stage(db, user, [shop("03/12/26", 30)]);
    const [a] = await rowIds(db, user, first.batch_id);
    const [b] = await rowIds(db, user, second.batch_id);
    expect(await save(db, user, first.batch_id, [a!, b!])).toEqual({ status: "rows_not_found", ids: [b] });
    expect(await ledger(db, user)).toEqual(EMPTY);
  });
});
