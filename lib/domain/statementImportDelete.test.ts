import { describe, expect, it, vi } from "vitest";
import { deleteStatementImportBatch } from "./statementImportDelete";

const client = (result: unknown) => ({ rpc: vi.fn().mockResolvedValue(result) });

describe("deleteStatementImportBatch", () => {
  it("passes on what the database did", async () => {
    const supabase = client({ data: { status: "too_late" }, error: null });
    expect(await deleteStatementImportBatch(supabase as never, "b1")).toEqual({ status: "too_late" });
    expect(supabase.rpc).toHaveBeenCalledWith("delete_statement_import_batch", { p_batch_id: "b1" });
  });

  it("throws a database error", async () => {
    const supabase = client({ data: null, error: { message: "connection lost" } });
    await expect(deleteStatementImportBatch(supabase as never, "b1")).rejects.toThrow("connection lost");
  });
});
