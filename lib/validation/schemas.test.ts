import { describe, expect, it } from "vitest";
import {
  addCreditInputSchema,
  addExpenseInputSchema,
  monthKeySchema,
  upsertSalaryInputSchema,
} from "./schemas";

describe("monthKeySchema", () => {
  it("accepts YYYY-MM", () => {
    expect(monthKeySchema.safeParse("2026-05").success).toBe(true);
  });

  it("rejects invalid months", () => {
    expect(monthKeySchema.safeParse("2026-13").success).toBe(false);
    expect(monthKeySchema.safeParse("26-05").success).toBe(false);
    expect(monthKeySchema.safeParse("2026-00").success).toBe(false);
  });

  it("only accepts years 2000 to 2100", () => {
    expect(monthKeySchema.safeParse("1999-12").success).toBe(false);
    expect(monthKeySchema.safeParse("0000-01").success).toBe(false);
    expect(monthKeySchema.safeParse("9999-12").success).toBe(false);
    expect(monthKeySchema.safeParse("2101-01").success).toBe(false);
    expect(monthKeySchema.safeParse("2000-01").success).toBe(true);
    expect(monthKeySchema.safeParse("2100-12").success).toBe(true);
  });
});

describe("ledger input schemas (audit H4)", () => {
  const validMonth = "2026-05";

  describe("upsertSalaryInputSchema", () => {
    it("accepts a positive amount", () => {
      expect(upsertSalaryInputSchema.safeParse({ month: validMonth, rupees: 50000 }).success).toBe(true);
    });
    it("rejects zero and negative amounts", () => {
      expect(upsertSalaryInputSchema.safeParse({ month: validMonth, rupees: 0 }).success).toBe(false);
      expect(upsertSalaryInputSchema.safeParse({ month: validMonth, rupees: -1 }).success).toBe(false);
    });
    it("rejects non-finite amounts", () => {
      expect(upsertSalaryInputSchema.safeParse({ month: validMonth, rupees: Number.NaN }).success).toBe(false);
      expect(upsertSalaryInputSchema.safeParse({ month: validMonth, rupees: Number.POSITIVE_INFINITY }).success).toBe(false);
    });
  });

  describe("addCreditInputSchema", () => {
    it("trims and accepts non-empty descriptions", () => {
      const r = addCreditInputSchema.safeParse({ month: validMonth, rupees: 1000, description: "  rent refund  " });
      expect(r.success).toBe(true);
      if (r.success) expect(r.data.description).toBe("rent refund");
    });
    it("rejects empty descriptions", () => {
      expect(addCreditInputSchema.safeParse({ month: validMonth, rupees: 1000, description: "" }).success).toBe(false);
      expect(addCreditInputSchema.safeParse({ month: validMonth, rupees: 1000, description: "   " }).success).toBe(false);
    });
    it("rejects descriptions over 500 chars", () => {
      expect(
        addCreditInputSchema.safeParse({ month: validMonth, rupees: 1000, description: "x".repeat(501) }).success,
      ).toBe(false);
    });
  });

  describe("addExpenseInputSchema", () => {
    it("requires a uuid categoryId", () => {
      expect(
        addExpenseInputSchema.safeParse({
          month: validMonth,
          rupees: 200,
          merchant: "Coffee",
          categoryId: "not-a-uuid",
        }).success,
      ).toBe(false);
    });
    it("accepts a valid input", () => {
      expect(
        addExpenseInputSchema.safeParse({
          month: validMonth,
          rupees: 200,
          merchant: "Coffee",
          categoryId: "00000000-0000-0000-0000-000000000001",
        }).success,
      ).toBe(true);
    });
  });
});
