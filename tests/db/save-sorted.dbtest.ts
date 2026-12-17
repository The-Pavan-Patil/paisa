import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { SIP_DATE_CASES } from "@/lib/sorting/sip-date-cases";
import { createTestDb, json, type TestDb } from "./harness";
import { addFund, ledger, rowIds, save, setSalary, stage, type SaveResult } from "./statements";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const EMPTY = { salary: [], credits: [], expenses: [], investments: [] };
const K1 = "ACH EXAMPLE AMC";
const K2 = "ACH EXAMPLE CLEARING";

const shop = (date: string, withdrawal: number): FixtureTxn => ({
  date, text: "UPI-CORNER SHOP-SHOP@EXAMPLE-THINGS", ref: `SHOP${date.replace(/\//g, "")}${withdrawal}`, withdrawal,
});
const sip = (date: string, withdrawal: number): FixtureTxn => ({
  date, text: "ACH D- EXAMPLE AMC-T0001", ref: `ACH${date.replace(/\//g, "")}${withdrawal}`, withdrawal,
});

type Row = {
  resolution_type?: string;
  resolved_category_name?: string | null;
  holding_id?: string | null;
  payee_key?: string | null;
  staging_meta?: object;
};
const sqlValue = (v: Row[keyof Row]) =>
  v === null || v === undefined ? "null" : typeof v === "object" ? json(v) : `'${v}'`;
/** Changes every row of an upload, or the one with this amount, the way the review does before a save. */
const setRows = (user: string, batchId: string, values: Row, rupees?: number) =>
  db.exec(
    user,
    `update public.imported_transactions set ${Object.entries(values).map(([k, v]) => `${k} = ${sqlValue(v)}`).join(", ")}
     where batch_id = '${batchId}' ${rupees === undefined ? "" : `and amount_paise = ${rupees * 100}`}`,
  );

const sipKey = async (user: string, holding: string) =>
  (await db.select<{ k: string | null }>(user, `select sip_payee_key as k from public.holdings where id = '${holding}'`))[0]!.k;
const choices = (user: string) =>
  db.select<Record<string, unknown>>(
    user,
    `select p.direction, p.payee_key, p.label, p.resolution_type as type, c.name as category, p.holding_id
     from public.payee_choices p left join public.categories c on c.id = p.category_id order by p.payee_key, p.direction`,
  );
const names = async (user: string) =>
  (await db.select<{ name: string }>(user, "select name from public.categories order by name")).map((c) => c.name);

describe("an expense", () => {
  it.each([null, "  ", "Other Expense", "Pets"])("is refused with the category %j, and nothing is created", async (category) => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20), shop("03/12/26", 30)]);
    await setRows(user, batch_id, { resolved_category_name: category }, 20);
    const before = await names(user);
    const ids = await rowIds(db, user, batch_id, "amount_paise = 2000");
    expect(await save(db, user, batch_id)).toEqual({ status: "category_needed", ids });
    expect(await ledger(db, user)).toEqual(EMPTY);
    expect(await names(user)).toEqual(before);
  });

  it("is saved under the user's own category, however it is written", async () => {
    const user = await db.createUser();
    await db.exec(user, `insert into public.categories (user_id, name, is_expense) values ('${user}', 'Pets', true)`);
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20), shop("03/12/26", 30)]);
    await setRows(user, batch_id, { resolved_category_name: " pets " }, 20);
    await setRows(user, batch_id, { resolved_category_name: "FOOD" }, 30);
    expect(await save(db, user, batch_id)).toMatchObject({ status: "saved", saved: 2 });
    expect(
      await db.select(user, `select c.name from public.expense_entries e join public.categories c on c.id = e.category_id order by amount_paise`),
    ).toEqual([{ name: "Pets" }, { name: "Food" }]);
  });

  it("does not use another user's category", async () => {
    const [user, other] = [await db.createUser(), await db.createUser()];
    await db.exec(other, `insert into public.categories (user_id, name, is_expense) values ('${other}', 'Pets', true)`);
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20)]);
    await setRows(user, batch_id, { resolved_category_name: "Pets" });
    expect(await save(db, user, batch_id)).toMatchObject({ status: "category_needed" });
  });
});

describe("an investment", () => {
  it("is refused without a holding", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20), sip("05/12/26", 5000)]);
    await setRows(user, batch_id, { holding_id: null });
    const ids = await rowIds(db, user, batch_id, "amount_paise = 500000");
    expect(await save(db, user, batch_id)).toEqual({ status: "holding_needed", ids });
    expect(await ledger(db, user)).toEqual(EMPTY);
  });

  it("is refused with another user's holding", async () => {
    const [user, other] = [await db.createUser(), await db.createUser()];
    const holding = await addFund(db, other);
    const { batch_id } = await stage(db, user, [sip("05/12/26", 5000)]);
    await expect(setRows(user, batch_id, { holding_id: holding })).rejects.toThrow("foreign key");
    // Even a row that got past the foreign key is not saved.
    await db.admin(
      `set session_replication_role = replica;
       update public.imported_transactions set holding_id = '${holding}' where batch_id = '${batch_id}'`,
    );
    expect(await save(db, user, batch_id)).toMatchObject({ status: "holding_needed" });
    expect(await ledger(db, user)).toEqual(EMPTY);
  });

  it("goes to its holding, under that holding's kind", async () => {
    const user = await db.createUser();
    const fund = await addFund(db, user, { name: "Example Flexi Fund", scheme_code: "100001" });
    const other = async (type: string, columns = "", values = "") => {
      const id = randomUUID();
      await db.exec(
        user,
        `insert into public.holdings (id, user_id, type, name${columns}) values ('${id}', '${user}', '${type}', 'Example ${type}'${values})`,
      );
      return id;
    };
    const fd = await other(
      "fd",
      ", principal_paise, rate_bps, start_date, maturity_date",
      ", 5000000, 710, '2026-12-01', '2027-12-01'",
    );
    const held = [fund, fd, await other("gold"), await other("other")];
    const { batch_id } = await stage(db, user, held.map((_, i) => sip("05/12/26", 1000 + i)));
    for (const [i, holding_id] of held.entries()) await setRows(user, batch_id, { holding_id }, 1000 + i);
    expect(await save(db, user, batch_id)).toMatchObject({ status: "saved", saved: 4 });
    expect(
      await db.select(
        user,
        `select kind, account_source as name, scheme_code, holding_id, notes from public.investment_entries order by amount_paise`,
      ),
    ).toEqual([
      { kind: "mutual_fund", name: "Example Flexi Fund", scheme_code: "100001", holding_id: fund, notes: "Imported: Example Flexi Fund" },
      { kind: "fd", name: "Example fd", scheme_code: null, holding_id: fd, notes: "Imported: Example fd" },
      { kind: "gold", name: "Example gold", scheme_code: null, holding_id: held[2], notes: "Imported: Example gold" },
      { kind: "other", name: "Example other", scheme_code: null, holding_id: held[3], notes: "Imported: Example other" },
    ]);
  });
});

describe("refusals", () => {
  it("come in a fixed order, so the owner fixes one thing at a time", async () => {
    const user = await db.createUser();
    await setSalary(db, user, "2026-12", 80_000);
    const { batch_id } = await stage(db, user, [
      shop("02/12/26", 20),
      { date: "04/12/26", text: "NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL", ref: "PAY1", deposit: 85_000 },
      sip("05/12/26", 5000),
    ]);
    const holding = await addFund(db, user, { name: "Late Fund" });
    await setRows(user, batch_id, { resolved_category_name: null, holding_id: null });
    await db.exec(user, `insert into public.month_locks (user_id, month) values ('${user}', '2026-12-01')`);

    const status = async () => (await save(db, user, batch_id)).status;
    expect(await status()).toBe("month_closed");
    await db.exec(user, `delete from public.month_locks where user_id = '${user}'`);
    expect(await status()).toBe("category_needed");
    await setRows(user, batch_id, { resolved_category_name: "Food" }, 20);
    expect(await status()).toBe("holding_needed");
    await setRows(user, batch_id, { holding_id: holding }, 5000);
    expect(await status()).toBe("salary_choice_needed");
  });
});

describe("sip_due", () => {
  it.each(SIP_DATE_CASES)("day $day, debit on $date: $fits", async ({ day, date, fits }) => {
    const user = await db.createUser();
    expect(await db.select(user, `select public.sip_due(${day}, '${date}') is not null as fits`)).toEqual([{ fits }]);
  });
});

describe("the payee of a SIP", () => {
  const SIP = { sip_amount_paise: 500_000, sip_day: 5 };
  /** Saves one debit into a fund with a ₹5,000 SIP on the 5th, and returns the key the fund then has. */
  const keyAfter = async (txn: FixtureTxn, known: string | null, rowKey: string | null) => {
    const user = await db.createUser();
    const holding = await addFund(db, user, { ...SIP, sip_payee_key: known });
    const { batch_id } = await stage(db, user, [txn]);
    await setRows(user, batch_id, { resolution_type: "investment_debit", holding_id: holding, payee_key: rowKey });
    expect(await save(db, user, batch_id)).toMatchObject({ status: "saved", saved: 1 });
    return { key: await sipKey(user, holding), user, holding, batch_id };
  };

  it("is learned from the first debit, and again when the bank names another one", async () => {
    expect((await keyAfter(sip("05/12/26", 5000), null, K1)).key).toBe(K1);
    expect((await keyAfter(sip("07/12/26", 5000), K1, K2)).key).toBe(K2);
  });

  it("stays after a purchase of another amount, on another date, or without a payee", async () => {
    expect((await keyAfter(sip("05/12/26", 6000), K1, K2)).key).toBe(K1);
    expect((await keyAfter(sip("20/12/26", 5000), K1, K2)).key).toBe(K1);
    expect((await keyAfter(sip("05/12/26", 5000), K1, null)).key).toBe(K1);
  });

  describe("with a top-up of the same amount through a broker", () => {
    /** Saves debits of ₹5,000 into the fund, one upload for each list, and returns the key it then has. */
    const keyAfterUploads = async (known: string | null, uploads: { day: string; key: string }[][]) => {
      const user = await db.createUser();
      const holding = await addFund(db, user, { ...SIP, sip_payee_key: known });
      for (const debits of uploads) {
        const { batch_id } = await stage(db, user, debits.map(({ day, key }) => ({ ...sip(`${day}/12/26`, 5000), ref: `${key}${day}` })));
        for (const { day, key } of debits) {
          await db.exec(
            user,
            `update public.imported_transactions set holding_id = '${holding}', payee_key = '${key}'
             where batch_id = '${batch_id}' and txn_date = '2026-12-${day}'`,
          );
        }
        expect(await save(db, user, batch_id)).toMatchObject({ status: "saved", saved: debits.length });
      }
      return sipKey(user, holding);
    };
    const bank = (day: string) => ({ day, key: K1 });
    const broker = (day: string) => ({ day, key: K2 });

    it("is learned from the debit closest to the SIP date", async () => {
      expect(await keyAfterUploads(null, [[bank("05"), broker("08")]])).toBe(K1);
      expect(await keyAfterUploads(null, [[broker("04"), bank("05")]])).toBe(K1);
    });

    it("stays the one already known, whichever debit comes first", async () => {
      expect(await keyAfterUploads(K1, [[broker("05"), bank("07")]])).toBe(K1);
      expect(await keyAfterUploads(K1, [[bank("07"), broker("08")]])).toBe(K1);
    });

    it("stays when the top-up comes in a later upload", async () => {
      expect(await keyAfterUploads(null, [[bank("05")], [broker("08")]])).toBe(K1);
    });
  });

  it("stays after an undo, and the row keeps its holding", async () => {
    const { user, holding, batch_id } = await keyAfter(sip("05/12/26", 5000), null, K1);
    await db.exec(user, `select public.undo_statement_import_batch('${batch_id}')`);
    expect(await ledger(db, user)).toEqual(EMPTY);
    expect(await sipKey(user, holding)).toBe(K1);
    expect(
      await db.select(user, "select review_status, holding_id, payee_key from public.imported_transactions"),
    ).toEqual([{ review_status: "pending", holding_id: holding, payee_key: K1 }]);
    expect(await save(db, user, batch_id)).toMatchObject({ status: "saved", saved: 1 });
  });
});

describe("remembered payees", () => {
  const REMEMBER = { own_account: false, chosen: true, remember: true };
  const KEY = "SHOP@EXAMPLE";
  const food = { resolution_type: "expense", resolved_category_name: "Food", payee_key: KEY, staging_meta: REMEMBER };
  const saved = (user: string, batchId: string): Promise<SaveResult> => save(db, user, batchId);

  it("keep the type and the category, once", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20), shop("03/12/26", 30)]);
    await setRows(user, batch_id, food);
    const ids = await rowIds(db, user, batch_id);
    expect(await save(db, user, batch_id, ids)).toMatchObject({ status: "saved", saved: 2 });
    expect(await save(db, user, batch_id, ids)).toMatchObject({ status: "saved", saved: 0 });
    expect(await choices(user)).toEqual([
      { direction: "debit", payee_key: KEY, label: "UPI from Corner Shop", type: "expense", category: "Food", holding_id: null },
    ]);
  });

  it("take the latest choice", async () => {
    const user = await db.createUser();
    const first = await stage(db, user, [shop("02/12/26", 20)]);
    await setRows(user, first.batch_id, food);
    await saved(user, first.batch_id);
    const second = await stage(db, user, [shop("09/12/26", 40)]);
    await setRows(user, second.batch_id, { ...food, resolved_category_name: "Travel" });
    await saved(user, second.batch_id);
    expect(await choices(user)).toMatchObject([{ type: "expense", category: "Travel" }]);

    const third = await stage(db, user, [shop("10/12/26", 50)]);
    await setRows(user, third.batch_id, { ...food, resolution_type: "ignore" });
    expect(await saved(user, third.batch_id)).toMatchObject({ saved: 0, left_out: 1 });
    expect(await choices(user)).toMatchObject([{ type: "ignore", category: null, holding_id: null }]);
  });

  it("keep the holding of an investment, and a credit apart from a debit", async () => {
    const user = await db.createUser();
    const holding = await addFund(db, user);
    const { batch_id } = await stage(db, user, [
      shop("05/12/26", 5000),
      { date: "06/12/26", text: "IMPS-1-A FRIEND-BANK-DINNER", ref: "900002", deposit: 1500 },
    ]);
    const common = { payee_key: KEY, staging_meta: REMEMBER };
    await setRows(user, batch_id, { ...common, resolution_type: "investment", holding_id: holding }, 5000);
    await setRows(user, batch_id, { ...common, resolution_type: "credit" }, 1500);
    expect(await saved(user, batch_id)).toMatchObject({ saved: 2 });
    expect(await choices(user)).toMatchObject([
      { direction: "credit", type: "additional_credit", category: null, holding_id: null },
      { direction: "debit", type: "investment_debit", category: null, holding_id: holding },
    ]);
  });

  it("are written only for a row marked so, with a payee, that is not the salary", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [
      shop("02/12/26", 20),
      shop("03/12/26", 30),
      { date: "04/12/26", text: "NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL", ref: "PAY1", deposit: 85_000 },
    ]);
    await setRows(user, batch_id, { ...food, staging_meta: { own_account: false, chosen: true, remember: false } }, 20);
    await setRows(user, batch_id, { ...food, payee_key: null }, 30);
    await setRows(user, batch_id, { payee_key: "EXAMPLE EMPLOYER", staging_meta: REMEMBER }, 85_000);
    expect(await saved(user, batch_id)).toMatchObject({ status: "saved", saved: 3 });
    expect(await choices(user)).toEqual([]);
  });

  it("are not written by a refused save", async () => {
    const user = await db.createUser();
    const holding = await addFund(db, user, { sip_amount_paise: 500_000, sip_day: 5, sip_payee_key: K1 });
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20), sip("05/12/26", 5000), sip("06/12/26", 900)]);
    await setRows(user, batch_id, food, 20);
    await setRows(user, batch_id, { holding_id: holding, payee_key: K2, staging_meta: REMEMBER }, 5000);
    await setRows(user, batch_id, { holding_id: null }, 900);
    expect(await saved(user, batch_id)).toMatchObject({ status: "holding_needed" });
    expect(await choices(user)).toEqual([]);
    expect(await sipKey(user, holding)).toBe(K1);
  });

  it("stay after an undo, and the row keeps its choice", async () => {
    const user = await db.createUser();
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20)]);
    await setRows(user, batch_id, food);
    await saved(user, batch_id);
    await db.exec(user, `select public.undo_statement_import_batch('${batch_id}')`);
    expect(await choices(user)).toHaveLength(1);
    expect(
      await db.select(user, "select resolution_type, resolved_category_name, staging_meta from public.imported_transactions"),
    ).toEqual([{ resolution_type: "expense", resolved_category_name: "Food", staging_meta: { ...REMEMBER, remembered: true } }]);
  });
});
