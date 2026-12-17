import { createClient } from "@/lib/supabase/server";
import { closeMonth } from "@/lib/domain/month";
import { monthKeySchema } from "@/lib/validation/schemas";
import { NextResponse } from "next/server";
import { apiError, badRequest, serverError, unauthorized } from "@/lib/http/error";
import { closedMonthFromError, closedMonthMessage } from "@/lib/domain/monthLock";

export async function POST(_req: Request, ctx: { params: Promise<{ month: string }> }) {
  const { month } = await ctx.params;
  const parsed = monthKeySchema.safeParse(month);
  if (!parsed.success) {
    return badRequest("Invalid month", { code: "invalid_month" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  try {
    const result = await closeMonth(supabase, { userId: user.id, month: parsed.data });
    return NextResponse.json(result);
  } catch (e) {
    const error = e instanceof Error ? e : new Error("Could not close the month");
    const closed = closedMonthFromError(error);
    return closed
      ? apiError(closedMonthMessage(closed), 409, { code: "month_closed", details: { months: [closed] } })
      : serverError(error.message, { code: "close_failed" });
  }
}
