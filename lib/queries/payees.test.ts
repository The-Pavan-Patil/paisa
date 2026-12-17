import { beforeEach, describe, expect, it } from "vitest";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import type { DbClient } from "@/types/supabase";
import { loadPayees } from "./payees";

const fake = createFakePostgrest();
const load = () => loadPayees(fake.client as unknown as DbClient, "u1");

const choice = {
  user_id: "u1", direction: "debit", resolution_type: "expense", category_id: null, holding_id: null, mode: null,
};
const answer = { user_id: "u1", kind: "category", category_id: "c1" };

beforeEach(() => {
  fake.reset();
  Object.assign(fake.tables, {
    profiles: [{ id: "u1", ai_sorting: true }],
    categories: [{ id: "c1", user_id: "u1", name: "Food" }, { id: "c2", user_id: "u1", name: "Travel" }],
    holdings: [{ id: "h1", user_id: "u1", name: "Example Flexi" }],
    payee_choices: [{ ...choice, payee_key: "A FRIEND", label: "A Friend", category_id: "c2" }],
    payee_answers: [
      { ...answer, payee_key: "CORNER SHOP", label: "Corner Shop" },
      { ...answer, payee_key: "A FRIEND", label: "A Friend", kind: "cannot_tell", category_id: null },
      { ...answer, payee_key: "EXAMPLE AMC", label: "Example AMC", kind: "investment", category_id: null },
    ],
  });
});

describe("loadPayees", () => {
  it("lists the owner's payees and the model's, each once", async () => {
    expect(await load()).toEqual([
      { direction: "debit", payeeKey: "A FRIEND", label: "A Friend", sortedAs: "Expense · Travel", mode: "ask", byAi: false },
      { direction: "debit", payeeKey: "CORNER SHOP", label: "Corner Shop", sortedAs: "Expense · Food", mode: "always", byAi: true },
    ]);
  });

  it("shows a payee with both as the owner sorted it, with the mode the model's answer gives", async () => {
    fake.tables.payee_choices!.push({ ...choice, payee_key: "CORNER SHOP", label: "Corner Shop", category_id: "c2" });
    expect((await load())[1]).toEqual({
      direction: "debit", payeeKey: "CORNER SHOP", label: "Corner Shop", sortedAs: "Expense · Travel", mode: "always", byAi: false,
    });
  });

  it("keeps money in and money out from one payee apart", async () => {
    const credit = { ...choice, payee_key: "CORNER SHOP", label: "Corner Shop", direction: "credit", resolution_type: "additional_credit" };
    fake.tables.payee_choices!.push(credit);
    expect((await load()).slice(1)).toMatchObject([
      { direction: "credit", sortedAs: "Extra credit", mode: "always", byAi: false },
      { direction: "debit", sortedAs: "Expense · Food", mode: "always", byAi: true },
    ]);
  });

  it("does not list other answers by themselves", async () => {
    for (const kind of ["own_transfer", "cannot_tell", "removed"]) {
      fake.tables.payee_answers!.push({ ...answer, payee_key: kind, label: kind, kind, category_id: null });
    }
    expect((await load()).map((p) => p.payeeKey)).toEqual(["A FRIEND", "CORNER SHOP"]);
  });

  it("lists only the owner's payees while AI sorting is off, and applies them all", async () => {
    fake.tables.profiles![0]!.ai_sorting = false;
    expect(await load()).toMatchObject([{ payeeKey: "A FRIEND", mode: "always" }]);
  });

  it("names the holding, and keeps the mode the owner picked", async () => {
    fake.tables.payee_choices!.push(
      { ...choice, payee_key: "BROKER", label: "Broker", resolution_type: "investment_debit", holding_id: "h1", mode: "ask" },
      { ...choice, payee_key: "B FRIEND", label: "B Friend", resolution_type: "ignore", mode: "always" },
    );
    expect(await load()).toMatchObject([
      { label: "A Friend" },
      { label: "B Friend", sortedAs: "Leave out", mode: "always" },
      { label: "Broker", sortedAs: "Investment · Example Flexi", mode: "ask" },
      { label: "Corner Shop" },
    ]);
  });

  it("lists nothing of another owner", async () => {
    fake.tables.payee_choices = [{ ...choice, user_id: "u2", payee_key: "THEIRS", label: "Theirs" }];
    fake.tables.payee_answers = [{ ...answer, user_id: "u2", payee_key: "THEIRS", label: "Theirs" }];
    expect(await load()).toEqual([]);
  });

  it("lists more than 1,000 payees", async () => {
    const many = Array.from({ length: 1_100 }, (_, i) => ({ payee_key: `P${i}`, label: `P${i}` }));
    fake.tables.payee_choices = many.map((m) => ({ ...choice, ...m }));
    fake.tables.payee_answers = many.map((m) => ({ ...answer, payee_key: `AI ${m.payee_key}`, label: `AI ${m.label}` }));
    expect(await load()).toHaveLength(2_200);
  });

  it.each(["payee_choices", "categories", "holdings", "profiles", "payee_answers"])(
    "fails when %s cannot be read",
    async (table) => {
      fake.failing.add(table);
      await expect(load()).rejects.toThrow(`${table} is down`);
    },
  );
});
