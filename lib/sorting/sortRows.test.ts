import { describe, expect, it } from "vitest";
import type { AiContext, AnswerKind, PayeeMode } from "./payeeMode";
import type { Sip } from "./sip";
import { beatsPayee, sortRows, type SortableRow, type SortContext, type Sorted } from "./sortRows";

const NONE: SortContext = {
  employerName: null,
  salaryPaiseByMonth: {},
  savedSalaries: [],
  defaultSalaryPaise: null,
  sips: [],
  savedSips: [],
  choices: [],
  ai: { on: false, answers: [] },
};
const SET: SortContext = { ...NONE, employerName: "Example Employer", salaryPaiseByMonth: { "2026-12": 8_200_000 } };

let n = 0;
const row = (direction: "credit" | "debit", narration: string, rupees: number, over: Partial<SortableRow> = {}): SortableRow => ({
  id: `r${++n}`,
  date: "2026-12-05",
  direction,
  amountPaise: rupees * 100,
  narration,
  bankRef: null,
  ownAccount: false,
  ...over,
});
const debit = (narration: string, rupees = 500, over: Partial<SortableRow> = {}) => row("debit", narration, rupees, over);
const credit = (narration: string, rupees = 500, over: Partial<SortableRow> = {}) => row("credit", narration, rupees, over);
const pay = (rupees: number, over: Partial<SortableRow> = {}) =>
  credit("NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL-EXMPN1", rupees, over);
const sort = (rows: SortableRow[], ctx: Partial<SortContext> = {}): Sorted[] => {
  const sorted = sortRows(rows, { ...NONE, ...ctx });
  return rows.map((r) => sorted.get(r.id)!);
};

const SWIGGY = "UPI-SWIGGY LIMITED-SWIGGY@EXAMPLE-EXMP0000001-400005-PAY";
const MANDATE = "ACH D- T0001-ABC123";
const FRIEND = "UPI-A FRIEND-F@EXAMPLE-EXMP0000001-400005-X";
const answer = (kind: AnswerKind, category: string | null = null, payeeKey = "A FRIEND"): AiContext => ({
  on: true, answers: [{ payeeKey, kind, category }],
});
const friend = (mode: PayeeMode | null, over: Partial<SortContext["choices"][number]> = {}): SortContext["choices"][number] => ({
  direction: "debit", payeeKey: "A FRIEND", type: "expense", category: "Travel", holdingId: null, mode, ...over,
});
const PENDING: Sorted = { type: "pending", category: null, holdingId: null, sure: false, reason: null, flag: null, by: null };
const fund = (over: Partial<Sip> = {}): Sip => ({
  holdingId: "h1", name: "Example Flexi", amountPaise: 500_000, day: 5, payeeKey: null, ...over,
});

describe("sortRows", () => {
  it("says which rule sorted a row", () => {
    const by = (rows: SortableRow[], ctx: Partial<SortContext> = {}) => sort(rows, ctx).map((s) => s.by);
    const choices: SortContext["choices"] = [
      { direction: "debit", payeeKey: "SWIGGY LIMITED", type: "expense", category: "Travel", holdingId: null, mode: "always" },
    ];
    const ref = { bankRef: "400006" };
    expect(by([debit(SWIGGY, 500, { chosen: { type: "expense", category: "Food", holdingId: null } })])).toEqual(["owner"]);
    expect(by([debit(SWIGGY, 500, { ownAccount: true })])).toEqual(["own_transfer"]);
    expect(by([debit(SWIGGY, 500, ref), credit("REV", 500, ref)])).toEqual(["reversal", "reversal"]);
    expect(by([pay(82000)], SET)).toEqual(["salary"]);
    expect(by([debit(MANDATE, 5000)], { sips: [fund()] })).toEqual(["sip"]);
    expect(by([debit(SWIGGY)], { choices })).toEqual(["payee"]);
    expect(by([debit(SWIGGY)])).toEqual(["known_name"]);
    expect(by([debit(FRIEND)], { ai: answer("category", "Food") })).toEqual(["ai"]);
    expect(by([debit(FRIEND)])).toEqual([null]);
  });

  it("trusts some rules more than a remembered payee", () => {
    for (const by of ["own_transfer", "reversal", "salary", "sip"] as const) expect(beatsPayee(by)).toBe(true);
    for (const by of ["owner", "payee", "known_name", "ai", null] as const) expect(beatsPayee(by)).toBe(false);
  });

  it("leaves out money between the owner's accounts, whatever else it looks like", () => {
    const own = pay(82000, { ownAccount: true });
    expect(sort([own], SET)).toEqual([
      { ...PENDING, type: "own_transfer", sure: true, reason: "Between your own accounts", by: "own_transfer" },
    ]);
  });

  describe("reversed payments", () => {
    const reversed = { ...PENDING, type: "ignore", sure: true, reason: "Reversed on 12 Dec", by: "reversal" };

    it("are both left out", () => {
      const rows = [
        debit(SWIGGY, 500, { date: "2026-12-08", bankRef: "400006" }),
        credit("REV-400006", 500, { date: "2026-12-12", bankRef: "400006" }),
      ];
      expect(sort(rows)).toEqual([reversed, reversed]);
    });

    it.each<[string, Partial<SortableRow>, Partial<SortableRow>]>([
      ["no reference", {}, {}],
      ["different references", { bankRef: "400006" }, { bankRef: "400007" }],
      ["different amounts", { bankRef: "400006" }, { bankRef: "400006", amountPaise: 49_900 }],
      ["dates more than 5 days apart", { bankRef: "400006", date: "2026-12-05" }, { bankRef: "400006", date: "2026-12-11" }],
    ])("need more than %s", (_name, a, b) => {
      expect(sort([debit("A SHOP", 500, a), credit("A SHOP", 500, b)])).toEqual([PENDING, PENDING]);
    });

    it("are not guessed when two charges share the refund's reference", () => {
      const same = { bankRef: "400006" };
      expect(sort([debit("A SHOP", 500, same), debit("A SHOP", 500, same), credit("A SHOP", 500, same)])).toEqual([
        PENDING, PENDING, PENDING,
      ]);
    });

    it("wait for the owner when the charge is not in this upload", () => {
      expect(sort([credit("POS 1234 BOOK SHOP", 500, { bankRef: "400006" })])).toEqual([PENDING]);
    });
  });

  describe("salary", () => {
    const salary = { ...PENDING, type: "salary_credit", by: "salary" };

    it("confirms the amount already set", () => {
      expect(sort([pay(82000)], SET)).toEqual([
        { ...salary, sure: true, reason: "Matches your salary", flag: "confirms_salary" },
      ]);
    });

    it("sets a month that has none", () => {
      expect(sort([pay(85000)], { ...SET, salaryPaiseByMonth: {} })).toEqual([
        { ...salary, sure: true, reason: "Sets your salary for December 2026" },
      ]);
    });

    it("asks when another amount is set", () => {
      expect(sort([pay(85000)], SET)).toEqual([
        { ...salary, reason: "Your salary is ₹82,000. This is ₹85,000." },
      ]);
    });

    it("takes the row equal to the set salary, then the largest, and calls the rest extra credit", () => {
      const extra = { ...salary, sure: true, reason: "Extra credit. Another payment is your December 2026 salary." };
      const rows = [pay(90000), pay(82000), pay(1200, { date: "2026-12-20" })];
      expect(sort(rows, SET).map((s) => s.reason)).toEqual([extra.reason, "Matches your salary", extra.reason]);
      expect(sort([pay(4500), pay(85000)], { ...SET, salaryPaiseByMonth: {} })).toEqual([
        extra,
        { ...salary, sure: true, reason: "Sets your salary for December 2026" },
      ]);
    });

    describe("when an earlier upload already has the month's salary", () => {
      const extra = { ...salary, sure: true, reason: "Extra credit. Another payment is your December 2026 salary." };
      const saved = (rupees: number, setIt = false, month = "2026-12") => ({ month, amountPaise: rupees * 100, setIt });

      it("calls the same amount, or a smaller one, extra credit", () => {
        expect(sort([pay(82000)], { ...SET, savedSalaries: [saved(82000)] })).toEqual([extra]);
        expect(sort([pay(82000)], { ...SET, savedSalaries: [saved(82000, true)] })).toEqual([extra]);
        expect(sort([pay(3000)], { ...SET, savedSalaries: [saved(82000, true)] })).toEqual([extra]);
      });

      it("asks about a larger one, and calls the rest extra credit", () => {
        const ctx = { ...SET, salaryPaiseByMonth: { "2026-12": 300_000 }, savedSalaries: [saved(3000, true)] };
        expect(sort([pay(3000), pay(82000)], ctx)).toEqual([
          extra,
          { ...salary, reason: "Your salary is ₹3,000. This is ₹82,000." },
        ]);
      });

      it("still confirms the owner's own figure over a smaller or larger saved row", () => {
        const confirmed = { ...salary, sure: true, reason: "Matches your salary", flag: "confirms_salary" };
        expect(sort([pay(82000)], { ...SET, savedSalaries: [saved(3000)] })).toEqual([confirmed]);
        expect(sort([pay(82000)], { ...SET, savedSalaries: [saved(90000)] })).toEqual([confirmed]);
      });

      it("looks at that month only, and at its largest saved row", () => {
        expect(sort([pay(82000)], { ...SET, savedSalaries: [saved(82000, false, "2026-11")] })[0]!.flag).toBe("confirms_salary");
        expect(sort([pay(3500)], { ...SET, savedSalaries: [saved(3000), saved(82000)] })).toEqual([extra]);
      });
    });

    it("treats each month on its own", () => {
      const rows = [pay(82000, { date: "2026-11-30" }), pay(82000)];
      expect(sort(rows, SET).map((s) => s.reason)).toEqual(["Sets your salary for November 2026", "Matches your salary"]);
    });

    it.each<[string, SortableRow, Partial<SortContext>, boolean]>([
      ["the employer's name", pay(100), SET, true],
      ["the employer's name as part of a word", credit("NEFT CR-X-EXAMPLE EMPLOYERS UNION-PAY", 100), SET, false],
      ["the word salary", credit("NEFT CR-X-SOMEONE-Salary_Nov", 100), {}, true],
      ["salary inside another word", credit("UPI-SALARYMAN CAFE-REFUND", 100), {}, false],
      ["the month's exact amount", credit("NEFT CR-X-SOMEONE", 82000), SET, true],
      ["nearly the month's amount", credit("NEFT CR-X-SOMEONE", 81999), SET, false],
      ["the default amount, with none set", credit("NEFT CR-X-SOMEONE", 90000), { defaultSalaryPaise: 9_000_000 }, true],
      ["the default amount, with another set", credit("NEFT CR-X-SOMEONE", 90000), { ...SET, defaultSalaryPaise: 9_000_000 }, false],
      ["a debit", debit("UPI-SALARY ADVANCE BACK", 82000), SET, false],
      ["a blank employer name", credit("NEFT CR-X-SOMEONE", 100), { employerName: " " }, false],
    ])("looks at %s", (_name, r, ctx, expected) => {
      expect(sort([r], ctx)[0]!.type === "salary_credit").toBe(expected);
    });
  });

  describe("SIPs", () => {
    const investment = { ...PENDING, type: "investment_debit", holdingId: "h1", by: "sip" };

    it("are sure once the payee is known", () => {
      expect(sort([debit(MANDATE, 5000)], { sips: [fund({ payeeKey: "ACH T0001" })] })).toEqual([
        { ...investment, sure: true, reason: "Matches your Example Flexi SIP" },
      ]);
    });

    it("need one confirmation the first time", () => {
      expect(sort([debit(MANDATE, 5000)], { sips: [fund()] })).toEqual([
        { ...investment, reason: "Looks like your Example Flexi SIP. Confirm it once." },
      ]);
    });

    it("point out a changed amount", () => {
      expect(sort([debit(MANDATE, 6000)], { sips: [fund({ payeeKey: "ACH T0001" })] })).toEqual([
        { ...investment, reason: "Your Example Flexi SIP is ₹5,000. This is ₹6,000.", flag: "sip_amount_changed" },
      ]);
    });

    it("do not pick one of several", () => {
      expect(sort([debit(MANDATE, 5000)], { sips: [fund(), fund({ holdingId: "h2", name: "Other" })] })).toEqual([
        { ...investment, holdingId: null, reason: "Could be any of 2 SIPs of ₹5,000" },
      ]);
    });

    it("use the debits already saved", () => {
      const savedSips = [{ holdingId: "h1", date: "2026-12-04" }];
      expect(sort([debit(MANDATE, 5000)], { sips: [fund()], savedSips })).toEqual([PENDING]);
    });

    it("never match a credit, or a debit that came back", () => {
      const ref = { bankRef: "400006" };
      const rows = [debit(MANDATE, 5000, ref), credit("ACH RETURN", 5000, ref), debit(MANDATE, 5000, { date: "2026-12-07" })];
      expect(sort(rows, { sips: [fund()] }).map((s) => s.type)).toEqual(["ignore", "ignore", "investment_debit"]);
      expect(sort([credit("ACH C- FUND HOUSE", 5000)], { sips: [fund()] })).toEqual([PENDING]);
    });
  });

  describe("remembered payees", () => {
    const choice = (over: Partial<SortContext["choices"][number]>): SortContext["choices"][number] => ({
      direction: "debit", payeeKey: "SWIGGY LIMITED", type: "expense", category: "Shopping", holdingId: null, mode: "always", ...over,
    });

    it("beat the well-known names", () => {
      expect(sort([debit(SWIGGY)], { choices: [choice({})] })).toEqual([
        { ...PENDING, type: "expense", category: "Shopping", sure: true, reason: "You chose this before", by: "payee" },
      ]);
    });

    it("lose to a SIP", () => {
      const choices = [choice({ payeeKey: "ACH T0001" })];
      expect(sort([debit(MANDATE, 5000)], { choices, sips: [fund({ payeeKey: "ACH T0001" })] })[0]).toMatchObject({
        type: "investment_debit",
        holdingId: "h1",
      });
    });

    it("fill in an investment's holding, but are not sure of it", () => {
      const choices = [choice({ payeeKey: "ACH T0001", type: "investment_debit", category: null, holdingId: "h9" })];
      expect(sort([debit(MANDATE, 5000)], { choices })).toEqual([
        { ...PENDING, type: "investment_debit", holdingId: "h9", reason: "You chose this before", by: "payee" },
      ]);
    });

    it("count for one direction only", () => {
      expect(sort([credit(SWIGGY)], { choices: [choice({})] })).toEqual([PENDING]);
      const refund = choice({ direction: "credit", type: "additional_credit", category: null });
      expect(sort([credit(SWIGGY)], { choices: [refund] })[0]).toMatchObject({ type: "additional_credit", sure: true });
    });

    it("never match a payee without a key", () => {
      expect(sort([debit("400010")], { choices: [choice({ payeeKey: "" })] })).toEqual([PENDING]);
    });
  });

  describe("payees to ask about each time", () => {
    const last = { ...PENDING, type: "expense", category: "Travel", sure: false, by: "payee", reason: "Last time: Travel" };

    it("are never applied by themselves", () => {
      expect(sort([debit(FRIEND)], { choices: [friend("ask")], ai: answer("category", "Food") })).toEqual([last]);
      expect(sort([debit(FRIEND)], { choices: [friend(null)], ai: answer("cannot_tell") })).toEqual([last]);
    });

    it("show what they were last time, also without a category", () => {
      const choices = [friend("ask", { type: "investment_debit", category: null, holdingId: "h9" })];
      expect(sort([debit(FRIEND)], { choices })).toEqual([
        { ...PENDING, type: "investment_debit", holdingId: "h9", by: "payee", reason: "Last time: Investment" },
      ]);
    });

    it("become sure once the model recognises them, unless the owner picked", () => {
      expect(sort([debit(FRIEND)], { choices: [friend(null)], ai: answer("category", "Food") })[0]).toMatchObject({
        category: "Travel", by: "payee", sure: true,
      });
    });
  });

  describe("the model's answers", () => {
    it("apply a category, and nothing else it says", () => {
      expect(sort([debit(FRIEND)], { ai: answer("category", "Food") })).toEqual([
        { ...PENDING, type: "expense", category: "Food", sure: true, by: "ai", reason: "Sorted by AI" },
      ]);
      for (const kind of ["investment", "own_transfer", "cannot_tell", "removed"] as const) {
        expect(sort([debit(FRIEND)], { ai: answer(kind) })).toEqual([PENDING]);
      }
      expect(sort([credit(FRIEND)], { ai: answer("category", "Food") })).toEqual([PENDING]);
    });

    it("come after the owner's choice for the payee", () => {
      const choices = [friend("always")];
      expect(sort([debit(FRIEND)], { choices, ai: answer("category", "Food") })[0]).toMatchObject({
        category: "Travel", by: "payee", sure: true,
      });
    });

    it("come after own transfers, SIPs and well-known names", () => {
      const own = debit(FRIEND, 500, { ownAccount: true });
      expect(sort([own], { ai: answer("category", "Food") })[0]).toMatchObject({ by: "own_transfer" });
      const sip = { sips: [fund({ payeeKey: "ACH T0001" })], ai: answer("category", "Food", "ACH T0001") };
      expect(sort([debit(MANDATE, 5000)], sip)[0]).toMatchObject({ by: "sip", holdingId: "h1" });
      expect(sort([debit(SWIGGY)], { ai: answer("category", "Travel", "SWIGGY LIMITED") })[0]).toMatchObject({
        by: "known_name", category: "Food",
      });
    });
  });

  describe("well-known names", () => {
    it("sort a debit", () => {
      expect(sort([debit(SWIGGY), debit("UPI-ZERODHA BROKING-Z@EXAMPLE-EXMP0000001-400005-PAY")])).toEqual([
        { ...PENDING, type: "expense", category: "Food", sure: true, reason: "Known name: Swiggy", by: "known_name" },
        { ...PENDING, type: "investment_debit", reason: "Known name: Zerodha", by: "known_name" },
      ]);
    });

    it("do not sort a credit", () => {
      expect(sort([credit(SWIGGY), credit("UPI-ZERODHA BROKING-Z@EXAMPLE-EXMP0000001-400005-PAY")])).toEqual([
        PENDING, PENDING,
      ]);
    });
  });

  it("guesses nothing about anyone else", () => {
    expect(sort([debit("UPI-R KUMAR-RK@EXAMPLE-EXMP0000001-400005-UBER"), credit("IMPS-1-A FRIEND-BANK-DINNER")])).toEqual([
      PENDING, PENDING,
    ]);
  });

  describe("a row the owner decided", () => {
    const yours = { ...PENDING, sure: true, reason: "Your choice", by: "owner" };
    const chosen = (type: "expense" | "investment_debit" | "ignore" | "salary_credit", over: object = {}) => ({
      chosen: { type, category: null, holdingId: null, ...over },
    });

    it("keeps that choice, whatever the rules say", () => {
      const rows = [
        debit(SWIGGY, 500, chosen("expense", { category: "Travel" })),
        pay(82000, chosen("ignore")),
        debit(MANDATE, 5000, { ...chosen("investment_debit", { holdingId: "h2" }), ownAccount: true }),
      ];
      expect(sort(rows, { ...SET, sips: [fund()] })).toEqual([
        { ...yours, type: "expense", category: "Travel" },
        { ...yours, type: "ignore" },
        { ...yours, type: "investment_debit", holdingId: "h2" },
      ]);
    });

    it("uses up its SIP's date, so another debit is not taken for it", () => {
      const rows = [debit(MANDATE, 5000, chosen("investment_debit", { holdingId: "h1" })), debit("ACH D- T0002-XYZ", 5000)];
      expect(sort(rows, { sips: [fund()] })[1]).toEqual(PENDING);
    });

    it("leaves its SIP's date free when it was not that SIP", () => {
      const rows = [debit(MANDATE, 5000, chosen("expense", { category: "Food" })), debit(MANDATE, 5000)];
      expect(sort(rows, { sips: [fund()] })[1]).toMatchObject({ type: "investment_debit", holdingId: "h1" });
    });

    it("still pairs with its refund when it was left out, but not when it counts as an expense", () => {
      const pair = (type: "ignore" | "expense") => [
        debit(SWIGGY, 500, { bankRef: "400006", ...chosen(type, { category: "Food" }) }),
        credit("REV-400006", 500, { bankRef: "400006" }),
      ];
      expect(sort(pair("ignore"))[1]).toMatchObject({ type: "ignore", sure: true });
      expect(sort(pair("expense"))[1]).toEqual(PENDING);
    });

    it("counts as the month's salary for the other credits", () => {
      const rows = [credit("NEFT CR-A COMPANY", 90000, chosen("salary_credit")), credit("SALARY ARREARS", 5000)];
      const [first, second] = sort(rows);
      expect(first).toEqual({ ...yours, type: "salary_credit" });
      expect(second).toMatchObject({ reason: "Extra credit. Another payment is your December 2026 salary." });
    });
  });
});
