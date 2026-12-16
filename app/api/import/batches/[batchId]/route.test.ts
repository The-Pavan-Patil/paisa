import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

// A tiny in-memory PostgREST: equality and `in` filters, select and update.
const stubs = vi.hoisted(() => {
  const tables: Record<string, Record<string, unknown>[]> = {};
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    let patch: Record<string, unknown> | null = null;
    const result = () => {
      if (patch) rows.forEach((r) => Object.assign(r, patch));
      return rows.map((r) => ({ ...r }));
    };
    const q = {
      select: () => q,
      order: () => q,
      update: (p: Record<string, unknown>) => ((patch = p), q),
      eq: (k: string, v: unknown) => ((rows = rows.filter((r) => r[k] === v)), q),
      in: (k: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[k]))), q),
      maybeSingle: async () => ({ data: result()[0] ?? null, error: null }),
      then: (resolve: (r: unknown) => unknown) => Promise.resolve({ data: result(), error: null }).then(resolve),
    };
    return q;
  };
  return {
    tables,
    supabase: { from, auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "u1" } } }) } },
  };
});

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn().mockResolvedValue(stubs.supabase) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { GET, PATCH } from "./route";

const BATCH = "00000000-0000-4000-8000-000000000001";
const WAITING = "00000000-0000-4000-8000-000000000002";
const SAVED = "00000000-0000-4000-8000-000000000003";
const ctx = { params: Promise.resolve({ batchId: BATCH }) };

const patch = async (body: unknown) => {
  const res = await PATCH(new Request("http://localhost/", { method: "PATCH", body: JSON.stringify(body) }), ctx);
  return { status: res.status, json: await res.json() };
};
const row = (id: string): Row => stubs.tables.imported_transactions!.find((r) => r.id === id)!;

beforeEach(() => {
  const tx = { batch_id: BATCH, user_id: "u1", staging_meta: {}, resolution_type: "expense", resolved_category_name: "Food" };
  stubs.tables.import_batches = [{ id: BATCH, user_id: "u1" }];
  stubs.tables.categories = [];
  stubs.tables.month_locks = [{ user_id: "u1", month: "2026-10-01" }];
  stubs.tables.imported_transactions = [
    { ...tx, id: WAITING, review_status: "pending" },
    { ...tx, id: SAVED, review_status: "imported" },
  ];
});

describe("GET /api/import/batches/[batchId]", () => {
  it("says which months are closed", async () => {
    const res = await GET(new Request("http://localhost/"), ctx);
    expect(res.status).toBe(200);
    expect((await res.json()).closedMonths).toEqual(["2026-10"]);
  });
});

describe("PATCH /api/import/batches/[batchId]", () => {
  it("changes a waiting row", async () => {
    const { status } = await patch([{ id: WAITING, resolved_type: "expense", resolved_category: "Travel" }]);
    expect(status).toBe(200);
    expect(row(WAITING)).toMatchObject({ resolved_category_name: "Travel", review_status: "pending" });
  });

  it("refuses when any row is already saved, and changes none", async () => {
    const { status, json } = await patch([
      { id: WAITING, resolved_category: "Travel" },
      { id: SAVED, resolved_category: "Travel" },
    ]);
    expect(status).toBe(409);
    expect(json.error).toMatchObject({ code: "row_not_editable", details: { ids: [SAVED] } });
    expect(row(WAITING).resolved_category_name).toBe("Food");
    expect(row(SAVED).resolved_category_name).toBe("Food");
  });

  it("never lets the client mark a row as saved", async () => {
    await patch([{ id: WAITING, review_status: "imported" }]);
    expect(row(WAITING).review_status).toBe("pending");
  });
});
