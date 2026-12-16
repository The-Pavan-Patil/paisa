import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";
import { badRequest, notFound, serverError, unauthorized } from "@/lib/http/error";
import { createClient } from "@/lib/supabase/server";

const idSchema = z.string().uuid();

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) {
    return badRequest("Invalid payee id", { code: "invalid_id" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  const { data, error } = await supabase.rpc("delete_payee_choice", { p_id: id.data });
  if (error || !data) {
    return serverError(error?.message ?? "Remove failed", { code: "delete_failed" });
  }
  if (data.status === "not_found") {
    return notFound("This payee is no longer remembered. Reload the page.");
  }
  revalidatePath("/settings");
  return NextResponse.json(data);
}
