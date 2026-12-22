import { describe, expect, it } from "vitest";
import { computeMonthSummary } from "./monthSummary";

describe("computeMonthSummary", () => {
  it("remaining is the month's own leftover: salary + credits − investments − expenses", () => {
    const s = computeMonthSummary({
      salaryPaise: 100_000,
      additionalCreditsPaise: 10_000,
      investmentsPaise: 20_000,
      expensesPaise: 30_000,
    });
    expect(s.totalAvailablePaise).toBe(110_000);
    expect(s.remainingBalancePaise).toBe(60_000);
    expect(s.savingsRate).toBeCloseTo((110_000 - 30_000) / 110_000);
  });

  it("guards savings rate at 0 when no inflow", () => {
    const s = computeMonthSummary({
      salaryPaise: 0,
      additionalCreditsPaise: 0,
      investmentsPaise: 0,
      expensesPaise: 0,
    });
    expect(s.savingsRate).toBe(0);
  });

  it("lets an overspent month go below zero, not clamped", () => {
    const s = computeMonthSummary({
      salaryPaise: 10_000,
      additionalCreditsPaise: 0,
      investmentsPaise: 0,
      expensesPaise: 25_000,
    });
    expect(s.remainingBalancePaise).toBe(-15_000);
  });
});
