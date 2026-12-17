import { NextResponse } from "next/server";
import { z } from "zod";
import { closedMonthFromError, closedMonthMessage } from "@/lib/domain/monthLock";
import { correctionSchema, type SavedPayment } from "@/lib/domain/savedPayments";
import { apiError, badRequest, notFound, serverError, unauthorized } from "@/lib/http/error";
import { revalidateImportPages } from "@/lib/http/revalidate";
import { loadSameWay, loadSavedPayment } from "@/lib/queries/savedPayments";
import { createClient } from "@/lib/supabase/server";
import type { DbClient } from "@/types/supabase";

type Context = { params: Promise<{ id: string }> };

const idSchema = z.string().uuid();

const gone = () => notFound("This payment is no longer saved. Reload the page.");
const closed = (months: string[]) =>
  apiError(months.map(closedMonthMessage).join(" "), 409, { code: "month_closed", details: { months } });
const lookupFailed = (e: unknown) =>
  serverError(e instanceof Error ? e.message : "Could not load this payment", { code: "lookup_failed" });

/** The signed-in owner's payment, or the response to send instead. */
async function findPayment(
  ctx: Context,
): Promise<{ supabase: DbClient; userId: string; payment: SavedPayment } | { response: Response }> {
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) return { response: badRequest("Invalid payment id", { code: "invalid_id" }) };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { response: unauthorized() };

  try {
    const payment = await loadSavedPayment(supabase, user.id, id.data);
    return payment ? { supabase, userId: user.id, payment } : { response: gone() };
  } catch (e) {
    return { response: lookupFailed(e) };
  }
}

/** Which other payments a correction could change with this one. */
export async function GET(_req: Request, ctx: Context) {
  const found = await findPayment(ctx);
  if ("response" in found) return found.response;
  try {
    return NextResponse.json({ others: await loadSameWay(found.supabase, found.userId, found.payment) });
  } catch (e) {
    return lookupFailed(e);
  }
}

export async function POST(req: Request, ctx: Context) {
  const found = await findPayment(ctx);
  if ("response" in found) return found.response;
  const { supabase, userId, payment } = found;

  const parsed = correctionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return badRequest("Invalid correction", { code: "invalid_body", details: parsed.error.flatten() });
  }
  const { type, categoryId, holdingId, mode, otherIds } = parsed.data;
  const remember = parsed.data.remember && payment.mode !== null;

  // Only payments that are still sorted as they were when the owner agreed to change them.
  let others: string[] = [];
  if (otherIds.length) {
    try {
      others = (await loadSameWay(supabase, userId, payment)).ids.filter((id) => otherIds.includes(id));
    } catch (e) {
      return lookupFailed(e);
    }
  }

  const { data, error } = await supabase.rpc("correct_saved_payments", {
    p_id: payment.id,
    p_other_ids: others,
    p_type: type,
    p_category_id: categoryId,
    p_holding_id: holdingId,
    p_payee_key: payment.payeeKey,
    p_remember: remember,
    p_mode: remember ? mode : null,
  });
  if (error || !data) {
    // The month was closed between the function's own check and the write. The trigger refused it.
    const month = closedMonthFromError(error);
    return month ? closed([month]) : serverError(error?.message ?? "Correction failed", { code: "correction_failed" });
  }

  switch (data.status) {
    case "not_found":
      return gone();
    case "month_closed":
      return closed(data.months);
    case "category_needed":
      return badRequest("Choose a category.", { code: data.status });
    case "holding_needed":
      return badRequest("Choose a holding.", { code: data.status });
    case "corrected":
      revalidateImportPages();
      return NextResponse.json({
        changed: data.changed,
        closedOthers: data.closed_others,
        remembered: data.remembered,
      });
  }
}
