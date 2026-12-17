import { deleteStatementImportBatch } from "@/lib/domain/statementImportDelete";
import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Database } from "@/types/database";
import { apiError, badRequest, notFound, serverError, unauthorized } from "@/lib/http/error";
import { undoResponse } from "@/lib/http/undo-response";
import { loadClosedMonths } from "@/lib/domain/monthLock";
import { reviewGroup } from "@/lib/domain/importReview";
import { mergeChoice, stagingChoice, stagingOwnAccount } from "@/lib/domain/stagingMeta";
import { loadSortContext } from "@/lib/queries/sortContext";
import { readPayee } from "@/lib/sorting/payee";
import { SORTED_BY, sortRows, type SortableRow } from "@/lib/sorting/sortRows";
import type { DbClient } from "@/types/supabase";

type ImportedTxn = Database["public"]["Tables"]["imported_transactions"]["Row"];
type ImportedTxnUpdate = Database["public"]["Tables"]["imported_transactions"]["Update"];

const idSchema = z.string().uuid();

const bankText = (row: Pick<ImportedTxn, "narration_raw" | "description_raw">) =>
  row.narration_raw ?? row.description_raw ?? "";

const patchItemSchema = z.object({
  id: z.string().uuid(),
  resolved_type: z.enum([
    "pending",
    "expense",
    "investment_debit",
    "salary_credit",
    "additional_credit",
    "own_transfer",
    "ignore",
  ]),
  resolved_category: z.string().nullable(),
  holding_id: z.string().uuid().nullable(),
  /** The owner decided this row. One that Paisa sorted is sorted again next time. */
  chosen: z.boolean(),
  remember: z.boolean(),
  /** The rule that sorted it, as the review showed it. */
  sorted_by: z.enum(SORTED_BY).nullable(),
});

const patchBodySchema = z.array(patchItemSchema).min(1);

const lookupFailed = (e: unknown) =>
  serverError(e instanceof Error ? e.message : "Could not load this upload", { code: "lookup_failed" });

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function loadCategories(supabase: DbClient, userId: string) {
  const { data, error } = await supabase
    .from("categories")
    .select("id, name, is_expense")
    .eq("user_id", userId)
    .order("name", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function loadHoldingRows(supabase: DbClient, userId: string) {
  const { data, error } = await supabase
    .from("holdings")
    .select("*")
    .eq("user_id", userId)
    .order("name", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

function toSortable(row: ImportedTxn): SortableRow {
  return {
    id: row.id,
    date: row.txn_date,
    direction: row.direction,
    amountPaise: row.amount_paise,
    narration: bankText(row),
    bankRef: row.bank_ref,
    // Uploads from before this was stored have the old parser's answer.
    ownAccount: stagingOwnAccount(row.staging_meta) ?? row.detected_type === "own_transfer",
    chosen: stagingChoice(row.staging_meta).chosen
      ? { type: row.resolution_type, category: row.resolved_category_name, holdingId: row.holding_id }
      : undefined,
  };
}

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

  if (bErr) {
    return lookupFailed(new Error(bErr.message));
  }
  if (!batch) {
    return notFound();
  }

  try {
    const { data, error } = await supabase
      .from("imported_transactions")
      .select("*")
      .eq("batch_id", parsed.data)
      .eq("user_id", user.id)
      .order("txn_date", { ascending: true });
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    const waiting = rows.filter((r) => r.review_status === "pending");

    const [categories, holdings, closedMonths, context] = await Promise.all([
      loadCategories(supabase, user.id),
      loadHoldingRows(supabase, user.id),
      loadClosedMonths(supabase, user.id),
      loadSortContext(supabase, user.id, [...new Set(waiting.map((r) => r.txn_date.slice(0, 7)))]),
    ]);

    const sortedById = sortRows(waiting.map(toSortable), context);
    const transactions = rows.map((row) => {
      const result = sortedById.get(row.id);
      // In the owner's own spelling. One they do not have is no category at all, so they are asked.
      const category = categories.find((c) => c.is_expense && result?.category && sameName(c.name, result.category));
      const sorted = result ? { ...result, category: category?.name ?? null } : null;
      return {
        ...row,
        sorted,
        payeeKey: readPayee(bankText(row)).key,
        group: reviewGroup({ review_status: row.review_status, sorted }),
      };
    });

    return NextResponse.json({ batch, transactions, categories, holdings, closedMonths });
  } catch (e) {
    return lookupFailed(e);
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
    .select("id, staging_meta, narration_raw, description_raw")
    .eq("batch_id", parsedId.data)
    .eq("user_id", user.id)
    .eq("review_status", "pending")
    .in("id", ids);
  if (rowsErr) {
    return lookupFailed(new Error(rowsErr.message));
  }
  const rowById = new Map((rows ?? []).map((r) => [r.id, r]));
  const notEditable = (missing: string[]) =>
    apiError("Some rows can no longer be changed. Reload and try again.", 409, {
      code: "row_not_editable",
      details: { ids: missing },
    });
  const missing = ids.filter((id) => !rowById.has(id));
  if (missing.length) {
    return notEditable(missing);
  }

  // The owner's categories and holdings. Also checked for the whole request before anything is written.
  let categories: { name: string; is_expense: boolean }[];
  let holdingIds: Set<string>;
  try {
    categories = await loadCategories(supabase, user.id);
    holdingIds = new Set((await loadHoldingRows(supabase, user.id)).map((h) => h.id));
  } catch (e) {
    return lookupFailed(e);
  }

  const patches: { id: string; patch: ImportedTxnUpdate }[] = [];
  for (const item of parsed.data) {
    const row = rowById.get(item.id)!;
    const wanted = item.resolved_type === "expense" ? item.resolved_category : null;
    const category = wanted === null ? null : categories.find((c) => c.is_expense && sameName(c.name, wanted));
    if (category === undefined) {
      return badRequest(`You do not have a category called "${wanted}".`, {
        code: "unknown_category",
        details: { ids: [item.id] },
      });
    }
    const holdingId = item.resolved_type === "investment_debit" ? item.holding_id : null;
    if (holdingId !== null && !holdingIds.has(holdingId)) {
      return badRequest("This holding is no longer there. Reload and choose another.", {
        code: "unknown_holding",
        details: { ids: [item.id] },
      });
    }
    patches.push({
      id: item.id,
      patch: {
        resolution_type: item.resolved_type,
        resolved_category_name: category?.name ?? null,
        holding_id: holdingId,
        payee_key: readPayee(bankText(row)).key,
        staging_meta: mergeChoice(row.staging_meta, {
          chosen: item.chosen,
          remember: item.remember && item.resolved_type !== "salary_credit",
          sortedBy: item.sorted_by,
        }),
      },
    });
  }

  const updated: unknown[] = [];
  for (const { id, patch } of patches) {
    const { data: up, error } = await supabase
      .from("imported_transactions")
      .update(patch)
      .eq("id", id)
      .eq("batch_id", parsedId.data)
      .eq("user_id", user.id)
      .eq("review_status", "pending")
      .select("*")
      .maybeSingle();

    if (error) {
      return serverError(error.message, { code: "tx_update_failed" });
    }
    if (!up) {
      return notEditable([id]); // saved by another tab a moment ago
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
