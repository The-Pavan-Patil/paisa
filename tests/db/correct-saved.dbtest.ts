import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { createTestDb, json, type TestDb } from "./harness";
import { addFund, ledger, rowIds, save, stage, type SaveResult } from "./statements";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const EMPTY = { salary: [], credits: [], expenses: [], investments: [] };
const KEY = "CORNER SHOP";
const KINDS = ["expense", "investment_debit", "own_transfer", "ignore"] as const;
type Kind = (typeof KINDS)[number];

const shop = (date: string, withdrawal: number): FixtureTxn => ({
  date, text: "UPI-CORNER SHOP-SHOP@EXAMPLE-THINGS", ref: `SHOP${date.replace(/\//g, "")}${withdrawal}`, withdrawal,
});

type Correction = {
  type: string; category?: string | null; holding?: string | null; others?: string[]; key?: string | null; remember?: boolean;
};
const correct = async (user: string, id: string, c: Correction): Promise<SaveResult> => {
  const value = (v: string | null | undefined) => (v === null || v === undefined ? "null" : `'${v}'`);
  const others = `array[${(c.others ?? []).map((o) => `'${o}'`).join(",")}]::uuid[]`;
  const [row] = await db.select<{ r: SaveResult }>(
    user,
    `select public.correct_saved_payments('${id}', ${others}, '${c.type}', ${value(c.category)}, ${value(c.holding)},
       ${value(c.key === undefined ? KEY : c.key)}, ${c.remember ?? false}) as r`,
  );
  return row!.r;
};

const categoryId = async (user: string, name: string) =>
  (await db.select<{ id: string }>(user, `select id from public.categories where name = '${name}'`))[0]!.id;
const close = (user: string, month: string) =>
  db.exec(user, `insert into public.month_locks (user_id, month) values ('${user}', '${month}-01')`);
const undo = async (user: string, batch: string) =>
  db.select(user, `select public.undo_statement_import_batch('${batch}') as r`);
const entries = (user: string) =>
  db.select<Record<string, unknown>>(
    user,
    `select e.id, e.month, e.amount_paise, e.merchant_name, e.source, e.imported_transaction_id, c.name as category
     from public.expense_entries e left join public.categories c on c.id = e.category_id order by e.amount_paise`,
  );
const rowOf = async (user: string, id: string) =>
  (await db.select<Record<string, unknown>>(user, `select * from public.imported_transactions where id = '${id}'`))[0]!;
const audits = (user: string) =>
  db.select<{ entity_type: string; entity_id: string; old: object[]; new: object[] }>(
    user,
    `select entity_type, entity_id, old_value_json as old, new_value_json as new
     from public.audit_events where action = 'saved_payment_corrected' order by created_at`,
  );
const choices = (user: string) =>
  db.select(
    user,
    `select p.direction, p.payee_key, p.label, p.resolution_type as type, c.name as category, p.holding_id
     from public.payee_choices p left join public.categories c on c.id = p.category_id`,
  );
const counts = async (user: string) =>
  (await db.select(user, "select imported_count, skipped_count, committed_at from public.import_batches order by created_at"))[0]!;

/** A user with one ₹20 payment to the shop on 2 Dec, saved as "Other". */
let user: string;
let batch: string;
let id: string;
let travel: string;
let fund: string;
const needs = (type: Kind) =>
  type === "expense" ? { category: travel } : type === "investment_debit" ? { holding: fund } : {};

beforeEach(async () => {
  user = await db.createUser();
  travel = await categoryId(user, "Travel");
  fund = await addFund(db, user, { name: "Example Flexi" });
  batch = (await stage(db, user, [shop("02/12/26", 20)])).batch_id;
  await save(db, user, batch);
  id = (await rowIds(db, user, batch))[0]!;
});

const ok = (changed: number, over: object = {}) =>
  ({ status: "corrected", changed, closed_others: 0, remembered: false, ...over });

describe("correct_saved_payments", () => {
  it("moves an expense to another category and keeps the entry", async () => {
    const before = await entries(user);
    expect(before).toMatchObject([{ category: "Other", month: "2026-12-01" }]);
    expect(await correct(user, id, { type: "expense", category: travel })).toEqual(ok(1));
    expect(await entries(user)).toEqual([{ ...before[0], category: "Travel" }]);
    expect(await rowOf(user, id)).toMatchObject({
      review_status: "imported", resolution_type: "expense", resolved_category_name: "Travel", payee_key: KEY,
      staging_meta: { own_account: false, chosen: true, remember: false },
    });
  });

  it("changes nothing the second time", async () => {
    const to = { type: "expense", category: travel };
    await correct(user, id, to);
    const [ledgerBefore, rowBefore] = [await ledger(db, user), await rowOf(user, id)];
    expect(await correct(user, id, to)).toEqual(ok(0));
    expect(await ledger(db, user)).toEqual(ledgerBefore);
    expect(await rowOf(user, id)).toEqual(rowBefore);
    expect(await audits(user)).toHaveLength(1);
  });

  it.each(KINDS.flatMap((from) => KINDS.filter((to) => to !== from).map((to): [Kind, Kind] => [from, to])))(
    "turns %s into %s, with the entry and the links that belong to it",
    async (from, to) => {
      await correct(user, id, { type: from, ...needs(from) });
      expect(await correct(user, id, { type: to, ...needs(to) })).toEqual(ok(1));

      const expense = { month: "2026-12", rupees: 20, merchant_name: "UPI from Corner Shop" };
      const investment = {
        month: "2026-12", rupees: 20, kind: "mutual_fund", account_source: "Example Flexi", notes: "Imported: Example Flexi",
      };
      expect(await ledger(db, user)).toEqual({
        ...EMPTY,
        expenses: to === "expense" ? [expense] : [],
        investments: to === "investment_debit" ? [investment] : [],
      });

      const table = { expense: "expense_entries", investment_debit: "investment_entries", own_transfer: null, ignore: null }[to];
      const entry = table
        ? (await db.select<{ id: string; imported_transaction_id: string }>(user, `select id, imported_transaction_id from public.${table}`))[0]!
        : null;
      if (entry) expect(entry.imported_transaction_id).toBe(id);
      expect(await rowOf(user, id)).toMatchObject({
        resolution_type: to,
        review_status: table ? "imported" : "skipped",
        resolved_category_name: to === "expense" ? "Travel" : null,
        holding_id: to === "investment_debit" ? fund : null,
        linked_table: table,
        linked_row_id: entry?.id ?? null,
        linked_expense_id: to === "expense" ? entry!.id : null,
        linked_investment_id: to === "investment_debit" ? entry!.id : null,
        linked_credit_id: null,
      });
    },
  );

  it("moves an investment to another holding, and forgets the value worked out for the old one", async () => {
    const other = await addFund(db, user, { name: "Example Index", scheme_code: "100002" });
    await correct(user, id, { type: "investment_debit", holding: fund });
    await db.exec(user, "update public.investment_entries set current_value_paise = 999");
    expect(await correct(user, id, { type: "investment_debit", holding: other })).toEqual(ok(1));
    expect(
      await db.select(user, "select holding_id, scheme_code, account_source, current_value_paise from public.investment_entries"),
    ).toEqual([{ holding_id: other, scheme_code: "100002", account_source: "Example Index", current_value_paise: null }]);
  });

  it.each(KINDS)("survives an undo as %s", async (type) => {
    await correct(user, id, { type, ...needs(type) });
    const corrected = await ledger(db, user);
    await undo(user, batch);
    expect(await ledger(db, user)).toEqual(EMPTY);
    expect(await rowOf(user, id)).toMatchObject({
      review_status: "pending", resolution_type: type, staging_meta: { chosen: true },
    });
    expect(await save(db, user, batch)).toMatchObject({ status: "saved" });
    expect(await ledger(db, user)).toEqual(corrected);
  });

  it("keeps the month an old entry counts in, also when that month is closed", async () => {
    await db.admin(`update public.expense_entries set month = '2026-11-01' where user_id = '${user}'`);
    await correct(user, id, { type: "investment_debit", holding: fund });
    expect((await ledger(db, user)).investments).toMatchObject([{ month: "2026-11" }]);
    await close(user, "2026-11");
    expect(await correct(user, id, { type: "ignore" })).toEqual({ status: "month_closed", months: ["2026-11"] });
  });

  it("keeps that month for a payment that is left out and put back", async () => {
    await db.admin(`update public.expense_entries set month = '2026-10-01' where user_id = '${user}'`);
    await correct(user, id, { type: "ignore" });
    await correct(user, id, { type: "own_transfer" });
    expect(await rowOf(user, id)).toMatchObject({ staging_meta: { month: "2026-10" } });
    await close(user, "2026-10");
    expect(await correct(user, id, { type: "expense", category: travel })).toEqual({ status: "month_closed", months: ["2026-10"] });
    await db.exec(user, "delete from public.month_locks");
    await close(user, "2026-12"); // the month of its date
    expect(await correct(user, id, { type: "expense", category: travel })).toEqual(ok(1));
    expect((await ledger(db, user)).expenses).toMatchObject([{ month: "2026-10" }]);
    expect((await rowOf(user, id)).staging_meta).not.toHaveProperty("month");
  });

  it("refuses a payment in a closed month, and changes nothing", async () => {
    await close(user, "2026-12");
    const before = [await ledger(db, user), await rowOf(user, id)];
    expect(await correct(user, id, { type: "expense", category: travel, remember: true })).toEqual({
      status: "month_closed", months: ["2026-12"],
    });
    expect([await ledger(db, user), await rowOf(user, id)]).toEqual(before);
    expect([await choices(user), await audits(user)]).toEqual([[], []]);
  });

  it("changes the others with it, except in closed months", async () => {
    const next = await stage(db, user, [shop("03/12/26", 30), shop("04/12/26", 40)]);
    await save(db, user, next.batch_id);
    const others = await rowIds(db, user, next.batch_id);
    await db.admin(`update public.expense_entries set month = '2026-11-01' where user_id = '${user}' and amount_paise = 4000`);
    await close(user, "2026-11");
    expect(await correct(user, id, { type: "expense", category: travel, others })).toEqual(ok(2, { closed_others: 1 }));
    expect((await entries(user)).map((e) => e.category)).toEqual(["Travel", "Travel", "Other"]);
    expect(await audits(user)).toHaveLength(1);
  });

  it("writes the old and the new values in one audit event", async () => {
    const [before] = await entries(user);
    await correct(user, id, { type: "ignore" });
    const base = { id, month: "2026-12", amount_paise: 2000, holding_id: null };
    expect(await audits(user)).toEqual([
      {
        entity_type: "imported_transactions",
        entity_id: id,
        old: [{
          ...base, type: "expense", category_id: await categoryId(user, "Other"),
          entry_table: "expense_entries", entry_id: before!.id,
        }],
        new: [{ ...base, type: "ignore", category_id: null, entry_table: null, entry_id: null }],
      },
    ]);
  });

  describe("another user's data", () => {
    it("is out of reach, as the payment, as one of the others, and as a category or a holding", async () => {
      const them = await db.createUser();
      const theirs = { category: await categoryId(them, "Travel"), holding: await addFund(db, them) };
      const their = await stage(db, them, [shop("02/12/26", 20)]);
      await save(db, them, their.batch_id);
      const [theirRow] = await rowIds(db, them, their.batch_id);
      const before = await ledger(db, them);

      expect(await correct(user, theirRow!, { type: "ignore" })).toEqual({ status: "not_found" });
      expect(await correct(user, id, { type: "expense", category: travel, others: [theirRow!] })).toEqual(ok(1));
      expect(await correct(user, id, { type: "expense", category: theirs.category })).toEqual({ status: "category_needed" });
      expect(await correct(user, id, { type: "investment_debit", holding: theirs.holding })).toEqual({ status: "holding_needed" });
      expect(await ledger(db, them)).toEqual(before);
    });
  });

  it("needs a category for an expense, and a holding for an investment", async () => {
    await db.exec(user, `insert into public.categories (user_id, name, is_expense) values ('${user}', 'Income', false)`);
    expect(await correct(user, id, { type: "expense" })).toEqual({ status: "category_needed" });
    expect(await correct(user, id, { type: "expense", category: await categoryId(user, "Income") })).toEqual({ status: "category_needed" });
    expect(await correct(user, id, { type: "investment_debit" })).toEqual({ status: "holding_needed" });
  });

  it("does not know a type that money out cannot be", async () => {
    await expect(correct(user, id, { type: "salary_credit" })).rejects.toThrow("unsupported_type");
  });

  it("does not touch a row that is still waiting, or money in", async () => {
    const next = await stage(db, user, [
      shop("03/12/26", 30),
      { date: "04/12/26", text: "UPI-A FRIEND-F@EXAMPLE-X", ref: "IN1", deposit: 50 },
    ]);
    const [waiting, moneyIn] = await rowIds(db, user, next.batch_id);
    expect(await correct(user, waiting!, { type: "ignore" })).toEqual({ status: "not_found" });
    await save(db, user, next.batch_id, [moneyIn!]);
    expect(await correct(user, moneyIn!, { type: "ignore" })).toEqual({ status: "not_found" });
    expect(await correct(user, randomUUID(), { type: "ignore" })).toEqual({ status: "not_found" });
  });

  describe("remembering the payee", () => {
    const saved = { direction: "debit", payee_key: KEY, label: "UPI from Corner Shop", holding_id: null };

    it("happens only when asked, and replaces what was remembered", async () => {
      await correct(user, id, { type: "ignore" });
      expect(await choices(user)).toEqual([]);
      expect(await correct(user, id, { type: "expense", category: travel, remember: true })).toEqual(ok(1, { remembered: true }));
      expect(await choices(user)).toEqual([{ ...saved, type: "expense", category: "Travel" }]);
      await correct(user, id, { type: "own_transfer" });
      expect(await choices(user)).toEqual([{ ...saved, type: "expense", category: "Travel" }]);
      await correct(user, id, { type: "own_transfer", remember: true });
      expect(await choices(user)).toEqual([{ ...saved, type: "own_transfer", category: null }]);
    });

    it("is also possible without changing the payment", async () => {
      await correct(user, id, { type: "expense", category: travel });
      expect(await correct(user, id, { type: "expense", category: travel, remember: true })).toEqual(ok(0, { remembered: true }));
      expect(await correct(user, id, { type: "expense", category: travel, remember: true })).toEqual(ok(0));
    });

    it("needs a payee", async () => {
      expect(await correct(user, id, { type: "expense", category: travel, remember: true, key: null })).toEqual(ok(1));
      expect(await choices(user)).toEqual([]);
    });

    it("is not repeated when the upload is undone and saved again after the owner removed the payee", async () => {
      await correct(user, id, { type: "expense", category: travel, remember: true });
      await undo(user, batch);
      await db.select(user, `select public.forget_payee('debit', '${KEY}') as r`);
      await save(db, user, batch);
      expect(await entries(user)).toMatchObject([{ category: "Travel" }]);
      expect(await choices(user)).toEqual([]);
    });
  });

  it("does not teach a SIP its payee", async () => {
    const sip = await addFund(db, user, { name: "Example SIP", sip_amount_paise: 2000, sip_day: 2 });
    await correct(user, id, { type: "investment_debit", holding: sip, remember: true });
    expect(await db.select(user, `select sip_payee_key from public.holdings where id = '${sip}'`)).toEqual([{ sip_payee_key: null }]);
  });

  it("keeps the upload's counts right, and does not restart the 7 days for undo", async () => {
    await db.exec(user, "update public.import_batches set committed_at = now() - interval '8 days'");
    const before = await counts(user);
    expect(before).toMatchObject({ imported_count: 1, skipped_count: 0 });
    expect(await correct(user, id, { type: "ignore" })).toEqual(ok(1));
    expect(await counts(user)).toEqual({ ...before, imported_count: 0, skipped_count: 1 });
    await correct(user, id, { type: "expense", category: travel });
    expect(await counts(user)).toEqual(before);
    expect(await undo(user, batch)).toEqual([{ r: { status: "too_late" } }]);
  });

  it("keeps what else was stored about the row", async () => {
    await db.exec(user, `update public.imported_transactions set staging_meta = ${json({ own_account: false, sorted_by: "reversal" })}`);
    await correct(user, id, { type: "expense", category: travel });
    expect(await rowOf(user, id)).toMatchObject({ staging_meta: { own_account: false, sorted_by: "reversal", chosen: true } });
  });
});
