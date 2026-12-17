import { describe, expect, it, vi, beforeEach } from "vitest";

// AUDIT H5: server-action smoke tests. We mock the supabase server module and
// next/cache so the actions can be imported and called in the node test env.
// vi.hoisted lets us share spies between the mock factory and the assertions.

const stubs = vi.hoisted(() => {
  const insert = vi.fn().mockResolvedValue({ data: null, error: null });
  const upsert = vi.fn().mockResolvedValue({ data: null, error: null });
  const from = vi.fn(() => ({ insert, upsert }));
  const supabase = {
    from,
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "u1" } } }) },
  };
  return { insert, upsert, from, supabase, closeMonth: vi.fn() };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue(stubs.supabase),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/domain/month", () => ({ closeMonth: stubs.closeMonth }));

import {
  addCredit,
  addExpense,
  submitCloseMonthForm,
  submitCreditForm,
  submitExpenseForm,
  submitSalaryForm,
  upsertSalary,
} from "./ledger";

beforeEach(() => {
  stubs.insert.mockClear();
  stubs.upsert.mockClear();
  stubs.from.mockClear();
});

describe("ledger server actions: input validation (audit H4 + H5)", () => {
  describe("upsertSalary", () => {
    it("rejects invalid month before touching the DB", async () => {
      await expect(upsertSalary("not-a-month", 50000)).rejects.toThrow();
      expect(stubs.from).not.toHaveBeenCalled();
    });

    it("rejects zero amount", async () => {
      await expect(upsertSalary("2026-05", 0)).rejects.toThrow();
      expect(stubs.from).not.toHaveBeenCalled();
    });

    it("rejects negative amount", async () => {
      await expect(upsertSalary("2026-05", -1)).rejects.toThrow();
    });

    it("rejects NaN", async () => {
      await expect(upsertSalary("2026-05", Number.NaN)).rejects.toThrow();
    });

    it("calls supabase.upsert for valid input", async () => {
      await upsertSalary("2026-05", 50000);
      expect(stubs.from).toHaveBeenCalledWith("monthly_salary");
      expect(stubs.upsert).toHaveBeenCalledTimes(1);
    });
  });

  describe("addCredit", () => {
    it("rejects empty description", async () => {
      await expect(addCredit("2026-05", 1000, "")).rejects.toThrow();
      expect(stubs.from).not.toHaveBeenCalled();
    });

    it("rejects whitespace-only description", async () => {
      await expect(addCredit("2026-05", 1000, "   ")).rejects.toThrow();
    });

    it("calls supabase.insert for valid input", async () => {
      await addCredit("2026-05", 1000, "Refund");
      expect(stubs.from).toHaveBeenCalledWith("additional_credit_entries");
      expect(stubs.insert).toHaveBeenCalledTimes(1);
    });
  });

  describe("addExpense", () => {
    it("rejects non-uuid categoryId", async () => {
      await expect(addExpense("2026-05", 200, "Coffee", "not-a-uuid")).rejects.toThrow();
      expect(stubs.from).not.toHaveBeenCalled();
    });

    it("accepts a uuid categoryId", async () => {
      await addExpense("2026-05", 200, "Coffee", "00000000-0000-0000-0000-000000000001");
      expect(stubs.from).toHaveBeenCalledWith("expense_entries");
    });
  });
});

describe("ledger server actions: database errors", () => {
  const writes: [string, () => Promise<void>, "insert" | "upsert"][] = [
    ["upsertSalary", () => upsertSalary("2026-10", 50000), "upsert"],
    ["addCredit", () => addCredit("2026-10", 1000, "Refund"), "insert"],
    ["addExpense", () => addExpense("2026-10", 200, "Coffee", "00000000-0000-0000-0000-000000000001"), "insert"],
  ];

  for (const [name, write, method] of writes) {
    it(`${name} says which month is closed`, async () => {
      stubs[method].mockResolvedValueOnce({ data: null, error: { message: "month_closed:2026-10" } });
      await expect(write()).rejects.toThrow("October 2026 is closed. Reopen it to make changes.");
    });

    it(`${name} passes on any other database error`, async () => {
      stubs[method].mockResolvedValueOnce({ data: null, error: { message: "connection lost" } });
      await expect(write()).rejects.toThrow("connection lost");
    });
  }
});

// A production build hides the text of a thrown error, so the forms return it instead.
describe("ledger forms", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries({ month: "2026-10", rupees: "500", ...fields })) data.set(key, value);
    return data;
  };
  const closed = { data: null, error: { message: "month_closed:2026-10" } };
  const message = "October 2026 is closed. Reopen it to make changes.";

  it.each([
    ["salary", submitSalaryForm, {}, "upsert"],
    ["credit", submitCreditForm, { description: "Refund" }, "insert"],
    ["expense", submitExpenseForm, { merchant: "Coffee", categoryId: "00000000-0000-0000-0000-000000000001" }, "insert"],
  ] as const)("%s returns the closed month's message, and nothing after a good save", async (_name, submit, fields, method) => {
    stubs[method].mockResolvedValueOnce(closed);
    expect(await submit({ error: null }, form(fields))).toEqual({ error: message });
    expect(await submit({ error: message }, form(fields))).toEqual({ error: null });
  });

  it("close month names the later closed month that stops it", async () => {
    stubs.closeMonth.mockRejectedValueOnce(new Error("month_closed:2026-11"));
    expect(await submitCloseMonthForm({ error: null }, form({}))).toEqual({
      error: "November 2026 is closed. Reopen it to make changes.",
    });
  });
});
