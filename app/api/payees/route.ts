import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequest, notFound, serverError, unauthorized } from "@/lib/http/error";
import { createClient } from "@/lib/supabase/server";
import type { DbClient } from "@/types/supabase";

/** A payee's key is free text, so it travels in the body and not in the address. */
const payeeSchema = z.object({ direction: z.enum(["credit", "debit"]), payeeKey: z.string().min(1) });
const modeSchema = payeeSchema.extend({ mode: z.enum(["always", "ask"]) });

/** The signed-in owner's request, or the response to send instead. */
async function readRequest<T>(
  req: Request,
  schema: z.ZodType<T>,
): Promise<{ supabase: DbClient; body: T } | { response: Response }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { response: unauthorized() };

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return { response: badRequest("Invalid payee", { code: "invalid_body", details: parsed.error.flatten() }) };
  }
  return { supabase, body: parsed.data };
}

function answer(result: { data: { status: string } | null; error: { message: string } | null }, failed: string) {
  if (result.error || !result.data) return serverError(result.error?.message ?? failed, { code: "payee_failed" });
  if (result.data.status === "not_found") return notFound("This payee is no longer in the list. Reload the page.");
  revalidatePath("/settings");
  return NextResponse.json(result.data);
}

/** Sets a payee to "Always" or "Ask each time". For one that only the model sorted, its answer becomes the owner's choice. */
export async function PATCH(req: Request) {
  const request = await readRequest(req, modeSchema);
  if ("response" in request) return request.response;
  const { direction, payeeKey, mode } = request.body;
  return answer(
    await request.supabase.rpc("set_payee_mode", { p_direction: direction, p_payee_key: payeeKey, p_mode: mode }),
    "Could not change this payee",
  );
}

export async function DELETE(req: Request) {
  const request = await readRequest(req, payeeSchema);
  if ("response" in request) return request.response;
  const { direction, payeeKey } = request.body;
  return answer(
    await request.supabase.rpc("forget_payee", { p_direction: direction, p_payee_key: payeeKey }),
    "Could not remove this payee",
  );
}
