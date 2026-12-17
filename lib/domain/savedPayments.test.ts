import { describe, expect, it } from "vitest";
import { correctionSchema, sortedTheSameWay, toSavedPayment, type SavedPayment } from "./savedPayments";

const ROW = {
  id: "r1", txn_date: "2026-12-01", amount_paise: 30_000, normalized_merchant: "UPI from Corner Shop",
  description_raw: null, narration_raw: "UPI-CORNER SHOP-SHOP@EXAMPLE-EXMP0000001-400001-THINGS",
  resolution_type: "expense" as const, holding_id: null, linked_table: "expense_entries", linked_row_id: "e1",
  staging_meta: {},
};
const ENTRY = { month: "2026-12-01", category_id: "c1" };

describe("toSavedPayment", () => {
  it("shows a saved expense", () => {
    expect(toSavedPayment(ROW, ENTRY)).toEqual({
      id: "r1", date: "2026-12-01", month: "2026-12", name: "UPI from Corner Shop", amountPaise: 30_000,
      type: "expense", categoryId: "c1", holdingId: null, payeeKey: "CORNER SHOP", canRemember: true,
    });
  });

  it("takes the month and the kind from the entry, also for one saved before types were as now", () => {
    const row = { ...ROW, resolution_type: "investment" as const, linked_table: "investment_entries" };
    expect(toSavedPayment(row, { month: "2026-11-01", holding_id: "h1" })).toMatchObject({
      month: "2026-11", type: "investment_debit", categoryId: null, holdingId: "h1",
    });
  });

  it("counts a payment without an entry in the month of its date", () => {
    const without = { ...ROW, linked_table: null, linked_row_id: null };
    expect(toSavedPayment({ ...without, resolution_type: "own_transfer" }, null)).toMatchObject({ month: "2026-12", type: "own_transfer" });
    expect(toSavedPayment({ ...without, resolution_type: "ignore" }, null)).toMatchObject({ type: "ignore" });
    expect(toSavedPayment({ ...without, resolution_type: "pending" }, null)).toMatchObject({ type: "ignore" });
  });

  it.each([
    ["a SIP sorted it", { staging_meta: { sorted_by: "sip" } }],
    ["it was an own transfer", { staging_meta: { own_account: true } }],
    ["nothing names the payee", { narration_raw: "400010" }],
  ])("cannot be remembered when %s", (_name, over) => {
    expect(toSavedPayment({ ...ROW, ...over }, ENTRY).canRemember).toBe(false);
  });
});

describe("sortedTheSameWay", () => {
  const payment: SavedPayment = toSavedPayment(ROW, ENTRY);
  it("needs the same payee, kind, category and holding", () => {
    expect(sortedTheSameWay(payment, { ...payment, id: "r2", date: "2026-10-01" })).toBe(true);
    for (const over of [{ payeeKey: "OTHER" }, { type: "ignore" as const }, { categoryId: "c2" }, { holdingId: "h1" }]) {
      expect(sortedTheSameWay(payment, { ...payment, ...over })).toBe(false);
    }
  });
  it("is false without a payee, because nothing says they are the same", () => {
    const unknown = { ...payment, payeeKey: null };
    expect(sortedTheSameWay(unknown, unknown)).toBe(false);
  });
});

describe("correctionSchema", () => {
  const body = { type: "ignore", categoryId: null, holdingId: null, remember: false, otherIds: [] };
  it("accepts what money out can be, and nothing else", () => {
    expect(correctionSchema.safeParse(body).success).toBe(true);
    for (const type of ["pending", "salary_credit", "additional_credit"]) {
      expect(correctionSchema.safeParse({ ...body, type }).success).toBe(false);
    }
  });
});
