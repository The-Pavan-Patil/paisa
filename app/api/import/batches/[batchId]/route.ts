import { deleteStatementImportBatch } from "@/lib/domain/statementImportDelete";
import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Database } from "@/types/database";
import { apiError, badRequest, notFound, serverError, unauthorized } from "@/lib/http/error";
import { undoResponse } from "@/lib/http/undo-response";
import { loadClosedMonths } from "@/lib/domain/monthLock";
import { mergeFundName } from "@/lib/domain/stagingMeta";

type ImportedTxnUpdate = Database["public"]["Tables"]["imported_transactions"]["Update"];

const idSchema = z.string().uuid();

const patchItemSchema = z.object({
  id: z.string().uuid(),
  resolved_type: z
    .enum([
      "pending",
      "credit",
      "expense",
      "investment",
      "ignore",
      "salary_credit",
      "additional_credit",
      "investment_debit",
      "own_transfer",
    ])
    .optional(),
  resolved_category: z.string().nullable().optional(),
  fund_name: z.string().nullable().optional(),
});

const patchBodySchema = z.array(patchItemSchema).min(1);

export async function GET(_req: Request, ctx: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await ctx.params;
  const parsed = idSchema.safeParse(batchId);
  if (!parsed.success) {
    return badRequest("Invalid batch id", { code: "invalid_id" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  const { data: batch, error: bErr } = await supabase
    .from("import_batches")
    .select("*")
    .eq("id", parsed.data)
    .eq("user_id", user.id)
    .maybeSingle();

  if (bErr || !batch) {
    return notFound();
  }

  const { data: txs, error: tErr } = await supabase
    .from("imported_transactions")
    .select("*")
    .eq("batch_id", parsed.data)
    .eq("user_id", user.id)
    .order("txn_date", { ascending: true });

  if (tErr) {
    return serverError(tErr.message, { code: "tx_query_failed" });
  }

  const { data: categories } = await supabase
    .from("categories")
    .select("id, name, is_expense")
    .eq("user_id", user.id)
    .order("name", { ascending: true });

  try {
    const closedMonths = await loadClosedMonths(supabase, user.id);
    return NextResponse.json({ batch, transactions: txs ?? [], categories: categories ?? [], closedMonths });
  } catch (e) {
    return serverError(e instanceof Error ? e.message : "Could not load closed months", { code: "locks_query_failed" });
  }
}

export async function PATCH(req: Request, ctx: { params: Promise<{ batchId: string }> }) {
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

  const { data: batch } = await supabase
    .from("import_batches")
    .select("id")
    .eq("id", parsedId.data)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!batch) {
    return notFound();
  }

  const body = await req.json().catch(() => null);
  const parsed = patchBodySchema.safeParse(body);
  if (!parsed.success) {
    return badRequest("Invalid patch body", {
      code: "invalid_body",
      details: parsed.error.flatten(),
    });
  }

  // Only waiting rows can change. Checked for the whole request first, so it is all or nothing.
  const ids = parsed.data.map((item) => item.id);
  const { data: rows, error: rowsErr } = await supabase
    .from("imported_transactions")
    .select("id, staging_meta")
    .eq("batch_id", parsedId.data)
    .eq("user_id", user.id)
    .eq("review_status", "pending")
    .in("id", ids);
  if (rowsErr) {
    return serverError(rowsErr.message, { code: "tx_query_failed" });
  }
  const metaById = new Map((rows ?? []).map((r) => [r.id, r.staging_meta]));
  const notEditable = (missing: string[]) =>
    apiError("Some rows can no longer be changed. Reload and try again.", 409, {
      code: "row_not_editable",
      details: { ids: missing },
    });
  const missing = ids.filter((id) => !metaById.has(id));
  if (missing.length) {
    return notEditable(missing);
  }

  const updated: unknown[] = [];
  for (const item of parsed.data) {
    const patch: ImportedTxnUpdate = { staging_meta: mergeFundName(metaById.get(item.id), item.fund_name) };
    if (item.resolved_type !== undefined) patch.resolution_type = item.resolved_type;
    if (item.resolved_category !== undefined) patch.resolved_category_name = item.resolved_category;

    const { data: up, error } = await supabase
      .from("imported_transactions")
      .update(patch)
      .eq("id", item.id)
      .eq("batch_id", parsedId.data)
      .eq("user_id", user.id)
      .eq("review_status", "pending")
      .select("*")
      .maybeSingle();

    if (error) {
      return serverError(error.message, { code: "tx_update_failed" });
    }
    if (!up) {
      return notEditable([item.id]); // saved by another tab a moment ago
    }
    updated.push(up);
  }

  return NextResponse.json({ transactions: updated });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ batchId: string }> }) {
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
    return undoResponse(await deleteStatementImportBatch(supabase, parsedId.data));
  } catch (e) {
    return serverError(e instanceof Error ? e.message : "Delete failed", { code: "delete_failed" });
  }
}
