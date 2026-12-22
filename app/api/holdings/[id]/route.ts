import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";
import { holdingColumns, holdingInputSchema } from "@/lib/domain/holdings";
import { apiError, badRequest, notFound, serverError, unauthorized } from "@/lib/http/error";
import { fundProblem, fundTaken, isFundTaken } from "@/lib/http/fund-check";
import { createClient } from "@/lib/supabase/server";

type Context = { params: Promise<{ id: string }> };

const idSchema = z.string().uuid();
const gone = () => notFound("This holding is no longer there. Reload and try again.");

export async function PATCH(req: Request, ctx: Context) {
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) {
    return badRequest("Invalid holding id", { code: "invalid_id" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  const parsed = holdingInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message ?? "Invalid holding", { code: "invalid_body" });
  }
  const input = parsed.data;

  const { data: current, error: currentError } = await supabase
    .from("holdings")
    .select("type, scheme_code")
    .eq("id", id.data)
    .eq("user_id", user.id)
    .maybeSingle();
  if (currentError) {
    console.error("loading a holding failed:", currentError.message);
    return serverError("Could not load this holding. Try again.", { code: "lookup_failed" });
  }
  if (!current) {
    return gone();
  }
  if (input.type !== current.type) {
    return badRequest("A holding's type cannot change. Add a new holding instead.", { code: "type_fixed" });
  }

  const otherFund = input.type === "fund" && input.schemeCode !== current.scheme_code;
  if (otherFund) {
    const problem = await fundProblem(input);
    if (problem) return problem;
  }

  // The payee was learned for this fund's SIP. A stopped SIP, or another fund, has to be confirmed again.
  const forgetPayee = otherFund || (input.type === "fund" && input.sipAmount === null);
  const { data: holding, error } = await supabase
    .from("holdings")
    .update({
      ...holdingColumns(input),
      ...(forgetPayee ? { sip_payee_key: null } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id.data)
    .eq("user_id", user.id)
    .select("*")
    .maybeSingle();
  if (error) {
    if (isFundTaken(error)) return fundTaken();
    console.error("saving a holding failed:", error.message);
    return serverError("Could not save the holding. Try again.", { code: "save_failed" });
  }
  if (!holding) {
    return gone();
  }

  revalidatePath("/portfolio");
  return NextResponse.json({ holding });
}

export async function DELETE(_req: Request, ctx: Context) {
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) {
    return badRequest("Invalid holding id", { code: "invalid_id" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  const { data, error } = await supabase.rpc("delete_holding", { p_id: id.data });
  if (error || !data) {
    console.error("deleting a holding failed:", error?.message);
    return serverError("Could not delete the holding. Try again.", { code: "delete_failed" });
  }
  switch (data.status) {
    case "not_found":
      return gone();
    case "in_use": {
      const payments = `${data.entries} saved payment${data.entries === 1 ? "" : "s"}`;
      return apiError(`This holding has ${payments}, so it cannot be deleted.`, 409, { code: "in_use" });
    }
    case "deleted":
      revalidatePath("/portfolio");
      return NextResponse.json(data);
  }
}
