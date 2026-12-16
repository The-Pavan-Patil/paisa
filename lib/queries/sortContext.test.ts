import { beforeEach, describe, expect, it } from "vitest";
import type { DbClient } from "@/types/supabase";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import { loadSortContext } from "./sortContext";

const fake = createFakePostgrest();
const load = (months: string[]) => loadSortContext(fake.client as unknown as DbClient, "u1", months);

beforeEach(() => {
  fake.reset();
  const mine = { user_id: "u1" };
  const fund = { ...mine, type: "fund", name: "Example Flexi", sip_amount_paise: 500_000, sip_day: 5, sip_payee_key: "K1" };
  const row = { ...mine, review_status: "imported", holding_id: "h1" };
  const choice = { ...mine, direction: "debit", payee_key: "SHOP", resolution_type: "expense", category_id: "c1", holding_id: null };
  Object.assign(fake.tables, {
    profiles: [{ id: "u1", employer_name: "Example Employer", default_salary_paise: 8_000_000 }, { id: "u2" }],
    monthly_salary: [
      { ...mine, month: "2026-12-01", amount_paise: 8_200_000 },
      { ...mine, month: "2026-09-01", amount_paise: 7_000_000 },
      { user_id: "u2", month: "2026-12-01", amount_paise: 1 },
    ],
    holdings: [
      { ...fund, id: "h1" },
      { ...fund, id: "h2", sip_amount_paise: null, sip_day: null, sip_payee_key: null },
      { ...fund, id: "h3", user_id: "u2" },
    ],
    imported_transactions: [
      { ...row, txn_date: "2026-10-31" },
      { ...row, txn_date: "2026-11-01" },
      { ...row, txn_date: "2027-01-31" },
      { ...row, txn_date: "2027-02-01" },
      { ...row, txn_date: "2026-12-05", review_status: "pending" },
      { ...row, txn_date: "2026-12-05", holding_id: null },
      { ...row, txn_date: "2026-12-05", user_id: "u2" },
    ],
    categories: [{ ...mine, id: "c1", name: "Food" }],
    payee_choices: [
      choice,
      { ...choice, payee_key: "BROKER", resolution_type: "investment_debit", category_id: null, holding_id: "h1" },
      { ...choice, user_id: "u2" },
    ],
  });
});

describe("loadSortContext", () => {
  it("loads only the owner's salary, SIPs, remembered payees and saved SIP payments", async () => {
    expect(await load(["2026-12"])).toEqual({
      employerName: "Example Employer",
      defaultSalaryPaise: 8_000_000,
      salaryPaiseByMonth: { "2026-12": 8_200_000 },
      sips: [{ holdingId: "h1", name: "Example Flexi", amountPaise: 500_000, day: 5, payeeKey: "K1" }],
      // One month either side of the upload: a payment on 30 November can be for 1 December.
      savedSips: [
        { holdingId: "h1", date: "2026-11-01" },
        { holdingId: "h1", date: "2027-01-31" },
      ],
      choices: [
        { direction: "debit", payeeKey: "SHOP", type: "expense", category: "Food", holdingId: null },
        { direction: "debit", payeeKey: "BROKER", type: "investment_debit", category: null, holdingId: "h1" },
      ],
    });
  });

  it("covers every month of a longer upload", async () => {
    const context = await load(["2026-12", "2026-09"]);
    expect(context.salaryPaiseByMonth).toEqual({ "2026-12": 8_200_000, "2026-09": 7_000_000 });
    expect(context.savedSips).toHaveLength(3);
  });

  it.each(["profiles", "monthly_salary", "holdings", "imported_transactions", "categories", "payee_choices"])(
    "fails when %s cannot be read, instead of sorting without it",
    async (table) => {
      fake.failing.add(table);
      await expect(load(["2026-12"])).rejects.toThrow(`${table} is down`);
    },
  );
});
