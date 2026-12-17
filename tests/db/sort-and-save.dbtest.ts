import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { loadSortContext } from "@/lib/queries/sortContext";
import { readPayee } from "@/lib/sorting/payee";
import { sortRows, type SortableRow, type Sorted } from "@/lib/sorting/sortRows";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import type { DbClient } from "@/types/supabase";
import { createTestDb, json, type TestDb } from "./harness";
import { addFund, ledger, save, setSalary, stageSql, type StageResult } from "./statements";

/** Sorting reads what an earlier save wrote. These tests run both on the same database, upload after upload. */
let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const TABLES = ["profiles", "monthly_salary", "holdings", "payee_choices", "payee_answers", "categories", "imported_transactions"];

/** Uploads a statement and sorts it as the review does, with what the database holds now. Rows by bank text. */
async function upload(user: string, txns: FixtureTxn[]) {
  const [staged] = await db.select<{ r: StageResult }>(user, stageSql(txns));
  const batch = staged!.r.batch_id;
  const rows = await db.select<Omit<SortableRow, "ownAccount">>(
    user,
    `select id, txn_date as date, direction, amount_paise as "amountPaise", narration_raw as narration, bank_ref as "bankRef"
     from public.imported_transactions where batch_id = '${batch}' order by txn_date`,
  );
  const fake = createFakePostgrest(user);
  for (const table of TABLES) fake.tables[table] = await db.select(user, `select * from public.${table}`);
  const months = [...new Set(rows.map((r) => r.date.slice(0, 7)))];
  const context = await loadSortContext(fake.client as unknown as DbClient, user, months);
  const sorted = sortRows(rows.map((r) => ({ ...r, ownAccount: false })), context);

  const of = (text: string): Sorted => sorted.get(rows.find((r) => r.narration === text)!.id)!;
  /** Saves every row as it was sorted, or into this holding when the owner chose one. */
  const saveAll = async (holding?: string) => {
    const answers = rows.map((r) => {
      const s = sorted.get(r.id)!;
      const payee = readPayee(r.narration).key;
      return holding
        ? { id: r.id, payee, type: "investment_debit", holding }
        : { id: r.id, payee, type: s.type, category: s.category, holding: s.holdingId };
    });
    await db.exec(
      user,
      `update public.imported_transactions t
       set resolution_type = a.type::public.import_resolution_type, resolved_category_name = a.category,
           holding_id = a.holding, payee_key = a.payee
       from jsonb_to_recordset(${json(answers)}) as a (id uuid, type text, category text, holding uuid, payee text)
       where t.id = a.id`,
    );
    return save(db, user, batch);
  };
  return { of, saveAll };
}

const MANDATE = "ACH D- EXAMPLE AMC-T0001";
const BROKER = "UPI-EXAMPLE BROKER-B@EXAMPLE-EXMP0000001-1-BUY";
const PAYROLL = "NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL-N1";
const EXPENSES = "NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-TRAVEL CLAIM-N2";

describe("a SIP", () => {
  it("is still recognised the month after a top-up of the same amount through a broker", async () => {
    const user = await db.createUser();
    const holding = await addFund(db, user, { name: "Example Flexi", sip_amount_paise: 500_000, sip_day: 5 });
    const november = await upload(user, [
      { date: "05/11/26", text: MANDATE, ref: "1", withdrawal: 5000 },
      { date: "08/11/26", text: BROKER, ref: "2", withdrawal: 5000 },
    ]);
    expect(await november.saveAll(holding)).toMatchObject({ status: "saved", saved: 2 });

    const december = await upload(user, [
      { date: "05/12/26", text: MANDATE, ref: "3", withdrawal: 5000 },
      { date: "06/12/26", text: BROKER, ref: "4", withdrawal: 5000 },
    ]);
    expect(december.of(MANDATE)).toMatchObject({ holdingId: holding, sure: true, reason: "Matches your Example Flexi SIP" });
    expect(december.of(BROKER)).toMatchObject({ holdingId: null, sure: false });
  });
});

describe("a second credit that looks like the salary, in a later upload", () => {
  const EXTRA = { type: "salary_credit", sure: true, reason: "Extra credit. Another payment is your December 2026 salary." };

  it.each<[string, number, boolean]>([
    ["the same amount, with the salary set by the statement", 82000, false],
    ["the same amount, with the salary typed by hand", 82000, true],
    ["a small one", 3000, false],
  ])("is shown as what the save makes of it: %s", async (_name, rupees, typed) => {
    const user = await db.createUser();
    await db.exec(user, `update public.profiles set employer_name = 'EXAMPLE EMPLOYER' where id = '${user}'`);
    if (typed) await setSalary(db, user, "2026-12", 82000);
    const first = await upload(user, [{ date: "01/12/26", text: PAYROLL, ref: "1", deposit: 82000 }]);
    expect(await first.saveAll()).toMatchObject({ status: "saved" });

    const second = await upload(user, [{ date: "10/12/26", text: EXPENSES, ref: "2", deposit: rupees }]);
    expect(second.of(EXPENSES)).toMatchObject(EXTRA);
    expect(await second.saveAll()).toMatchObject({ status: "saved", salary: [{ month: "2026-12", outcome: "extra_credit" }] });
    expect(await ledger(db, user)).toMatchObject({ salary: [{ rupees: 82000 }], credits: [{ rupees }] });
  });
});
