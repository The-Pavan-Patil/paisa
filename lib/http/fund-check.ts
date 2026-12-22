import type { NextResponse } from "next/server";
import { apiError, badRequest } from "@/lib/http/error";
import { latestPrice } from "@/lib/integrations/mfapi";
import { formatDay } from "@/lib/month";

const MAX_AGE_DAYS = 30;

export const priceServiceDown = () =>
  apiError("Fund prices are not available right now. Try again in a few minutes.", 502, { code: "price_service_down" });

const isCurrent = (price: { date: string } | null) =>
  price !== null && (Date.now() - Date.parse(`${price.date}T00:00:00Z`)) / 86_400_000 < MAX_AGE_DAYS + 1;

/** Why a fund cannot be added, or null when it still has prices. The search also lists closed funds. */
export async function fundProblem(fund: { name: string; schemeCode: string }): Promise<NextResponse | null> {
  try {
    if (isCurrent(await latestPrice(fund.schemeCode))) return null;
    const price = await latestPrice(fund.schemeCode, { fresh: true });
    if (isCurrent(price)) return null;
    const last = price ? `Its last price was on ${formatDay(price.date, true)}.` : "It has no price.";
    return badRequest(`${fund.name} looks closed. ${last}`, { code: "fund_closed" });
  } catch {
    return priceServiceDown();
  }
}

/** Postgres' code for a unique violation. The only one `holdings` can raise is a fund the owner already holds. */
export const isFundTaken = (error: { code?: string }) => error.code === "23505";

export const fundTaken = () => apiError("You already have this fund.", 409, { code: "fund_exists" });
