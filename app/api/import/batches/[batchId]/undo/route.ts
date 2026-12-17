import { createClient } from "@/lib/supabase/server";
import { undoStatementImportBatch } from "@/lib/domain/statementImportUndo";
import { z } from "zod";
import { badRequest, serverError, unauthorized } from "@/lib/http/error";
import { undoResponse } from "@/lib/http/undo-response";

const idSchema = z.string().uuid();

export async function POST(_req: Request, ctx: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await ctx.params;
  const parsedId = idSchema.safeParse(batchId);
  if (!parsedId.success) {
    return badRequest("Invalid batch id", { code: "invalid_id" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  try {
    return undoResponse(await undoStatementImportBatch(supabase, parsedId.data));
  } catch (e) {
    return serverError(e instanceof Error ? e.message : "Undo failed", { code: "undo_failed" });
  }
}
