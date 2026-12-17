import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { payeesToAsk } from "@/lib/ai/payeesToAsk";
import type { ModeChoice } from "@/lib/domain/importMessages";
import { reviewGroup } from "@/lib/domain/importReview";
import { isSortedByAi, mergeChoice, stagingChoice } from "@/lib/domain/stagingMeta";
import type { FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { loadSortContext } from "@/lib/queries/sortContext";
import { readPayee } from "@/lib/sorting/payee";
import type { AnswerKind, PayeeMode } from "@/lib/sorting/payeeMode";
import { sortRows, type SortableRow, type Sorted } from "@/lib/sorting/sortRows";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import type { ImportResolutionType, Json } from "@/types/database";
import type { DbClient } from "@/types/supabase";
import { createTestDb, json, type TestDb } from "./harness";
import { addFund, ledger, rowIds, save, setSalary, stageSql, type StageResult } from "./statements";

/** Sorting reads what an earlier save wrote. These tests run both on the same database, upload after upload. */
let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const TABLES = ["profiles", "monthly_salary", "holdings", "payee_choices", "payee_answers", "categories", "imported_transactions"];

/** What the owner picks for a row: a category, or a holding. Remembered unless `remember` is false. */
type Choice = { category?: string; holding?: string; remember?: boolean; mode?: PayeeMode };

type WaitingRow = Omit<SortableRow, "ownAccount" | "chosen"> & {
  type: ImportResolutionType;
  category: string | null;
  holdingId: string | null;
  meta: Json;
};

/** Uploads a statement and opens it. */
async function upload(user: string, txns: FixtureTxn[]) {
  const [staged] = await db.select<{ r: StageResult }>(user, stageSql(txns));
  return open(user, staged!.r.batch_id);
}

/** Sorts an upload's waiting rows as the review does, with what the database holds now. Rows by bank text. */
async function open(user: string, batch: string) {
  const waiting = await db.select<WaitingRow>(
    user,
    `select id, txn_date as date, direction, amount_paise as "amountPaise", narration_raw as narration, bank_ref as "bankRef",
       resolution_type as type, resolved_category_name as category, holding_id as "holdingId", staging_meta as meta
     from public.imported_transactions where batch_id = '${batch}' and review_status = 'pending' order by txn_date`,
  );
  const rows = waiting.map(({ type, category, holdingId, meta, ...row }) => ({
    ...row,
    meta,
    ownAccount: false,
    chosen: stagingChoice(meta).chosen ? { type, category, holdingId } : undefined,
  }));
  const fake = createFakePostgrest(user);
  for (const table of TABLES) fake.tables[table] = await db.select(user, `select * from public.${table}`);
  const months = [...new Set(rows.map((r) => r.date.slice(0, 7)))];
  const context = await loadSortContext(fake.client as unknown as DbClient, user, months);
  const sorted = sortRows(rows, context);

  const of = (text: string): Sorted => sorted.get(rows.find((r) => r.narration === text)!.id)!;
  /** Saves the rows the owner chose, by bank text, and those that need nobody. The rest stays waiting. */
  const saveAll = async (choices: Record<string, Choice> = {}) => {
    const answers = rows.flatMap((r) => {
      const s = sorted.get(r.id)!;
      const choice = choices[r.narration];
      if (!choice && reviewGroup({ review_status: "pending", sorted: s }) === "needs_you") return [];
      const answer = choice
        ? {
            type: choice.holding ? "investment_debit" : "expense",
            category: choice.category ?? null,
            holding: choice.holding ?? null,
          }
        : { type: s.type, category: s.category, holding: s.holdingId };
      // Without a new choice, what an earlier save stored stays.
      const stored = stagingChoice(r.meta).mode;
      const mode: ModeChoice | null = !choice ? stored : choice.remember === false ? "once" : (choice.mode ?? null);
      const meta = mergeChoice(r.meta, {
        chosen: choice !== undefined || r.chosen !== undefined,
        remember: mode !== "once",
        mode: mode === "once" ? null : mode,
        sortedBy: s.by,
        sameAnswer: choice === undefined,
      });
      return [{ id: r.id, payee: readPayee(r.narration).key, meta, ...answer }];
    });
    await db.exec(
      user,
      `update public.imported_transactions t
       set resolution_type = a.type::public.import_resolution_type, resolved_category_name = a.category,
           holding_id = a.holding, payee_key = a.payee, staging_meta = a.meta
       from jsonb_to_recordset(${json(answers)}) as a (id uuid, type text, category text, holding uuid, payee text, meta jsonb)
       where t.id = a.id`,
    );
    return save(db, user, batch, answers.map((a) => a.id));
  };
  /** Payees the model would be asked about now. */
  const toAsk = payeesToAsk(rows, sorted, context, ["TEST USER"]).map((p) => p.payeeKey);
  return { batch, of, saveAll, toAsk };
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
    const once = { holding, remember: false };
    expect(await november.saveAll({ [MANDATE]: once, [BROKER]: once })).toMatchObject({ status: "saved", saved: 2 });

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

const FRIEND = "UPI-A FRIEND-FRIEND@EXAMPLE-EXMP0000001-1-X";
const SHOP = "UPI-CORNER SHOP-SHOP@EXAMPLE-EXMP0000001-1-X";
const SWIGGY = "UPI-SWIGGY LIMITED-S@EXAMPLE-EXMP0000001-1-X";
const keyOf = (text: string) => readPayee(text).key!;

const pay = (text: string, date: string, withdrawal = 300): FixtureTxn => ({
  date, text, ref: `${keyOf(text)}${date}`.replace(/\W/g, ""), withdrawal,
});

describe("payees the model was asked about", () => {
  let user: string;
  beforeEach(async () => {
    user = await db.createUser();
    await switchAi(true);
  });

  const switchAi = (on: boolean) => db.exec(user, `update public.profiles set ai_sorting = ${on} where id = '${user}'`);
  /** Stores what the model answered, as if it had been asked. */
  const answer = (text: string, kind: AnswerKind, category: string | null = null) =>
    db.exec(
      user,
      `insert into public.payee_answers (user_id, payee_key, label, kind, category_id, confidence, model)
       values ('${user}', '${keyOf(text)}', 'Payee', '${kind}',
         (select id from public.categories where name = '${category}'), 0.9, 'example/model')`,
    );
  const spent = () =>
    db.select<{ month: string; category: string }>(
      user,
      `select to_char(e.month, 'YYYY-MM') as month, c.name as category
       from public.expense_entries e left join public.categories c on c.id = e.category_id order by e.month, c.name`,
    );
  /** Corrects the only payment of a saved upload, as Monthly Entry does. */
  const correct = async (batch: string, text: string, category: string, remember: boolean, mode: PayeeMode | null = null) => {
    const [id] = await rowIds(db, user, batch);
    const [row] = await db.select<{ r: unknown }>(
      user,
      `select public.correct_saved_payments('${id}', '{}', 'expense',
         (select id from public.categories where name = '${category}'), null, '${keyOf(text)}', ${remember},
         ${mode === null ? "null" : `'${mode}'`}) as r`,
    );
    expect(row!.r).toMatchObject({ status: "corrected", changed: 1, remembered: remember });
  };

  /** Whether the only payment of an upload carries the AI mark. */
  const marked = async (batch: string) => {
    const [row] = await db.select<{ meta: Json }>(
      user,
      `select staging_meta as meta from public.imported_transactions where batch_id = '${batch}'`,
    );
    return isSortedByAi(row!.meta);
  };

  const byAi = (category: string) => ({ type: "expense", category, sure: true, reason: "Sorted by AI", by: "ai" });
  const remembered = (category: string) => ({ category, sure: true, reason: "You chose this before", by: "payee" });
  const lastTime = (category: string) => ({ category, sure: false, reason: `Last time: ${category}`, by: "payee" });
  const noGuess = { type: "pending", category: null, sure: false, by: null };

  it("asks about a friend each time, and leaves last month alone", async () => {
    await answer(FRIEND, "cannot_tell");
    const october = await upload(user, [pay(FRIEND, "07/10/26")]);
    expect(october.of(FRIEND)).toMatchObject(noGuess);
    await october.saveAll({ [FRIEND]: { category: "Travel" } });

    const november = await upload(user, [pay(FRIEND, "09/11/26", 500)]);
    expect(november.of(FRIEND)).toMatchObject(lastTime("Travel"));
    expect(await november.saveAll()).toMatchObject({ saved: 0, waiting: 1 });
    expect(await november.saveAll({ [FRIEND]: { category: "Food" } })).toMatchObject({ saved: 1, waiting: 0 });
    expect(await spent()).toEqual([{ month: "2026-10", category: "Travel" }, { month: "2026-11", category: "Food" }]);

    const december = await upload(user, [pay(FRIEND, "09/12/26")]);
    expect(december.of(FRIEND)).toMatchObject(lastTime("Food"));
  });

  it("does not bring a corrected AI answer back", async () => {
    await answer(SHOP, "category", "Food");
    const october = await upload(user, [pay(SHOP, "07/10/26")]);
    expect(october.of(SHOP)).toMatchObject(byAi("Food"));
    expect(await october.saveAll()).toMatchObject({ saved: 1 });
    expect(await spent()).toEqual([{ month: "2026-10", category: "Food" }]);
    expect(await marked(october.batch)).toBe(true);
    await correct(october.batch, SHOP, "Travel", true);
    expect(await spent()).toEqual([{ month: "2026-10", category: "Travel" }]);
    expect(await marked(october.batch)).toBe(false);

    const november = await upload(user, [pay(SHOP, "09/11/26")]);
    expect(november.of(SHOP)).toMatchObject(remembered("Travel"));
    expect(november.toAsk).toEqual([]);
  });

  it("turns a shop into Always when the model answers later, and leaves a picked mode alone", async () => {
    const OTHER_SHOP = "UPI-BOOK PLACE-BOOKS@EXAMPLE-EXMP0000001-1-X";
    const october = await upload(user, [pay(SHOP, "07/10/26"), pay(OTHER_SHOP, "08/10/26"), pay(FRIEND, "09/10/26")]);
    await october.saveAll({
      [SHOP]: { category: "Shopping" },
      [OTHER_SHOP]: { category: "Shopping", mode: "ask" },
      [FRIEND]: { category: "Travel" },
    });

    const november = await upload(user, [pay(SHOP, "07/11/26"), pay(OTHER_SHOP, "08/11/26"), pay(FRIEND, "09/11/26")]);
    expect(november.of(SHOP)).toMatchObject(lastTime("Shopping"));
    expect(november.toAsk).toEqual([keyOf(SHOP), keyOf(FRIEND)]);

    await answer(SHOP, "category", "Food");
    await answer(OTHER_SHOP, "category", "Food");
    await answer(FRIEND, "cannot_tell");
    const later = await open(user, november.batch);
    expect(later.of(SHOP)).toMatchObject(remembered("Shopping"));
    expect(later.of(OTHER_SHOP)).toMatchObject(lastTime("Shopping"));
    expect(later.of(FRIEND)).toMatchObject(lastTime("Travel"));
    expect(later.toAsk).toEqual([]);
  });

  describe("chosen for just this time", () => {
    it("leaves a remembered payee alone, in the review and after saving", async () => {
      await answer(SHOP, "category", "Food");
      const september = await upload(user, [pay(SHOP, "07/09/26")]);
      await september.saveAll({ [SHOP]: { category: "Shopping", mode: "always" } });

      const october = await upload(user, [pay(SHOP, "07/10/26")]);
      await october.saveAll({ [SHOP]: { category: "Travel", remember: false } });
      const november = await upload(user, [pay(SHOP, "07/11/26")]);
      expect(november.of(SHOP)).toMatchObject(remembered("Shopping"));
      await november.saveAll();
      await correct(november.batch, SHOP, "Health", false);

      const december = await upload(user, [pay(SHOP, "07/12/26")]);
      expect(december.of(SHOP)).toMatchObject(remembered("Shopping"));
      expect(await spent()).toEqual([
        { month: "2026-09", category: "Shopping" },
        { month: "2026-10", category: "Travel" },
        { month: "2026-11", category: "Health" },
      ]);
    });

    it("leaves the model's answer in use", async () => {
      await answer(SHOP, "category", "Food");
      const october = await upload(user, [pay(SHOP, "07/10/26")]);
      await october.saveAll({ [SHOP]: { category: "Travel", remember: false } });
      const november = await upload(user, [pay(SHOP, "07/11/26")]);
      expect(november.of(SHOP)).toMatchObject(byAi("Food"));
    });
  });

  it("asks each time about a well-known name and a recognised shop, once the owner picked that", async () => {
    await answer(SHOP, "category", "Food");
    const october = await upload(user, [pay(SWIGGY, "07/10/26")]);
    expect(october.of(SWIGGY)).toMatchObject({ category: "Food", sure: true, by: "known_name" });
    await october.saveAll({ [SWIGGY]: { category: "Shopping", mode: "ask" } });
    const alsoOctober = await upload(user, [pay(SHOP, "08/10/26")]);
    await alsoOctober.saveAll();
    await correct(alsoOctober.batch, SHOP, "Travel", true, "ask");

    const november = await upload(user, [pay(SWIGGY, "07/11/26"), pay(SHOP, "08/11/26")]);
    expect(november.of(SWIGGY)).toMatchObject(lastTime("Shopping"));
    expect(november.of(SHOP)).toMatchObject(lastTime("Travel"));
    expect(await november.saveAll()).toMatchObject({ saved: 0, waiting: 2 });

    // Keeping the last choice does not turn the payee into "Always".
    await november.saveAll({ [SWIGGY]: { category: "Shopping" }, [SHOP]: { category: "Travel" } });
    const december = await upload(user, [pay(SWIGGY, "07/12/26"), pay(SHOP, "08/12/26")]);
    expect(december.of(SWIGGY)).toMatchObject(lastTime("Shopping"));
    expect(december.of(SHOP)).toMatchObject(lastTime("Travel"));
  });

  it("sorts as before the model while AI sorting is off", async () => {
    await answer(FRIEND, "cannot_tell");
    await answer(SHOP, "category", "Food");
    const october = await upload(user, [pay(FRIEND, "07/10/26")]);
    await october.saveAll({ [FRIEND]: { category: "Travel" } });

    await switchAi(false);
    const november = await upload(user, [pay(FRIEND, "07/11/26"), pay(SHOP, "08/11/26"), pay(SWIGGY, "09/11/26")]);
    expect(november.of(FRIEND)).toMatchObject(remembered("Travel"));
    expect(november.of(SHOP)).toMatchObject(noGuess);
    expect(november.of(SWIGGY)).toMatchObject({ category: "Food", sure: true, by: "known_name" });
    expect(november.toAsk).toEqual([]);

    await switchAi(true);
    const again = await open(user, november.batch);
    expect(again.of(FRIEND)).toMatchObject(lastTime("Travel"));
    expect(again.of(SHOP)).toMatchObject(byAi("Food"));
  });

  it("waits for the owner after a payee is removed, and never asks the model again", async () => {
    await answer(SHOP, "category", "Food");
    await answer(FRIEND, "category", "Food");
    const october = await upload(user, [pay(SHOP, "07/10/26"), pay(FRIEND, "08/10/26")]);
    await october.saveAll({ [FRIEND]: { category: "Travel", mode: "always" } });
    for (const text of [SHOP, FRIEND]) {
      expect(await db.select(user, `select public.forget_payee('debit', '${keyOf(text)}') as r`)).toEqual([
        { r: { status: "forgotten" } },
      ]);
    }

    const november = await upload(user, [pay(SHOP, "07/11/26"), pay(FRIEND, "08/11/26")]);
    expect(november.of(SHOP)).toMatchObject(noGuess);
    expect(november.of(FRIEND)).toMatchObject(noGuess);
    expect(november.toAsk).toEqual([]);

    // Sorting it again remembers it again, but nothing known about it says that it is a shop.
    await november.saveAll({ [SHOP]: { category: "Shopping" } });
    const december = await upload(user, [pay(SHOP, "07/12/26")]);
    expect(december.of(SHOP)).toMatchObject(lastTime("Shopping"));
    expect(december.toAsk).toEqual([]);
  });

  it.each([
    ["from now on", true, remembered("Travel")],
    ["just this time", false, byAi("Food")],
  ])("keeps a correction '%s' when the upload is undone and saved again", async (_name, remember, next) => {
    await answer(SHOP, "category", "Food");
    const october = await upload(user, [pay(SHOP, "07/10/26")]);
    await october.saveAll();
    await correct(october.batch, SHOP, "Travel", remember);

    await db.select(user, `select public.undo_statement_import_batch('${october.batch}') as r`);
    expect(await spent()).toEqual([]);
    const again = await open(user, october.batch);
    expect(again.of(SHOP)).toMatchObject({ category: "Travel", sure: true, by: "owner" });
    expect(await again.saveAll()).toMatchObject({ saved: 1 });
    expect(await spent()).toEqual([{ month: "2026-10", category: "Travel" }]);

    const november = await upload(user, [pay(SHOP, "07/11/26")]);
    expect(november.of(SHOP)).toMatchObject(next);
  });

  it("waits, and asks again, when the category of an answer is deleted", async () => {
    await db.exec(user, `insert into public.categories (user_id, name, is_expense) values ('${user}', 'Snacks', true)`);
    await answer(SHOP, "category", "Snacks");
    const october = await upload(user, [pay(SHOP, "07/10/26")]);
    expect(october.of(SHOP)).toMatchObject(byAi("Snacks"));
    await october.saveAll();

    await db.exec(user, "delete from public.categories where name = 'Snacks'");
    const november = await upload(user, [pay(SHOP, "07/11/26")]);
    expect(november.of(SHOP)).toMatchObject(noGuess);
    expect(november.toAsk).toEqual([keyOf(SHOP)]);
  });
});
