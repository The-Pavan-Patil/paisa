import { describe, expect, it } from "vitest";
import {
  holdingColumns,
  holdingInput,
  holdingInputSchema,
  investedPaise,
  portfolioTotals,
  sipText,
  type HoldingInput,
  type HoldingRow,
} from "./holdings";

const FUND: HoldingInput = {
  type: "fund",
  name: "Example Flexi Fund",
  schemeCode: "100001",
  sipAmount: 5000,
  sipDay: 5,
  openingUnits: null,
  openingInvested: null,
  openingAsOf: null,
};
const FD: HoldingInput = {
  type: "fd",
  name: "Example FD",
  principal: 50000,
  ratePercent: 7.1,
  startDate: "2026-12-01",
  maturityDate: "2027-12-01",
  interestPaidOut: false,
};
const GOLD: HoldingInput = {
  type: "gold", name: "Example gold", purity: "22K", openingGrams: 10.5, openingInvested: 60000, openingAsOf: "2026-11-30",
};
const OTHER: HoldingInput = { type: "other", name: "PPF", openingInvested: null, openingAsOf: null };

const problem = (input: object) => {
  const parsed = holdingInputSchema.safeParse(input);
  return parsed.success ? null : parsed.error.issues[0]!.message;
};
const row = (over: Partial<HoldingRow>): HoldingRow => ({
  id: "h1", user_id: "u1", type: "fund", name: "Example", scheme_code: "100001", sip_amount_paise: null, sip_day: null,
  sip_payee_key: null, principal_paise: null, rate_bps: null, start_date: null, maturity_date: null,
  interest_paid_out: false, purity: null, opening_units: null, opening_grams: null, opening_invested_paise: null,
  opening_as_of: null, created_at: "", updated_at: "", ...over,
});

describe("holdingInputSchema", () => {
  it.each([FUND, FD, GOLD, OTHER])("accepts a full $type", (input) => {
    expect(holdingInputSchema.parse(input)).toEqual(input);
  });

  it.each<[string, object, string]>([
    ["a blank name", { ...OTHER, name: "  " }, "Enter a name."],
    ["a fund that was not picked", { ...FUND, schemeCode: "" }, "Pick a fund from the list."],
    ["half a SIP", { ...FUND, sipDay: null }, "Enter both the SIP amount and its day, or neither."],
    ["a SIP day no month has", { ...FUND, sipDay: 32 }, "The SIP day is between 1 and 31."],
    ["a SIP of nothing", { ...FUND, sipAmount: 0 }, "Enter an amount above zero."],
    ["a blank amount", { ...FD, principal: null }, "Enter an amount above zero."],
    ["less than a paisa", { ...FD, principal: 0.001 }, "Enter an amount above zero."],
    ["an FD that ends before it starts", { ...FD, maturityDate: "2026-12-01" }, "The FD must end after it starts."],
    ["a rate that is not a rate", { ...FD, ratePercent: 710 }, "Enter the yearly rate in percent, for example 7.1."],
    ["a date that does not exist", { ...FD, startDate: "2026-02-30" }, "Enter a date."],
    ["units without what they cost", { ...FUND, openingUnits: 10, openingAsOf: "2026-11-30" }, "For what you already own, enter the units, the amount invested and the date."],
    ["grams without a date", { ...GOLD, openingAsOf: null }, "For what you already own, enter the grams, the amount invested and the date."],
    ["an opening amount without a date", { ...OTHER, openingInvested: 100 }, "For what you already own, enter the amount invested and the date."],
    ["an FD of more than 100 crore", { ...FD, principal: 1_000_000_001 }, "Amount is too large"],
    ["a SIP of more than 100 crore", { ...FUND, sipAmount: 2e9 }, "Amount is too large"],
    ["an opening amount of more than 100 crore", { ...OTHER, openingInvested: 2e9, openingAsOf: "2026-11-30" }, "Amount is too large"],
    ["what you own on a date to come", { ...OTHER, openingInvested: 100, openingAsOf: "2999-01-01" }, "This date is in the future."],
  ])("refuses %s", (_name, input, message) => {
    expect(problem(input)).toBe(message);
  });
});

describe("holdingInputSchema amount bound", () => {
  it("accepts exactly 100 crore", () => {
    expect(problem({ ...FD, principal: 1_000_000_000 })).toBeNull();
  });
});

describe("holdingColumns", () => {
  it("stores money in paise and the rate in hundredths of a percent", () => {
    expect(holdingColumns(FD)).toMatchObject({ type: "fd", principal_paise: 5_000_000, rate_bps: 710, scheme_code: null });
    expect(holdingColumns(FUND)).toMatchObject({ scheme_code: "100001", sip_amount_paise: 500_000, sip_day: 5 });
    expect(holdingColumns(GOLD)).toMatchObject({ purity: "22K", opening_grams: 10.5, opening_invested_paise: 6_000_000 });
  });

  it("clears what was left out, so an edit can stop a SIP", () => {
    expect(holdingColumns({ ...FUND, sipAmount: null, sipDay: null })).toMatchObject({
      sip_amount_paise: null,
      sip_day: null,
      opening_units: null,
    });
  });
});

describe("holdingInput", () => {
  it.each([
    FUND,
    { ...FUND, sipAmount: null, sipDay: null, openingUnits: 12.345, openingInvested: 1000.5, openingAsOf: "2026-11-30" },
    FD,
    GOLD,
    OTHER,
  ] satisfies HoldingInput[])("gives back what was entered (case %#)", (input) => {
    expect(holdingInput(row(holdingColumns(input)))).toEqual(input);
  });
});

describe("portfolioTotals", () => {
  it("counts holdings and unlinked entries once each, at the current value where there is one", () => {
    const unlinked = [
      { amount_paise: 100_000, current_value_paise: 120_000 },
      { amount_paise: 50_000, current_value_paise: null },
    ];
    expect(portfolioTotals([{ investedPaise: 1_000_000 }, { investedPaise: 5_000_000 }], unlinked)).toEqual({
      principalPaise: 6_150_000,
      currentPaise: 6_170_000,
    });
    expect(portfolioTotals([], [])).toEqual({ principalPaise: 0, currentPaise: 0 });
  });
});

describe("investedPaise", () => {
  const entries = [
    { amountPaise: 500_000, date: "2026-11-30" },
    { amountPaise: 500_000, date: "2026-12-05" },
  ];

  it("adds only what came after the opening amount", () => {
    expect(investedPaise(row({ opening_invested_paise: 10_000_000, opening_as_of: "2026-11-30" }), entries)).toBe(10_500_000);
  });

  it("adds every entry when there is no opening amount", () => {
    expect(investedPaise(row({}), entries)).toBe(1_000_000);
    expect(investedPaise(row({ type: "other" }), [])).toBe(0);
  });

  it("keeps an FD at its principal, whatever is linked to it", () => {
    const fd = row({ type: "fd", principal_paise: 5_000_000 });
    expect(investedPaise(fd, [{ amountPaise: 5_000_000, date: "2026-12-01" }])).toBe(5_000_000);
  });
});

describe("sipText", () => {
  it("names the amount and the day", () => {
    expect(sipText(row({ sip_amount_paise: 500_000, sip_day: 5 }))).toBe("₹5,000 on the 5th");
    expect([1, 2, 3, 11, 12, 13, 21, 22, 23, 31].map((sip_day) => sipText(row({ sip_amount_paise: 100, sip_day })))).toEqual(
      ["1st", "2nd", "3rd", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st"].map((day) => `₹1 on the ${day}`),
    );
    expect(sipText(row({}))).toBeNull();
  });
});
