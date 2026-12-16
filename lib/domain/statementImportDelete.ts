import { undoOutcomeFrom, type UndoOutcome } from "@/lib/domain/statementImportUndo";
import type { DbClient } from "@/types/supabase";

/** Takes back everything an upload saved, then removes the upload itself, in one transaction. */
export async function deleteStatementImportBatch(supabase: DbClient, batchId: string): Promise<UndoOutcome> {
  return undoOutcomeFrom(await supabase.rpc("delete_statement_import_batch", { p_batch_id: batchId }));
}
