import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { buildHdfcWorkbook, DECEMBER } from "@/lib/parsers/__tests__/hdfc-fixture";

const stubs = vi.hoisted(() => {
  const tables: Record<string, unknown> = {};
  const failing = new Set<string>();
  const rpc = vi.fn();
  // A query is whatever chain of filters the route uses, ending in an await.
  const query = (table: string) => {
    const result = failing.has(table) ? { data: null, error: { message: "connection lost" } } : { data: tables[table], error: null };
    const q: Record<string, unknown> = {
      then: (resolve: (r: unknown) => unknown) => Promise.resolve(result).then(resolve),
    };
    for (const m of ["select", "eq", "maybeSingle"]) q[m] = () => q;
    return q;
  };
  const supabase = {
    from: (table: string) => {
      if (!(table in tables)) throw new Error(`unexpected table ${table}`);
      return query(table);
    },
    rpc,
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "u1" } } }) },
  };
  return { tables, failing, rpc, supabase };
});

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn().mockResolvedValue(stubs.supabase) }));

import { POST } from "./route";

async function upload(body: Buffer, name = "statement.xls") {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(body)], name));
  const res = await POST(new Request("http://localhost/api/import/upload", { method: "POST", body: form }));
  return { status: res.status, json: await res.json() };
}

const december = { opening: 100000, from: "01/12/2026", to: "31/12/2026" };

beforeEach(() => {
  stubs.rpc.mockReset();
  stubs.failing.clear();
  stubs.tables.profiles = { full_name: null };
});

describe("POST /api/import/upload", () => {
  it("answers 413 in JSON for a file over 4 MB, and stores nothing", async () => {
    const { status, json } = await upload(Buffer.alloc(4 * 1024 * 1024 + 1));
    expect(status).toBe(413);
    expect(json.error).toEqual({ code: "file_too_large", message: "This file is over 4 MB. Export a shorter date range." });
    expect(stubs.rpc).not.toHaveBeenCalled();
  });

  it("does not refuse a file of exactly 4 MB for its size", async () => {
    const { status } = await upload(Buffer.alloc(4 * 1024 * 1024));
    expect(status).not.toBe(413);
  });

  // Without the owner's name, money between their own accounts would look like spending.
  it("stores nothing when the profile cannot be read", async () => {
    stubs.failing.add("profiles");
    const { status, json } = await upload(buildHdfcWorkbook({ ...december, txns: DECEMBER }));
    expect(status).toBe(500);
    expect(json.error).toEqual({ code: "lookup_failed", message: "Could not read your account. Try again." });
    expect(stubs.rpc).not.toHaveBeenCalled();
  });

  it("stages a good file once and reports what it found", async () => {
    stubs.rpc.mockResolvedValue({
      data: { batch_id: "b2", total: 15, new: 3, repeats: 12, waiting: [{ batch_id: "b1", rows: 12 }] },
      error: null,
    });
    const { status, json } = await upload(buildHdfcWorkbook({ ...december, txns: DECEMBER }));

    expect(status).toBe(200);
    expect(json).toEqual({
      batchId: "b2",
      from: "2026-12-01",
      to: "2026-12-31",
      total: 15,
      new: 3,
      repeats: 12,
      waiting: [{ batchId: "b1", rows: 12 }],
      check: { status: "ok" },
    });
    expect(stubs.rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = stubs.rpc.mock.calls[0]!;
    expect(fn).toBe("stage_statement_import");
    expect(args.p_batch).toEqual({
      source_filename: "statement.xls",
      statement_from: "2026-12-01",
      statement_to: "2026-12-31",
      opening_balance_paise: 10_000_000,
      closing_balance_paise: 15_869_475,
      statement_check: { status: "ok" },
      account_holder: null,
    });
    expect(args.p_rows).toHaveLength(15);
    expect(new Set(args.p_rows.map((r: { resolution_type: string }) => r.resolution_type))).toEqual(new Set(["pending"]));
  });

  it("knows the owner's other account by the name in the file, or in the profile", async () => {
    stubs.rpc.mockResolvedValue({ data: { batch_id: "b", total: 3, new: 3, repeats: 0, waiting: [] }, error: null });
    stubs.tables.profiles = { full_name: "C D Example" };
    const txns = ["A B EXAMPLE", "C D EXAMPLE", "A FRIEND"].map((name, i) => ({
      date: "04/12/26", text: `UPI-${name}-SOMEONE@EXAMPLE-EXMP0000001-40000${i}-PAY`, ref: `${i + 1}`, withdrawal: 10,
    }));
    await upload(buildHdfcWorkbook({ ...december, holder: "MR. A B EXAMPLE", txns }));
    const rows: { staging_meta: { own_account: boolean } }[] = stubs.rpc.mock.calls[0]![1].p_rows;
    expect(rows.map((r) => r.staging_meta.own_account)).toEqual([true, true, false]);
  });

  // It is kept so that it can be left out of what AI sorting sends.
  it("stores the account holder's name, or that the file has none", async () => {
    stubs.rpc.mockResolvedValue({ data: { batch_id: "b", total: 15, new: 15, repeats: 0, waiting: [] }, error: null });
    await upload(buildHdfcWorkbook({ ...december, holder: "MR. A B EXAMPLE", txns: DECEMBER }));
    await upload(buildHdfcWorkbook({ ...december, holder: "", txns: DECEMBER }));
    expect(stubs.rpc.mock.calls.map(([, args]) => args.p_batch.account_holder)).toEqual(["A B EXAMPLE", null]);
  });

  it("refuses an HDFC file with no transactions, and stores nothing", async () => {
    const { status, json } = await upload(buildHdfcWorkbook({ ...december, txns: [] }));
    expect(status).toBe(400);
    expect(json.error).toMatchObject({ code: "no_transactions", message: "No transactions found in this file." });
    expect(stubs.rpc).not.toHaveBeenCalled();
  });

  it("refuses a file from another bank, and stores nothing", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["SOME OTHER BANK"], ["Date", "Narration"]]), "Sheet1");
    const { status, json } = await upload(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
    expect(status).toBe(400);
    expect(json.error.code).toBe("unsupported_bank");
    expect(stubs.rpc).not.toHaveBeenCalled();
  });

  it("refuses a file with a date that does not exist, and stores nothing", async () => {
    const txns = [{ date: "12/18/26", text: "UPI-CORNER SHOP-SHOP@EXAMPLE-THINGS", ref: "1", withdrawal: 10 }];
    const { status, json } = await upload(buildHdfcWorkbook({ ...december, txns }));
    expect(status).toBe(400);
    expect(json.error).toEqual({
      code: "unreadable_dates",
      message: "This file has a date that Paisa could not read (2026-18-12). Nothing was stored.",
    });
    expect(stubs.rpc).not.toHaveBeenCalled();
  });

  it("refuses a damaged file with a clear message", async () => {
    const whole = buildHdfcWorkbook({ ...december, txns: DECEMBER });
    const { status, json } = await upload(whole.subarray(0, whole.length / 2));
    expect(status).toBe(400);
    expect(json.error.code).toBe("unreadable_file");
    expect(stubs.rpc).not.toHaveBeenCalled();
  });

  it("reports a database error in the envelope, without its message", async () => {
    stubs.rpc.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    const { status, json } = await upload(buildHdfcWorkbook({ ...december, txns: DECEMBER }));
    expect(status).toBe(500);
    expect(json.error).toMatchObject({ code: "stage_failed", message: "Could not store the statement. Try again." });
  });
});
