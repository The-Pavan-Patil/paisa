import { z } from "zod";
import { AMOUNT_TOO_LARGE, MAX_RUPEES } from "@/lib/validation/schemas";
import { formatPaise, paiseToRupees, rupeesToPaise } from "@/lib/money";
import type { Database, GoldPurity, HoldingType } from "@/types/database";

export type HoldingRow = Database["public"]["Tables"]["holdings"]["Row"];
type HoldingInsert = Database["public"]["Tables"]["holdings"]["Insert"];

/** Amounts are in rupees. What the owner already had is in the `opening` fields, up to and including `openingAsOf`. */
export type HoldingInput =
  | {
      type: "fund";
      name: string;
      schemeCode: string;
      sipAmount: number | null;
      sipDay: number | null;
      openingUnits: number | null;
      openingInvested: number | null;
      openingAsOf: string | null;
    }
  | {
      type: "fd";
      name: string;
      principal: number;
      ratePercent: number;
      startDate: string;
      maturityDate: string;
      interestPaidOut: boolean;
    }
  | {
      type: "gold";
      name: string;
      purity: GoldPurity;
      openingGrams: number | null;
      openingInvested: number | null;
      openingAsOf: string | null;
    }
  | { type: "other"; name: string; openingInvested: number | null; openingAsOf: string | null };

export const HOLDING_TYPE_LABELS: Record<HoldingType, string> = {
  fund: "Fund",
  fd: "FD",
  gold: "Gold",
  other: "Other",
};

const NO_AMOUNT = "Enter an amount above zero.";
const NO_RATE = "Enter the yearly rate in percent, for example 7.1.";
const NO_DATE = "Enter a date.";
const NO_SIP_DAY = "The SIP day is between 1 and 31.";

const number = (message: string) => z.number({ invalid_type_error: message, required_error: message }).finite(message);
const name = z.string().trim().min(1, "Enter a name.").max(200, "This name is too long.");
const amount = number(NO_AMOUNT).min(0.01, NO_AMOUNT).max(MAX_RUPEES, AMOUNT_TOO_LARGE);
const date = z.string({ invalid_type_error: NO_DATE, required_error: NO_DATE }).date(NO_DATE);
const openingQuantity = number("Enter a number.").min(0, "Enter a number above zero.").nullable();
const opening = { openingInvested: number(NO_AMOUNT).min(0, NO_AMOUNT).max(MAX_RUPEES, AMOUNT_TOO_LARGE).nullable(), openingAsOf: date.nullable() };

/** India is ahead of UTC, so its new day starts before this clock's. */
const isFuture = (day: string) => Date.parse(`${day}T00:00:00Z`) > Date.now() + 86_400_000;

export const holdingInputSchema: z.ZodType<HoldingInput> = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("fund"),
      name,
      schemeCode: z.string().regex(/^\d{1,10}$/, "Pick a fund from the list."),
      sipAmount: amount.nullable(),
      sipDay: number(NO_SIP_DAY).int(NO_SIP_DAY).min(1, NO_SIP_DAY).max(31, NO_SIP_DAY).nullable(),
      openingUnits: openingQuantity,
      ...opening,
    }),
    z.object({
      type: z.literal("fd"),
      name,
      principal: amount,
      ratePercent: number(NO_RATE).min(0.01, NO_RATE).max(20, NO_RATE),
      startDate: date,
      maturityDate: date,
      interestPaidOut: z.boolean(),
    }),
    z.object({
      type: z.literal("gold"),
      name,
      purity: z.enum(["24K", "22K", "18K"]),
      openingGrams: openingQuantity,
      ...opening,
    }),
    z.object({ type: z.literal("other"), name, ...opening }),
  ])
  .superRefine((h, ctx) => {
    const refuse = (message: string) => ctx.addIssue({ code: "custom", message });
    if (h.type === "fd") {
      if (h.maturityDate <= h.startDate) refuse("The FD must end after it starts.");
      return;
    }
    if (h.type === "fund" && (h.sipAmount === null) !== (h.sipDay === null)) {
      refuse("Enter both the SIP amount and its day, or neither.");
    }
    // Part of it would make the gain or the amount invested quietly wrong.
    const owned: [string, unknown][] = [
      ...(h.type === "fund" ? [["the units", h.openingUnits] as [string, unknown]] : []),
      ...(h.type === "gold" ? [["the grams", h.openingGrams] as [string, unknown]] : []),
      ["the amount invested", h.openingInvested],
      ["the date", h.openingAsOf],
    ];
    const given = owned.filter(([, value]) => value !== null).length;
    if (given > 0 && given < owned.length) {
      const labels = owned.map(([label]) => label);
      refuse(`For what you already own, enter ${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}.`);
    } else if (h.openingAsOf && isFuture(h.openingAsOf)) {
      refuse("This date is in the future.");
    }
  });

const paise = (rupees: number | null) => (rupees === null ? null : rupeesToPaise(rupees));

/** Every column the owner can set. What the input leaves out is cleared, so it also serves an edit. */
export function holdingColumns(h: HoldingInput) {
  return {
    type: h.type,
    name: h.name,
    scheme_code: h.type === "fund" ? h.schemeCode : null,
    sip_amount_paise: h.type === "fund" ? paise(h.sipAmount) : null,
    sip_day: h.type === "fund" ? h.sipDay : null,
    principal_paise: h.type === "fd" ? paise(h.principal) : null,
    rate_bps: h.type === "fd" ? Math.round(h.ratePercent * 100) : null,
    start_date: h.type === "fd" ? h.startDate : null,
    maturity_date: h.type === "fd" ? h.maturityDate : null,
    interest_paid_out: h.type === "fd" && h.interestPaidOut,
    purity: h.type === "gold" ? h.purity : null,
    opening_units: h.type === "fund" ? h.openingUnits : null,
    opening_grams: h.type === "gold" ? h.openingGrams : null,
    opening_invested_paise: h.type === "fd" ? null : paise(h.openingInvested),
    opening_as_of: h.type === "fd" ? null : h.openingAsOf,
  } satisfies Omit<HoldingInsert, "user_id">;
}

const rupees = (amount: number | null) => (amount === null ? null : paiseToRupees(amount));

/** A stored holding as the owner would enter it, to edit it or to change one value. */
export function holdingInput(h: HoldingRow): HoldingInput {
  const opening = { openingInvested: rupees(h.opening_invested_paise), openingAsOf: h.opening_as_of };
  switch (h.type) {
    case "fund":
      return {
        type: "fund",
        name: h.name,
        schemeCode: h.scheme_code ?? "",
        sipAmount: rupees(h.sip_amount_paise),
        sipDay: h.sip_day,
        openingUnits: h.opening_units,
        ...opening,
      };
    case "fd":
      return {
        type: "fd",
        name: h.name,
        principal: rupees(h.principal_paise) ?? 0,
        ratePercent: (h.rate_bps ?? 0) / 100,
        startDate: h.start_date ?? "",
        maturityDate: h.maturity_date ?? "",
        interestPaidOut: h.interest_paid_out,
      };
    case "gold":
      return { type: "gold", name: h.name, purity: h.purity ?? "24K", openingGrams: h.opening_grams, ...opening };
    case "other":
      return { type: "other", name: h.name, ...opening };
  }
}

/** The whole portfolio. Entries linked to a holding are already in its amount, so pass only the others. */
export function portfolioTotals(
  holdings: { investedPaise: number }[],
  unlinked: { amount_paise: number; current_value_paise: number | null }[],
): { principalPaise: number; currentPaise: number } {
  const held = holdings.reduce((sum, h) => sum + h.investedPaise, 0);
  return {
    principalPaise: unlinked.reduce((sum, e) => sum + e.amount_paise, held),
    currentPaise: unlinked.reduce((sum, e) => sum + (e.current_value_paise ?? e.amount_paise), held),
  };
}

/**
 * The money put in. An FD is its principal, so a linked debit adds nothing. For the rest, entries dated
 * on or before `opening_as_of` are already in the opening amount.
 */
export function investedPaise(h: HoldingRow, entries: { amountPaise: number; date: string }[]): number {
  if (h.type === "fd") return h.principal_paise ?? 0;
  const since = h.opening_as_of;
  return entries
    .filter((e) => since === null || e.date > since)
    .reduce((sum, e) => sum + e.amountPaise, h.opening_invested_paise ?? 0);
}

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** "₹5,000 on the 5th", or null when the holding has no SIP. */
export function sipText(h: Pick<HoldingRow, "sip_amount_paise" | "sip_day">): string | null {
  if (h.sip_amount_paise === null || h.sip_day === null) return null;
  return `${formatPaise(h.sip_amount_paise)} on the ${ordinal(h.sip_day)}`;
}
