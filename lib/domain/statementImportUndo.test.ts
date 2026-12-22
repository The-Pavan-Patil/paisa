import { describe, expect, it, vi } from "vitest";
import { undoStatementImportBatch } from "./statementImportUndo";

const client = (result: unknown) => ({ rpc: vi.fn().mockResolvedValue(result) });

describe("undoStatementImportBatch", () => {
  it("passes on what the database did", async () => {
    const supabase = client({ data: { status: "done", removed: 4 }, error: null });
    expect(await undoStatementImportBatch(supabase as never, "b1")).toEqual({ status: "done", removed: 4 });
    expect(supabase.rpc).toHaveBeenCalledWith("undo_statement_import_batch", { p_batch_id: "b1" });
  });

  it("throws any other database error", async () => {
    const supabase = client({ data: null, error: { message: "connection lost" } });
    await expect(undoStatementImportBatch(supabase as never, "b1")).rejects.toThrow("connection lost");
  });
});
