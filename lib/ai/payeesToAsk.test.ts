import { describe, expect, it } from "vitest";
import { sortRows, type SortableRow, type SortContext } from "@/lib/sorting/sortRows";
import { payeesToAsk } from "./payeesToAsk";

const OWN = ["MR TEST USER"];
const CTX: SortContext = {
  employerName: null, salaryPaiseByMonth: {}, savedSalaries: [], defaultSalaryPaise: null, sips: [], savedSips: [], choices: [],
  ai: { on: true, answers: [] },
};
const upi = (name: string) => `UPI-${name}-P@EXAMPLE-EXMP0000001-400005-X`;

let n = 0;
const row = (narration: string, over: Partial<SortableRow> = {}): SortableRow => ({
  id: `r${++n}`, date: "2026-12-05", direction: "debit", amountPaise: 50_000, narration, bankRef: null, ownAccount: false, ...over,
});
const ask = (rows: SortableRow[], ctx: Partial<SortContext> = {}) => {
  const context = { ...CTX, ...ctx };
  return payeesToAsk(rows, sortRows(rows, context), context, OWN);
};
const keys = (...args: Parameters<typeof ask>) => ask(...args).map((p) => p.payeeKey);
const choice = (over: Partial<SortContext["choices"][number]>): SortContext["choices"][number] => ({
  direction: "debit", payeeKey: "A FRIEND", type: "expense", category: "Travel", holdingId: null, mode: null, ...over,
});

describe("payeesToAsk", () => {
  it("asks once about a payee, however many payments there are", () => {
    expect(ask([row(upi("CORNER SHOP")), row(upi("CORNER SHOP"), { date: "2026-12-09" })])).toEqual([
      {
        payeeKey: "CORNER SHOP",
        label: "Corner Shop",
        facts: expect.objectContaining({ other_party: "CORNER SHOP", payments_like_this_in_statement: 2, day_of_month: 9 }),
      },
    ]);
  });

  it("names a card payment and a mandate without the bank's code for them", () => {
    const rows = [row("POS 400000XXXXXX1234 PUNE CORNER BAKERY"), row("ACH D- EXAMPLE AMC-ABC1234567")];
    expect(ask(rows).map((p) => [p.payeeKey, p.label])).toEqual([
      ["POS PUNE CORNER BAKERY", "Pune Corner Bakery"],
      ["ACH EXAMPLE AMC", "Example Amc"],
    ]);
  });

  it.each(["category", "investment", "own_transfer", "cannot_tell", "removed"] as const)("does not ask again after '%s'", (kind) => {
    expect(keys([row(upi("A FRIEND"))], { ai: { on: true, answers: [{ payeeKey: "A FRIEND", kind, category: null }] } })).toEqual([]);
  });

  it("does not ask about a payee whose mode the owner picked", () => {
    for (const mode of ["ask", "always"] as const) {
      expect(keys([row(upi("A FRIEND"))], { choices: [choice({ mode })] })).toEqual([]);
    }
    expect(keys([row(upi("A FRIEND"))], { choices: [choice({ mode: "ask", direction: "credit" })] })).toEqual(["A FRIEND"]);
  });

  it("does not ask about what the rules know", () => {
    const sips = [{ holdingId: "h1", name: "Example Flexi", amountPaise: 500_000, day: 5, payeeKey: null }];
    const rows = [
      row(upi("SWIGGY LIMITED")),
      row(upi("A FRIEND"), { direction: "credit" }),
      row(upi("OTHER BANK"), { ownAccount: true }),
      row(upi("FUND HOUSE"), { amountPaise: 500_000 }),
      row(upi("BOUNCED"), { bankRef: "1" }),
      row(upi("BOUNCED"), { bankRef: "1", direction: "credit" }),
      row("400010"),
    ];
    expect(keys(rows, { sips })).toEqual([]);
  });

  it("does not ask about an own transfer the owner then chose as something else", () => {
    const chosen = { type: "expense" as const, category: "Food", holdingId: null };
    expect(keys([row(upi("OTHER BANK"), { ownAccount: true, chosen })])).toEqual([]);
  });

  it("asks about payees the owner sorted, after those without a guess", () => {
    const chosen = { type: "expense" as const, category: "Food", holdingId: null };
    const rows = [row(upi("A FRIEND")), row(upi("CHOSEN NOW"), { chosen }), row(upi("NEW PLACE"))];
    expect(keys(rows, { choices: [choice({})] })).toEqual(["NEW PLACE", "A FRIEND", "CHOSEN NOW"]);
  });

  it("asks nothing while AI sorting is off, or when nothing safe is left to send", () => {
    expect(keys([row(upi("A FRIEND"))], { ai: { on: false, answers: [] } })).toEqual([]);
    expect(keys([row(upi("TEST USER"))])).toEqual([]);
  });
});
