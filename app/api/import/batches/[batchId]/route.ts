import { deleteStatementImportBatch } from "@/lib/domain/statementImportDelete";
import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Database } from "@/types/database";
import { apiError, badRequest, notFound, serverError, unauthorized } from "@/lib/http/error";
import { undoResponse } from "@/lib/http/undo-response";
import { loadClosedMonths } from "@/lib/domain/monthLock";
import { reviewGroup } from "@/lib/domain/importReview";
import { mergeChoice, stagingSortedBy } from "@/lib/domain/stagingMeta";
import { aiReady } from "@/lib/integrations/openrouter";
import { allRows } from "@/lib/queries/all-rows";
import { loadHoldingRows } from "@/lib/queries/holdings";
import { bankText, loadCategories, loadOwnNames, toSortable, unansweredPayees } from "@/lib/queries/importRows";
import { loadSortContext } from "@/lib/queries/sortContext";
import { readPayee } from "@/lib/sorting/payee";
import { payeeMode } from "@/lib/sorting/payeeMode";
import { beatsPayee, SORTED_BY, sortRows } from "@/lib/sorting/sortRows";

type ImportedTxns = Database["public"]["Tables"]["imported_transactions"];
type ImportedTxnUpdate = ImportedTxns["Update"];
type WaitingRow = Pick<
  ImportedTxns["Row"],
  | "id"
  | "staging_meta"
  | "narration_raw"
  | "description_raw"
  | "resolution_type"
  | "resolved_category_name"
  | "holding_id"
>;

const idSchema = z.string().uuid();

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
  /** Set only when the owner picked one. */
  mode: z.enum(["always", "ask"]).nullable(),
  /** The rule that sorted it, as the review showed it. */
  sorted_by: z.enum(SORTED_BY).nullable(),
});

const patchBodySchema = z.array(patchItemSchema).min(1);

/** The database's own words go to the log, never to the screen. */
const lookupFailed = (e: unknown) => {
  console.error("loading an upload failed:", e);
  return serverError("Could not load this upload. Try again.", { code: "lookup_failed" });
};

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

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
    const rows = await allRows((first, last) =>
      supabase
        .from("imported_transactions")
        .select("*")
        .eq("batch_id", parsed.data)
        .eq("user_id", user.id)
        .order("txn_date", { ascending: true })
        .order("id", { ascending: true })
        .range(first, last),
    );
    const waiting = rows.filter((r) => r.review_status === "pending").map(toSortable);

    const [categories, holdings, closedMonths, ownNames, context] = await Promise.all([
      loadCategories(supabase, user.id),
      loadHoldingRows(supabase, user.id),
      loadClosedMonths(supabase, user.id),
      loadOwnNames(supabase, user.id, batch.account_holder),
      loadSortContext(supabase, user.id, [...new Set(waiting.map((r) => r.date.slice(0, 7)))]),
    ]);

    const sortedById = sortRows(waiting, context);
    const newPayees = await unansweredPayees(supabase, user.id, waiting, sortedById, context, ownNames);
    const transactions = rows.map((row) => {
      const result = sortedById.get(row.id);
      // In the owner's own spelling. One they do not have is no category at all, so they are asked.
      const category = categories.find((c) => c.is_expense && result?.category && sameName(c.name, result.category));
      const sorted = result ? { ...result, category: category?.name ?? null } : null;
      const { direction } = row;
      const payeeKey = readPayee(bankText(row)).key;
      const picked = context.choices.find((c) => c.direction === direction && c.payeeKey === payeeKey)?.mode ?? null;
      // Under the owner's choice, and once a row is saved, the rule that sorted it is the stored one.
      const rule = result && result.by !== "owner" ? result.by : stagingSortedBy(row.staging_meta);
      return {
        ...row,
        sorted,
        payeeKey,
        /** How the payee is treated now. Null when remembering it would not change this row. */
        mode: payeeKey === null || beatsPayee(rule) ? null : payeeMode({ direction, payeeKey, picked }, context.ai),
        group: reviewGroup({ review_status: row.review_status, sorted }),
      };
    });

    const ai = { on: context.ai.on, ready: aiReady(), newPayees: newPayees.length };
    return NextResponse.json({ batch, transactions, categories, holdings, closedMonths, ai });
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
  let rowById: Map<string, WaitingRow>;
  try {
    // Not looked up by id: an upload can have more rows than fit in the address of a request.
    const rows = await allRows((first, last) =>
      supabase
        .from("imported_transactions")
        .select("id, staging_meta, narration_raw, description_raw, resolution_type, resolved_category_name, holding_id")
        .eq("batch_id", parsedId.data)
        .eq("user_id", user.id)
        .eq("review_status", "pending")
        .order("id", { ascending: true })
        .range(first, last),
    );
    rowById = new Map(rows.map((r) => [r.id, r]));
  } catch (e) {
    return lookupFailed(e);
  }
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
    const sameAnswer =
      row.resolution_type === item.resolved_type &&
      (row.resolved_category_name ?? null) === (category?.name ?? null) &&
      (row.holding_id ?? null) === holdingId;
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
          mode: item.mode,
          sortedBy: item.sorted_by,
          sameAnswer,
        }),
      },
    });
  }

  // One call, under the owner's lock: every row is stored, or none.
  const { data: updated, error } = await supabase.rpc("save_import_review", {
    p_batch_id: parsedId.data,
    p_patches: patches.map(({ id, patch }) => ({ id, ...patch })),
  });
  if (error || !updated) {
    // Saved by another tab a moment ago.
    const stale = error?.message.match(/row_not_editable:([0-9a-f,-]+)/)?.[1];
    if (stale) {
      return notEditable(stale.split(","));
    }
    console.error("save_import_review failed:", error?.message);
    return serverError("Could not save your answers. Try again.", { code: "tx_update_failed" });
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
