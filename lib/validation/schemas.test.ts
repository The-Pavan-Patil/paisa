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
    it("stores a blank description as null", () => {
      for (const description of ["", "   ", undefined]) {
        const r = addCreditInputSchema.safeParse({ month: validMonth, rupees: 1000, description });
        expect(r.success).toBe(true);
        if (r.success) expect(r.data.description).toBeNull();
      }
    });
    it("rejects descriptions over 500 chars", () => {
      expect(
        addCreditInputSchema.safeParse({ month: validMonth, rupees: 1000, description: "x".repeat(501) }).success,
      ).toBe(false);
    });
  });

  describe("amount upper bound", () => {
    it("accepts exactly 100 crore rupees and refuses more", () => {
      expect(upsertSalaryInputSchema.safeParse({ month: validMonth, rupees: 1_000_000_000 }).success).toBe(true);
      const r = upsertSalaryInputSchema.safeParse({ month: validMonth, rupees: 1_000_000_001 });
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.issues[0]?.message).toBe("Amount is too large");
      expect(upsertSalaryInputSchema.safeParse({ month: validMonth, rupees: 1e30 }).success).toBe(false);
    });
    it("applies to credits and expenses too", () => {
      expect(addCreditInputSchema.safeParse({ month: validMonth, rupees: 2e9, description: "x" }).success).toBe(false);
      expect(
        addExpenseInputSchema.safeParse({
          month: validMonth,
          rupees: 2e9,
          merchant: "",
          categoryId: "00000000-0000-0000-0000-000000000001",
        }).success,
      ).toBe(false);
    });
  });

  describe("addExpenseInputSchema", () => {
    it("stores a blank merchant as null", () => {
      for (const merchant of ["", "   ", undefined]) {
        const r = addExpenseInputSchema.safeParse({
          month: validMonth,
          rupees: 200,
          merchant,
          categoryId: "00000000-0000-0000-0000-000000000001",
        });
        expect(r.success).toBe(true);
        if (r.success) expect(r.data.merchant).toBeNull();
      }
    });
    it("trims a merchant and keeps the 500 character cap", () => {
      const base = { month: validMonth, rupees: 200, categoryId: "00000000-0000-0000-0000-000000000001" };
      const ok = addExpenseInputSchema.safeParse({ ...base, merchant: "  Coffee  " });
      expect(ok.success && ok.data.merchant).toBe("Coffee");
      expect(addExpenseInputSchema.safeParse({ ...base, merchant: "x".repeat(501) }).success).toBe(false);
    });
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
