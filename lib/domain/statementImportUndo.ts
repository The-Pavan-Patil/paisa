import { closedMonthFromError } from "@/lib/domain/monthLock";
import type { DbClient } from "@/types/supabase";

/** `removed` counts ledger entries. Any status other than `done` means nothing was changed. */
export type UndoOutcome =
  | { status: "done"; removed: number }
  | { status: "nothing_to_undo" }
  | { status: "too_late" }
  | { status: "month_closed"; months: string[] };

export function undoOutcomeFrom(result: {
  data: UndoOutcome | null;
  error: { message: string } | null;
}): UndoOutcome {
  if (result.data) return result.data;
  // The month was closed between the function's own check and the write. The trigger refused it.
  const closed = closedMonthFromError(result.error);
  if (closed) return { status: "month_closed", months: [closed] };
  throw new Error(result.error?.message ?? "Undo failed");
}

/** Takes back everything an upload saved and returns its rows to review, in one transaction. */
export async function undoStatementImportBatch(supabase: DbClient, batchId: string): Promise<UndoOutcome> {
  return undoOutcomeFrom(await supabase.rpc("undo_statement_import_batch", { p_batch_id: batchId }));
}
