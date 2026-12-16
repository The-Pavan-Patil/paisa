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
    for (const m of ["select", "eq", "gte", "lte", "maybeSingle"]) q[m] = () => q;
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
  stubs.tables.profiles = { employer_name: null, default_salary_paise: null };
  stubs.tables.categories = [{ id: "cat-1", name: "Shopping" }];
  stubs.tables.monthly_salary = [{ month: "2026-12-01", amount_paise: 8_500_000 }];
});

describe("POST /api/import/upload", () => {
  // Without these the salary row would be staged as a plain credit, and salary would count twice.
  it.each(["profiles", "monthly_salary", "categories"])("stores nothing when %s cannot be read", async (table) => {
    stubs.failing.add(table);
    const { status, json } = await upload(buildHdfcWorkbook({ ...december, txns: DECEMBER }));
    expect(status).toBe(500);
    expect(json.error).toEqual({ code: "lookup_failed", message: "connection lost" });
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
    });
    expect(args.p_rows).toHaveLength(15);
    expect(args.p_rows.filter((r: { resolution_type: string }) => r.resolution_type === "salary_credit")).toHaveLength(1);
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

  it("reports a database error in the envelope", async () => {
    stubs.rpc.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    const { status, json } = await upload(buildHdfcWorkbook({ ...december, txns: DECEMBER }));
    expect(status).toBe(500);
    expect(json.error).toMatchObject({ code: "stage_failed", message: "connection lost" });
  });
});
