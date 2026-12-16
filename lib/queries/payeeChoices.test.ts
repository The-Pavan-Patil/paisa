import { beforeEach, describe, expect, it } from "vitest";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import type { DbClient } from "@/types/supabase";
import { loadRememberedPayees } from "./payeeChoices";

const fake = createFakePostgrest();
const load = () => loadRememberedPayees(fake.client as unknown as DbClient, "u1");

beforeEach(() => {
  fake.reset();
  const choice = { user_id: "u1", direction: "debit", category_id: null, holding_id: null };
  Object.assign(fake.tables, {
    categories: [{ id: "c1", user_id: "u1", name: "Food" }],
    holdings: [{ id: "h1", user_id: "u1", name: "Example Flexi" }],
    payee_choices: [
      { ...choice, id: "p1", label: "Corner Shop", resolution_type: "expense", category_id: "c1" },
      { ...choice, id: "p2", label: "Example AMC", resolution_type: "investment_debit", holding_id: "h1" },
      { ...choice, id: "p3", label: "A Friend", direction: "credit", resolution_type: "ignore" },
      { ...choice, id: "p4", user_id: "u2", label: "Theirs", resolution_type: "ignore" },
    ],
  });
});

describe("loadRememberedPayees", () => {
  it("says what each of the owner's payees is sorted as", async () => {
    expect(await load()).toEqual([
      { id: "p1", label: "Corner Shop", direction: "debit", sortedAs: "Expense · Food" },
      { id: "p2", label: "Example AMC", direction: "debit", sortedAs: "Investment · Example Flexi" },
      { id: "p3", label: "A Friend", direction: "credit", sortedAs: "Leave out" },
    ]);
  });

  it.each(["payee_choices", "categories", "holdings"])("fails when %s cannot be read", async (table) => {
    fake.failing.add(table);
    await expect(load()).rejects.toThrow(`${table} is down`);
  });
});
