import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { createTestDb, type TestDb } from "./harness";
import { rowIds, save, setSalary, stage, type Period } from "./statements";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

type SavingsRow = {
  month: string;
  money_in_paise: number;
  money_out_paise: number;
  leftover_paise: number;
  savings_start_paise: number;
  savings_end_paise: number;
  in_progress: boolean;
  starts_on: string | null;
  has_statement: boolean;
  bank_in_paise: number;
  bank_out_paise: number;
  own_transfers_paise: number;
  left_out_paise: number;
  waiting_paise: number;
  manual_paise: number;
  unaccounted_paise: number;
};

/** 15 November 2026, midday in India. */
const MID_NOVEMBER = "2026-11-15T06:30:00Z";

const savings = (user: string, at = MID_NOVEMBER) =>
  db.select<SavingsRow>(user, `select * from public.savings_by_month('${at}'::timestamptz)`);
const monthOf = async (user: string, month: string, at = MID_NOVEMBER) =>
  (await savings(user, at)).find((r) => r.month === month);

const debit = (date: string, text: string, withdrawal: number): FixtureTxn => ({
  date, text, ref: `D${date.replace(/\//g, "")}${withdrawal}`, withdrawal,
});
const credit = (date: string, text: string, deposit: number): FixtureTxn => ({
  date, text, ref: `C${date.replace(/\//g, "")}${deposit}`, deposit,
});
const SALARY = "NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL";
const SHOP = "UPI-CORNER SHOP-SHOP@EXAMPLE-THINGS";
const FRIEND = "IMPS-1-A FRIEND-BANK-DINNER";
const FUND = "ACH D- EXAMPLE AMC-T0001";
const SELF = "UPI-MY OTHER BANK-SELF@EXAMPLE-MOVE";
const HOLD = "UPI-CARD HOLD-HOLD@EXAMPLE-BLOCK";

const OCTOBER: Period = { from: "01/10/2026", to: "31/10/2026", opening: 124_012.73 };
/** Invented rows whose totals are October's: salary 63,000, credits 7,028, invested 7,700, spent 44,209.15. */
const OCTOBER_ROWS = [
  debit("01/10/26", SHOP, 1_209.15),
  credit("01/10/26", SALARY, 63_000),
  credit("05/10/26", FRIEND, 7_028),
  debit("07/10/26", FUND, 7_700),
  debit("10/10/26", SELF, 98_700),
  debit("12/10/26", HOLD, 500),
  debit("20/10/26", SHOP, 43_000),
  debit("25/10/26", SHOP, 1_000),
];

/** Sets what the owner chose for the batch's rows of these amounts (in rupees). */
const setType = (user: string, batchId: string, rupees: number, type: string, category: string | null = null) =>
  db.exec(
    user,
    `update public.imported_transactions
     set resolution_type = '${type}', resolved_category_name = ${category ? `'${category}'` : "null"}
     where batch_id = '${batchId}' and amount_paise = ${Math.round(rupees * 100)}`,
  );

/** Uploads October and saves every row but the last, which stays waiting. */
async function october(user: string): Promise<string> {
  const { batch_id } = await stage(db, user, OCTOBER_ROWS, OCTOBER);
  await setType(user, batch_id, 7_028, "additional_credit");
  await setType(user, batch_id, 98_700, "own_transfer");
  await setType(user, batch_id, 500, "ignore");
  const ids = await rowIds(db, user, batch_id, "amount_paise <> 100000");
  expect(await save(db, user, batch_id, ids)).toMatchObject({ status: "saved" });
  return batch_id;
}

const OCTOBER_SAVED = {
  month: "2026-10-01",
  money_in_paise: 7_002_800,
  money_out_paise: 5_190_915,
  leftover_paise: 1_811_885,
  savings_start_paise: 12_401_273,
  savings_end_paise: 14_213_158,
  in_progress: false,
  starts_on: "2026-10-01",
  has_statement: true,
  bank_in_paise: 7_002_800,
  bank_out_paise: 15_210_915,
  own_transfers_paise: -9_870_000,
  left_out_paise: -50_000,
  waiting_paise: -100_000,
  manual_paise: 0,
  unaccounted_paise: 0,
};

/** bank in − bank out = (leftover − manual) + own transfers + left out + waiting + unaccounted */
const addsUp = (r: SavingsRow) =>
  r.bank_in_paise - r.bank_out_paise ===
  r.leftover_paise - r.manual_paise + r.own_transfers_paise + r.left_out_paise + r.waiting_paise + r.unaccounted_paise;

describe("savings_by_month", () => {
  it("works out October from its rows, starting from the statement's opening balance", async () => {
    const user = await db.createUser();
    await october(user);
    const rows = await savings(user);
    expect(rows).toEqual([
      OCTOBER_SAVED,
      {
        ...OCTOBER_SAVED,
        month: "2026-11-01",
        money_in_paise: 0, money_out_paise: 0, leftover_paise: 0,
        savings_start_paise: 14_213_158, savings_end_paise: 14_213_158,
        in_progress: true, has_statement: false,
        bank_in_paise: 0, bank_out_paise: 0, own_transfers_paise: 0, left_out_paise: 0, waiting_paise: 0,
      },
    ]);
    expect(rows.every(addsUp)).toBe(true);
  });

  it("works the start out from the first row when the file has no opening balance", async () => {
    const user = await db.createUser();
    const batch = await october(user);
    await db.admin(`update public.import_batches set opening_balance_paise = null where id = '${batch}'`);
    // Two rows on the first day: the start is the balance before the one that came first.
    expect(await monthOf(user, "2026-10-01")).toMatchObject({ savings_start_paise: 12_401_273, starts_on: "2026-10-01" });
  });

  it("counts the month in progress so far, and adds it to savings only once it is over", async () => {
    const user = await db.createUser();
    await october(user);
    // 23:30 in India on 31 October: October is not over.
    expect(await savings(user, "2026-10-31T18:00:00Z")).toEqual([
      { ...OCTOBER_SAVED, in_progress: true, savings_end_paise: 12_401_273 },
    ]);
    // Midnight in India: it is.
    expect((await savings(user, "2026-10-31T18:30:00Z")).map((r) => [r.month, r.in_progress])).toEqual([
      ["2026-10-01", false],
      ["2026-11-01", true],
    ]);
  });

  it("uses savings in a month that spends more than came in, and goes below zero without stopping at it", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [debit("03/09/26", SHOP, 900)], {
      from: "01/09/2026", to: "30/09/2026", opening: 1_000,
    });
    await save(db, user, batch_id);
    const second = await stage(db, user, [debit("04/10/26", SHOP, 300), credit("06/10/26", FRIEND, 50)], {
      from: "01/10/2026", to: "31/10/2026", opening: 100,
    });
    await setType(user, second.batch_id, 50, "additional_credit");
    await save(db, user, second.batch_id);
    expect((await savings(user)).map((r) => [r.month, r.leftover_paise, r.savings_start_paise, r.savings_end_paise])).toEqual([
      ["2026-09-01", -90_000, 100_000, 10_000],
      // Not re-anchored to October's opening balance: savings follow the rows.
      ["2026-10-01", -25_000, 10_000, -15_000],
      ["2026-11-01", 0, -15_000, -15_000],
    ]);
  });

  it("keeps a month with no statement and no rows, adding nothing", async () => {
    const user = await db.createUser();
    await october(user);
    const december = await stage(db, user, [debit("02/12/26", SHOP, 20)], {
      from: "01/12/2026", to: "31/12/2026", opening: 50_000,
    });
    await save(db, user, december.batch_id);
    const rows = await savings(user, "2027-01-10T06:30:00Z");
    expect(rows.map((r) => [r.month, r.leftover_paise, r.savings_end_paise, r.has_statement])).toEqual([
      ["2026-10-01", 1_811_885, 14_213_158, true],
      ["2026-11-01", 0, 14_213_158, false],
      ["2026-12-01", -2_000, 14_211_158, true],
      ["2027-01-01", 0, 14_211_158, false],
    ]);
  });

  it("counts cash typed by hand in a month with no statement", async () => {
    const user = await db.createUser();
    await october(user);
    await db.exec(user, `insert into public.expense_entries (user_id, month, amount_paise) values ('${user}', '2026-11-01', 50000)`);
    const november = await monthOf(user, "2026-11-01", "2026-12-05T06:30:00Z");
    expect(november).toMatchObject({
      leftover_paise: -50_000, manual_paise: -50_000, unaccounted_paise: 0, has_statement: false,
      savings_start_paise: 14_213_158, savings_end_paise: 14_163_158,
    });
    expect(addsUp(november!)).toBe(true);
  });

  it("does not count rows typed by hand before the first statement", async () => {
    const user = await db.createUser();
    await db.exec(user, `insert into public.expense_entries (user_id, month, amount_paise) values ('${user}', '2026-08-01', 70000)`);
    await october(user);
    expect((await savings(user))[0]).toEqual(OCTOBER_SAVED);
  });

  it("shows a salary typed by hand that differs from the statement's as unaccounted", async () => {
    const user = await db.createUser();
    await setSalary(db, user, "2026-10", 60_000);
    const { batch_id } = await stage(db, user, OCTOBER_ROWS, OCTOBER);
    await setType(user, batch_id, 7_028, "additional_credit");
    await setType(user, batch_id, 98_700, "own_transfer");
    await setType(user, batch_id, 500, "ignore");
    const ids = await rowIds(db, user, batch_id, "amount_paise <> 100000");
    const [salaryRow] = await rowIds(db, user, batch_id, "amount_paise = 6300000");
    expect(await save(db, user, batch_id, ids, { [salaryRow!]: "keep" })).toMatchObject({
      status: "saved", salary: [{ month: "2026-10", outcome: "kept" }],
    });
    const october = await monthOf(user, "2026-10-01");
    expect(october).toMatchObject({ leftover_paise: 1_511_885, manual_paise: 0, unaccounted_paise: 300_000 });
    expect(addsUp(october!)).toBe(true);
  });

  it("counts a salary the statement confirms once, with nothing unaccounted", async () => {
    const user = await db.createUser();
    await setSalary(db, user, "2026-10", 63_000);
    await october(user);
    expect(await monthOf(user, "2026-10-01")).toEqual(OCTOBER_SAVED);
  });

  it("moves at once when an upload is undone or a payment corrected", async () => {
    const user = await db.createUser();
    const batch = await october(user);
    const [shopRow] = await rowIds(db, user, batch, "amount_paise = 4300000");
    await db.select(
      user,
      `select public.correct_saved_payments('${shopRow}', '{}', 'ignore', null, null, null, false) as r`,
    );
    expect(await monthOf(user, "2026-10-01")).toMatchObject({
      leftover_paise: 1_811_885 + 4_300_000, left_out_paise: -4_350_000, unaccounted_paise: 0,
    });
    await db.select(user, `select public.undo_statement_import_batch('${batch}') as r`);
    expect(await monthOf(user, "2026-10-01")).toMatchObject({
      leftover_paise: 0, waiting_paise: 7_002_800 - 15_210_915, unaccounted_paise: 0,
      savings_start_paise: 12_401_273, savings_end_paise: 12_401_273,
    });
  });

  it("starts from an earlier statement uploaded later, and from the next one when the first is deleted", async () => {
    const user = await db.createUser();
    await october(user);
    const september = await stage(db, user, [debit("10/09/26", SHOP, 100)], {
      from: "01/09/2026", to: "30/09/2026", opening: 99_000,
    });
    expect((await savings(user))[0]).toMatchObject({ month: "2026-09-01", savings_start_paise: 9_900_000, starts_on: "2026-09-01" });
    await db.select(user, `select public.delete_statement_import_batch('${september.batch_id}') as r`);
    expect((await savings(user))[0]).toEqual(OCTOBER_SAVED);
  });

  it("starts in the month of a statement that begins mid-month, from its opening balance", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [debit("16/10/26", SHOP, 250)], {
      from: "15/10/2026", to: "14/11/2026", opening: 5_000,
    });
    await save(db, user, batch_id);
    expect(await savings(user)).toMatchObject([
      { month: "2026-10-01", starts_on: "2026-10-15", savings_start_paise: 500_000, leftover_paise: -25_000, has_statement: true },
      { month: "2026-11-01", savings_start_paise: 475_000, has_statement: true, in_progress: true },
    ]);
  });

  it("starts at zero from the first month with rows when no balance is known", async () => {
    const user = await db.createUser();
    expect(await savings(user)).toEqual([]);
    await db.exec(user, `insert into public.expense_entries (user_id, month, amount_paise) values ('${user}', '2026-10-01', 1000)`);
    expect(await savings(user)).toMatchObject([
      { month: "2026-10-01", starts_on: null, savings_start_paise: 0, savings_end_paise: -1_000, manual_paise: -1_000 },
      { month: "2026-11-01", starts_on: null, savings_start_paise: -1_000 },
    ]);
  });

  it("shows another user nothing", async () => {
    const [owner, other] = [await db.createUser(), await db.createUser()];
    await october(owner);
    expect(await savings(other)).toEqual([]);
  });
});
