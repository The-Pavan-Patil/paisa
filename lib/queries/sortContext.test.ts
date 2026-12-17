import { beforeEach, describe, expect, it } from "vitest";
import type { DbClient } from "@/types/supabase";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import { loadAiContext, loadSortContext } from "./sortContext";

const fake = createFakePostgrest();
const load = (months: string[]) => loadSortContext(fake.client as unknown as DbClient, "u1", months);

beforeEach(() => {
  fake.reset();
  const mine = { user_id: "u1" };
  const fund = { ...mine, type: "fund", name: "Example Flexi", sip_amount_paise: 500_000, sip_day: 5, sip_payee_key: "K1" };
  const row = { ...mine, review_status: "imported", holding_id: "h1" };
  const paid = { ...mine, review_status: "imported", resolution_type: "salary_credit", holding_id: null, amount_paise: 8_200_000 };
  const choice = { ...mine, direction: "debit", payee_key: "SHOP", resolution_type: "expense", category_id: "c1", holding_id: null, mode: null };
  const answer = { ...mine, payee_key: "A FRIEND", kind: "category", category_id: "c1" };
  Object.assign(fake.tables, {
    profiles: [{ id: "u1", employer_name: "Example Employer", default_salary_paise: 8_000_000, ai_sorting: true }, { id: "u2" }],
    monthly_salary: [
      { ...mine, id: "s12", month: "2026-12-01", amount_paise: 8_200_000 },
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
      { ...paid, txn_date: "2026-12-01", staging_meta: { salary_outcome: "confirmed" } },
      { ...paid, txn_date: "2026-12-02", staging_meta: { salary_outcome: "set" } },
      { ...paid, txn_date: "2026-12-03", staging_meta: { salary_outcome: "extra_credit" } },
      { ...paid, txn_date: "2026-12-04", staging_meta: { salary_outcome: "set" }, review_status: "pending" },
      { ...paid, txn_date: "2026-12-04", staging_meta: { salary_outcome: "set" }, user_id: "u2" },
      // Saved before outcomes were stored, under another month than its date.
      { ...paid, txn_date: "2026-11-30", staging_meta: null, linked_table: "monthly_salary", linked_row_id: "s12" },
      { ...paid, txn_date: "2026-11-30", staging_meta: null, linked_table: "additional_credit_entries", linked_row_id: "x" },
    ],
    categories: [{ ...mine, id: "c1", name: "Food" }],
    payee_choices: [
      choice,
      { ...choice, payee_key: "BROKER", resolution_type: "investment_debit", category_id: null, holding_id: "h1", mode: "ask" },
      { ...choice, user_id: "u2" },
    ],
    payee_answers: [
      answer,
      { ...answer, payee_key: "UNCLEAR", kind: "cannot_tell", category_id: null },
      { ...answer, user_id: "u2" },
    ],
  });
});

describe("loadSortContext", () => {
  it("loads only the owner's salary, SIPs, remembered payees and saved SIP payments", async () => {
    expect(await load(["2026-12"])).toEqual({
      employerName: "Example Employer",
      defaultSalaryPaise: 8_000_000,
      salaryPaiseByMonth: { "2026-12": 8_200_000 },
      savedSalaries: [
        { month: "2026-12", amountPaise: 8_200_000, setIt: false },
        { month: "2026-12", amountPaise: 8_200_000, setIt: true },
        { month: "2026-12", amountPaise: 8_200_000, setIt: true },
      ],
      sips: [{ holdingId: "h1", name: "Example Flexi", amountPaise: 500_000, day: 5, payeeKey: "K1" }],
      // One month either side of the upload: a payment on 30 November can be for 1 December.
      savedSips: [
        { holdingId: "h1", date: "2026-11-01" },
        { holdingId: "h1", date: "2027-01-31" },
      ],
      choices: [
        { direction: "debit", payeeKey: "SHOP", type: "expense", category: "Food", holdingId: null, mode: null },
        { direction: "debit", payeeKey: "BROKER", type: "investment_debit", category: null, holdingId: "h1", mode: "ask" },
      ],
      ai: {
        on: true,
        answers: [
          { payeeKey: "A FRIEND", kind: "category", category: "Food" },
          { payeeKey: "UNCLEAR", kind: "cannot_tell", category: null },
        ],
      },
    });
  });

  it("uses no stored answer while AI sorting is off", async () => {
    Object.assign(fake.tables.profiles![0]!, { ai_sorting: false });
    expect((await load(["2026-12"])).ai).toEqual({ on: false, answers: [] });
  });

  it("finds payees beyond the first 1,000", async () => {
    const many = Array.from({ length: 1_100 }, (_, i) => `P${i}`);
    for (const key of many) {
      fake.tables.payee_choices!.push({ ...fake.tables.payee_choices![0], payee_key: key });
      fake.tables.payee_answers!.push({ ...fake.tables.payee_answers![0], payee_key: key });
    }
    const context = await load(["2026-12"]);
    expect(context.choices).toHaveLength(1_102);
    expect(context.ai.answers).toHaveLength(1_102);
  });

  it("covers every month of a longer upload", async () => {
    const context = await load(["2026-12", "2026-09"]);
    expect(context.salaryPaiseByMonth).toEqual({ "2026-12": 8_200_000, "2026-09": 7_000_000 });
    expect(context.savedSips).toHaveLength(3);
  });

  it.each(["profiles", "monthly_salary", "holdings", "imported_transactions", "categories", "payee_choices", "payee_answers"])(
    "fails when %s cannot be read, instead of sorting without it",
    async (table) => {
      fake.failing.add(table);
      await expect(load(["2026-12"])).rejects.toThrow(`${table} is down`);
    },
  );
});

describe("loadAiContext", () => {
  const loadAi = () => loadAiContext(fake.client as unknown as DbClient, "u1");

  it("loads the owner's switch and the stored answers", async () => {
    expect(await loadAi()).toEqual({
      on: true,
      answers: [
        { payeeKey: "A FRIEND", kind: "category", category: "Food" },
        { payeeKey: "UNCLEAR", kind: "cannot_tell", category: null },
      ],
    });
  });

  it("has no answers while the switch is off, or without a profile", async () => {
    Object.assign(fake.tables.profiles![0]!, { ai_sorting: false });
    expect(await loadAi()).toEqual({ on: false, answers: [] });
    fake.tables.profiles = [];
    expect(await loadAi()).toEqual({ on: false, answers: [] });
  });

  it.each(["profiles", "payee_answers", "categories"])("fails when %s cannot be read", async (table) => {
    fake.failing.add(table);
    await expect(loadAi()).rejects.toThrow(`${table} is down`);
  });
});
