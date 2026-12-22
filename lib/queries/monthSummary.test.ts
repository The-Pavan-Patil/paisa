import { beforeEach, describe, expect, it } from "vitest";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import type { DbClient } from "@/types/supabase";
import { loadMonthSummaryBundle } from "./monthSummary";

const fake = createFakePostgrest();
const client = fake.client as unknown as DbClient;

const pending = (id: string, amount: number, over: object = {}) => ({
  id, user_id: "u1", txn_date: "2026-12-05", amount_paise: amount, direction: "debit", review_status: "pending", ...over,
});

beforeEach(() => {
  fake.reset();
  Object.assign(fake.tables, {
    monthly_salary: [], additional_credit_entries: [], expense_entries: [], investment_entries: [],
    carry_forward_entries: [], categories: [], imported_transactions: [],
  });
});

describe("loadMonthSummaryBundle reconciliation score", () => {
  it("drops below 100% when pending bank debits are waiting", async () => {
    fake.tables.expense_entries!.push({ id: "e1", user_id: "u1", month: "2026-12-01", amount_paise: 30_000 });
    fake.tables.imported_transactions!.push(pending("a", 10_000), pending("b", 20_000));
    const bundle = await loadMonthSummaryBundle(client, { userId: "u1", month: "2026-12" });
    expect(bundle.summary.reconciliationScore).toBeCloseTo(0.5);
  });

  it("ignores credits, other months, other users and rows that are not pending", async () => {
    fake.tables.expense_entries!.push({ id: "e1", user_id: "u1", month: "2026-12-01", amount_paise: 30_000 });
    fake.tables.imported_transactions!.push(
      pending("a", 10_000, { direction: "credit" }),
      pending("b", 10_000, { txn_date: "2026-11-30" }),
      pending("c", 10_000, { user_id: "u2" }),
      pending("d", 10_000, { review_status: "imported" }),
    );
    const bundle = await loadMonthSummaryBundle(client, { userId: "u1", month: "2026-12" });
    expect(bundle.summary.reconciliationScore).toBe(1);
  });

  it("throws, and does not score 100%, when the pending query fails", async () => {
    fake.failing.add("imported_transactions");
    await expect(loadMonthSummaryBundle(client, { userId: "u1", month: "2026-12" })).rejects.toThrow();
  });
});
