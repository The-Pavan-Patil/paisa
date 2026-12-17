import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { createTestDb, json, type TestDb } from "./harness";
import { rowIds, save, stage, stageSql } from "./statements";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const KEY = "SHOP@EXAMPLE";
const shop = (date: string, withdrawal: number): FixtureTxn => ({
  date, text: "UPI-CORNER SHOP-SHOP@EXAMPLE-THINGS", ref: `SHOP${date.replace(/\//g, "")}${withdrawal}`, withdrawal,
});

const insert = (on: TestDb, user: string, table: string, values: object) => {
  const columns = Object.keys(values).join(", ");
  return on.exec(
    user,
    `insert into public.${table} (${columns}) select ${columns} from jsonb_populate_record(null::public.${table}, ${json(values)})`,
  );
};
const categoryId = async (user: string, name: string, on = db) =>
  (await on.select<{ id: string }>(user, `select id from public.categories where name = '${name}'`))[0]!.id;
const choices = (user: string, on = db) =>
  on.select(
    user,
    `select p.direction, p.payee_key, p.label, p.resolution_type as type, c.name as category, p.mode
     from public.payee_choices p left join public.categories c on c.id = p.category_id order by p.payee_key, p.direction`,
  );
const answers = (user: string) =>
  db.select(user, "select payee_key, label, kind, category_id from public.payee_answers order by payee_key");
const call = async (user: string, fn: string) =>
  (await db.select<{ r: unknown }>(user, `select public.${fn} as r`))[0]!.r;
const audits = (user: string) =>
  db.select<{ entity_type: string; entity_id: string; old: Record<string, unknown> }>(
    user,
    "select entity_type, entity_id, old_value_json as old from public.audit_events where action = 'payee_forgotten'",
  );

let user: string;
let food: string;
let travel: string;
beforeEach(async () => {
  user = await db.createUser();
  food = await categoryId(user, "Food");
  travel = await categoryId(user, "Travel");
});

const addChoice = (values: object = {}) =>
  insert(db, user, "payee_choices", {
    id: randomUUID(), user_id: user, direction: "debit", payee_key: KEY, label: "Corner Shop",
    resolution_type: "expense", category_id: food, updated_at: "2026-12-01T00:00:00Z", ...values,
  });
const answer = (values: object = {}) => ({
  id: randomUUID(), user_id: user, payee_key: KEY, label: "Corner Shop", kind: "category", category_id: food,
  confidence: 0.9, model: "example/model", created_at: "2026-12-01T00:00:00Z", ...values,
});
const addAnswer = (values: object = {}) => insert(db, user, "payee_answers", answer(values));

/** Uploads one payment to the shop and saves it the way the review would. */
async function saveShop(day: string, category: string, meta: object): Promise<string> {
  const { batch_id } = await stage(db, user, [shop(`${day}/12/26`, Number(day))]);
  await db.exec(
    user,
    `update public.imported_transactions set resolution_type = 'expense', resolved_category_name = '${category}',
       payee_key = '${KEY}', staging_meta = ${json({ own_account: false, chosen: true, remember: true, ...meta })}
     where batch_id = '${batch_id}'`,
  );
  expect(await save(db, user, batch_id)).toMatchObject({ status: "saved", saved: 1 });
  return batch_id;
}

describe("the mode of a remembered payee", () => {
  it("is stored with the choice", async () => {
    await saveShop("02", "Travel", { mode: "ask" });
    expect(await choices(user)).toMatchObject([{ payee_key: KEY, category: "Travel", mode: "ask" }]);
  });

  it("is empty until the owner picks one", async () => {
    await saveShop("02", "Travel", {});
    expect(await choices(user)).toMatchObject([{ category: "Travel", mode: null }]);
  });

  it("stays when a later save has none", async () => {
    await saveShop("02", "Travel", { mode: "ask" });
    await saveShop("03", "Food", { mode: null });
    expect(await choices(user)).toMatchObject([{ category: "Food", mode: "ask" }]);
  });

  it("is replaced by another the owner picked", async () => {
    await saveShop("02", "Travel", { mode: "ask" });
    await saveShop("03", "Travel", { mode: "always" });
    expect(await choices(user)).toMatchObject([{ mode: "always" }]);
  });

  it("comes from the same payment as the category when one save has two", async () => {
    const { batch_id } = await stage(db, user, [shop("02/12/26", 20), shop("09/12/26", 90), shop("12/12/26", 12)]);
    const [first, second, third] = await rowIds(db, user, batch_id);
    const decide = (id: string, category: string, meta: object) =>
      db.exec(
        user,
        `update public.imported_transactions set resolution_type = 'expense', resolved_category_name = '${category}',
           payee_key = '${KEY}', staging_meta = ${json({ chosen: true, ...meta })} where id = '${id}'`,
      );
    await decide(first!, "Food", { remember: true, mode: "always" });
    await decide(second!, "Travel", { remember: true, mode: null });
    await decide(third!, "Other", { remember: false, mode: null });
    await save(db, user, batch_id);
    expect(await choices(user)).toMatchObject([{ category: "Food", mode: "always" }]);
  });

  it("stays as the owner set it later when an older upload is undone and saved again", async () => {
    const batch = await saveShop("02", "Food", { mode: "always" });
    await saveShop("03", "Travel", { mode: "ask" });
    await call(user, `undo_statement_import_batch('${batch}')`);
    expect(await save(db, user, batch)).toMatchObject({ saved: 1 });
    expect(await choices(user)).toMatchObject([{ category: "Travel", mode: "ask" }]);
  });

  it("can only be one of the two", async () => {
    await expect(addChoice({ mode: "once" })).rejects.toThrow("payee_choices_mode_check");
  });

  it("is 'always' for payees remembered before modes existed", async () => {
    const old = await createTestDb({ migrationsBefore: "20261219" });
    try {
      const before = await old.createUser();
      await insert(old, before, "payee_choices", {
        id: randomUUID(), user_id: before, direction: "debit", payee_key: KEY, label: "Corner Shop",
        resolution_type: "ignore", updated_at: "2026-12-01T00:00:00Z",
      });
      await old.migrateFrom("20261219");
      expect(await choices(before, old)).toMatchObject([{ payee_key: KEY, mode: "always" }]);
    } finally {
      await old.drop();
    }
  });
});

describe("correct_saved_payments with a mode", () => {
  const correct = async (batch: string, category: string, mode?: string) => {
    const [id] = await rowIds(db, user, batch);
    const extra = mode === undefined ? "" : `, '${mode}'`;
    return call(
      user,
      `correct_saved_payments('${id}', '{}', 'expense', '${category}', null, '${KEY}', true${extra})`,
    );
  };

  it("stores it, and keeps the stored one without it", async () => {
    const batch = await saveShop("02", "Food", {});
    expect(await correct(batch, travel, "ask")).toMatchObject({ status: "corrected", changed: 1, remembered: true });
    expect(await choices(user)).toMatchObject([{ category: "Travel", mode: "ask" }]);
    expect(await correct(batch, food)).toMatchObject({ changed: 1, remembered: true });
    expect(await choices(user)).toMatchObject([{ category: "Food", mode: "ask" }]);
  });

  it("can change only the mode, also for an upload that is undone and saved again", async () => {
    const batch = await saveShop("02", "Food", { mode: "always" });
    expect(await correct(batch, food, "ask")).toMatchObject({ changed: 0, remembered: true });
    expect(await choices(user)).toMatchObject([{ category: "Food", mode: "ask" }]);
    await call(user, `undo_statement_import_batch('${batch}')`);
    await save(db, user, batch);
    expect(await choices(user)).toMatchObject([{ category: "Food", mode: "ask" }]);
  });

  it("can no longer be called in two ways", async () => {
    expect(await db.admin("select count(*)::int as n from pg_proc where proname = 'correct_saved_payments'")).toEqual([{ n: 1 }]);
  });
});

describe("payee_answers", () => {
  it("hold one answer for each payee", async () => {
    await addAnswer();
    await expect(addAnswer({ kind: "own_transfer", category_id: null })).rejects.toThrow("duplicate key");
  });

  it.each([
    ["a category without one", { category_id: null }],
    ["another kind with a category", { kind: "own_transfer" }],
    ["a kind that does not exist", { kind: "salary", category_id: null }],
    ["no payee", { payee_key: "" }],
    ["a confidence above 1", { confidence: 1.2 }],
  ])("refuse %s", async (_name, values) => {
    await expect(addAnswer(values)).rejects.toThrow(/violates check constraint/);
  });

  it("go with their category, but 'removed' stays", async () => {
    await addAnswer();
    await addAnswer({ payee_key: "GONE", kind: "removed", category_id: null, confidence: null, model: null });
    await db.exec(user, `delete from public.categories where id = '${food}'`);
    expect(await answers(user)).toMatchObject([{ payee_key: "GONE", kind: "removed" }]);
  });

  it("belong to their owner", async () => {
    await addAnswer();
    const other = await db.createUser();
    expect(await db.select(other, "select id from public.payee_answers")).toEqual([]);
    await db.exec(other, "update public.payee_answers set label = 'Changed'");
    await db.exec(other, "delete from public.payee_answers");
    expect(await answers(user)).toMatchObject([{ label: "Corner Shop" }]);
    await expect(insert(db, other, "payee_answers", answer({ payee_key: "X" }))).rejects.toThrow("row-level security");
    const theirs = answer({ user_id: other, payee_key: "X" }); // with this user's category
    await expect(insert(db, other, "payee_answers", theirs)).rejects.toThrow("foreign key");
  });
});

describe("set_payee_mode", () => {
  it("changes the mode and nothing else", async () => {
    await addChoice({ mode: "always" });
    expect(await call(user, `set_payee_mode('debit', '${KEY}', 'ask')`)).toEqual({ status: "saved" });
    expect(await choices(user)).toEqual([
      { direction: "debit", payee_key: KEY, label: "Corner Shop", type: "expense", category: "Food", mode: "ask" },
    ]);
  });

  it.each([
    ["a category", { kind: "category" }, { type: "expense", category: "Food" }],
    ["an own transfer", { kind: "own_transfer", category_id: null }, { type: "own_transfer", category: null }],
    ["an investment", { kind: "investment", category_id: null }, { type: "investment_debit", category: null }],
  ])("makes %s the model answered the owner's own choice", async (_name, values, choice) => {
    await addAnswer(values);
    expect(await call(user, `set_payee_mode('debit', '${KEY}', 'always')`)).toEqual({ status: "saved" });
    expect(await choices(user)).toEqual([
      { direction: "debit", payee_key: KEY, label: "Corner Shop", ...choice, mode: "always" },
    ]);
  });

  it("does not know a payee without a choice or a usable answer", async () => {
    await addAnswer({ payee_key: "UNCLEAR", kind: "cannot_tell", category_id: null });
    await addAnswer({ payee_key: "GONE", kind: "removed", category_id: null });
    await addAnswer();
    for (const payee of ["'debit', 'UNCLEAR'", "'debit', 'GONE'", "'debit', 'NOBODY'", `'credit', '${KEY}'`]) {
      expect(await call(user, `set_payee_mode(${payee}, 'ask')`)).toEqual({ status: "not_found" });
    }
    expect(await choices(user)).toEqual([]);
  });

  it("does not reach another user's payee, and refuses a mode it does not know", async () => {
    await addChoice({ mode: "always" });
    const other = await db.createUser();
    expect(await call(other, `set_payee_mode('debit', '${KEY}', 'ask')`)).toEqual({ status: "not_found" });
    await expect(call(user, `set_payee_mode('debit', '${KEY}', 'once')`)).rejects.toThrow("unsupported_mode");
    await expect(call(user, `set_payee_mode('debit', '${KEY}', null)`)).rejects.toThrow("unsupported_mode");
    expect(await choices(user)).toMatchObject([{ mode: "always" }]);
  });
});

describe("forget_payee", () => {
  const removed = { payee_key: KEY, label: "Corner Shop", kind: "removed", category_id: null };
  const forget = (direction = "debit") => call(user, `forget_payee('${direction}', '${KEY}')`);

  it("removes the choice and its answer, and never asks about the payee again", async () => {
    await addChoice();
    await addAnswer();
    expect(await forget()).toEqual({ status: "forgotten" });
    expect(await choices(user)).toEqual([]);
    expect(await answers(user)).toEqual([removed]);
    expect(await db.select(user, "select confidence, model from public.payee_answers")).toEqual([{ confidence: null, model: null }]);
    const [audit] = await audits(user);
    expect(audit).toMatchObject({
      entity_type: "payee_choices",
      old: { choice: { label: "Corner Shop", category_id: food }, answer: { kind: "category", category_id: food } },
    });
  });

  it("also works for a payee the model was never asked about, and for one only the model sorted", async () => {
    await addChoice();
    await forget();
    expect(await answers(user)).toEqual([removed]);
    await db.exec(user, "delete from public.payee_answers");
    await addAnswer();
    expect(await forget()).toEqual({ status: "forgotten" });
    expect(await answers(user)).toEqual([removed]);
    expect(await audits(user)).toHaveLength(2);
  });

  it("leaves no answer for money in, because the model is not asked about that", async () => {
    await addChoice({ direction: "credit", resolution_type: "additional_credit", category_id: null });
    await addAnswer();
    expect(await forget("credit")).toEqual({ status: "forgotten" });
    expect(await choices(user)).toEqual([]);
    expect(await answers(user)).toMatchObject([{ kind: "category" }]);
  });

  it("does not know a payee twice, or another user's", async () => {
    await addChoice();
    const other = await db.createUser();
    expect(await call(other, `forget_payee('debit', '${KEY}')`)).toEqual({ status: "not_found" });
    expect(await choices(user)).toHaveLength(1);
    await forget();
    expect(await forget()).toEqual({ status: "not_found" });
    expect(await audits(user)).toHaveLength(1);
    expect(await audits(other)).toEqual([]);
  });
});

describe("the switch and the account holder", () => {
  it("starts with AI sorting off", async () => {
    expect(await db.select(user, "select ai_sorting from public.profiles")).toEqual([{ ai_sorting: false }]);
  });

  it("stores the account holder of an upload", async () => {
    await db.select(user, stageSql([shop("02/12/26", 20)]).replace('"source_filename"', '"account_holder":"TEST USER","source_filename"'));
    await db.select(user, stageSql([shop("03/12/26", 30)]).replace('"source_filename"', '"account_holder":null,"source_filename"'));
    expect(await db.select(user, "select account_holder from public.import_batches order by created_at")).toEqual([
      { account_holder: "TEST USER" },
      { account_holder: null },
    ]);
  });
});
