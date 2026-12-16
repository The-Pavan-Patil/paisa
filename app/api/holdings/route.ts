import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { holdingColumns, holdingInputSchema } from "@/lib/domain/holdings";
import { badRequest, serverError, unauthorized } from "@/lib/http/error";
import { fundProblem } from "@/lib/http/fund-check";
import { loadHoldings } from "@/lib/queries/holdings";
import { createClient } from "@/lib/supabase/server";

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  try {
    return NextResponse.json({ holdings: await loadHoldings(supabase, user.id) });
  } catch (e) {
    return serverError(e instanceof Error ? e.message : "Could not load holdings", { code: "lookup_failed" });
  }
}

export async function POST(req: Request) {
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

  if (parsed.data.type === "fund") {
    const problem = await fundProblem(parsed.data);
    if (problem) return problem;
  }

  const { data: holding, error } = await supabase
    .from("holdings")
    .insert({ user_id: user.id, ...holdingColumns(parsed.data) })
    .select("*")
    .single();
  if (error) {
    return serverError(error.message, { code: "save_failed" });
  }

  revalidatePath("/portfolio");
  return NextResponse.json({ holding });
}
