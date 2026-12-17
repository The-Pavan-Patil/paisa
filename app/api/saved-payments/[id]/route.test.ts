import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = await vi.hoisted(async () => (await import("@/tests/support/fake-postgrest")).createFakePostgrest());
const { revalidatePath } = vi.hoisted(() => ({ revalidatePath: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake.client }));
vi.mock("next/cache", () => ({ revalidatePath }));

import { GET, POST } from "./route";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [PAYMENT, OTHER, FRIEND, THEIRS, CATEGORY] = [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)];
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const row = (id: string, over: object = {}) => ({
  id, user_id: "u1", txn_date: "2026-12-05", amount_paise: 30_000, direction: "debit", review_status: "imported",
  resolution_type: "expense", normalized_merchant: "UPI from Corner Shop", description_raw: null, holding_id: null,
  narration_raw: "UPI-CORNER SHOP-SHOP@EXAMPLE-EXMP0000001-400001-THINGS", staging_meta: {},
  linked_table: "expense_entries", linked_row_id: id, ...over,
});
const body = (over: object = {}) => ({ type: "expense", categoryId: CATEGORY, holdingId: null, remember: true, mode: null, otherIds: [], ...over });

const get = async (id = PAYMENT) => {
  const res = await GET(new Request("http://localhost/"), ctx(id));
  return { status: res.status, json: await res.json() };
};
const post = async (b: unknown = body(), id = PAYMENT) => {
  const res = await POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify(b) }), ctx(id));
  return { status: res.status, json: await res.json() };
};
const answer = (data: object | null, message?: string) => {
  fake.results.correct_saved_payments = { data, error: message ? { message } : null };
};
const DONE = { status: "corrected", changed: 1, closed_others: 0, remembered: true };

beforeEach(() => {
  fake.reset();
  revalidatePath.mockClear();
  const rows = [
    row(PAYMENT), row(OTHER),
    row(FRIEND, { narration_raw: "UPI-A FRIEND-F@EXAMPLE-EXMP0000001-400002-X" }),
    row(THEIRS, { user_id: "u2" }),
  ];
  Object.assign(fake.tables, {
    imported_transactions: rows,
    expense_entries: rows.map((r) => ({ id: r.id, user_id: r.user_id, month: "2026-12-01", category_id: "c1" })),
    investment_entries: [],
    month_locks: [],
  });
  answer(DONE);
});

describe("GET /api/saved-payments/[id]", () => {
  it("says which other payments were sorted the same way", async () => {
    expect(await get()).toEqual({ status: 200, json: { others: { ids: [OTHER], closed: 0, allByAi: false } } });
  });

  it("says when the model sorted every other one", async () => {
    Object.assign(fake.tables.imported_transactions![1]!, { staging_meta: { sorted_by: "ai" } });
    expect(await get()).toEqual({ status: 200, json: { others: { ids: [OTHER], closed: 0, allByAi: true } } });
  });

  it("does not know a payment of someone else, or an id that is not one", async () => {
    expect((await get(THEIRS)).status).toBe(404);
    expect((await get("nonsense")).status).toBe(400);
  });

  it("answers 500 when a lookup fails", async () => {
    fake.failing.add("month_locks");
    expect(await get()).toMatchObject({ status: 500, json: { error: { code: "lookup_failed" } } });
  });
});

describe("POST /api/saved-payments/[id]", () => {
  it("corrects the payment and the others that were shown, and remembers the payee", async () => {
    answer({ ...DONE, changed: 2, closed_others: 1 });
    expect(await post(body({ otherIds: [OTHER] }))).toEqual({
      status: 200, json: { changed: 2, closedOthers: 1, remembered: true },
    });
    expect(fake.calls).toEqual([
      {
        name: "correct_saved_payments",
        args: {
          p_id: PAYMENT, p_other_ids: [OTHER], p_type: "expense", p_category_id: CATEGORY, p_holding_id: null,
          p_payee_key: "CORNER SHOP", p_remember: true, p_mode: null,
        },
      },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/monthly");
    expect(revalidatePath).toHaveBeenCalledWith("/analytics");
  });

  it("passes on only payments that are still sorted the same way", async () => {
    await post(body({ otherIds: [OTHER, FRIEND, THEIRS] }));
    expect(fake.calls[0]!.args.p_other_ids).toEqual([OTHER]);
  });

  it.each(["always", "ask"])("passes on the mode the owner picked: %s", async (mode) => {
    await post(body({ mode }));
    expect(fake.calls[0]!.args).toMatchObject({ p_remember: true, p_mode: mode });
  });

  it("stores no mode for just this time", async () => {
    await post(body({ remember: false, mode: "always" }));
    expect(fake.calls[0]!.args).toMatchObject({ p_remember: false, p_mode: null });
  });

  it("does not remember a payment that a SIP sorted", async () => {
    Object.assign(fake.tables.imported_transactions![0]!, { staging_meta: { sorted_by: "sip" } });
    await post(body({ mode: "always" }));
    expect(fake.calls[0]!.args).toMatchObject({ p_remember: false, p_mode: null });
  });

  it.each([
    [{ status: "not_found" }, 404, "not_found", "This payment is no longer saved. Reload the page."],
    [{ status: "month_closed", months: ["2026-12"] }, 409, "month_closed", "December 2026 is closed. Reopen it to make changes."],
    [{ status: "category_needed" }, 400, "category_needed", "Choose a category."],
    [{ status: "holding_needed" }, 400, "holding_needed", "Choose a holding."],
  ])("answers %j", async (outcome, status, code, message) => {
    answer(outcome);
    expect(await post()).toEqual({ status, json: { error: expect.objectContaining({ code, message }) } });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("says so when the month was closed a moment ago, and when the correction fails", async () => {
    answer(null, "month_closed:2026-12");
    expect(await post()).toMatchObject({ status: 409, json: { error: { code: "month_closed" } } });
    answer(null, "connection lost");
    expect(await post()).toMatchObject({ status: 500, json: { error: { code: "correction_failed" } } });
  });

  it("refuses a payment of someone else, and a body it does not know", async () => {
    expect((await post(body(), THEIRS)).status).toBe(404);
    for (const over of [{ type: "salary_credit" }, { mode: "once" }]) {
      expect(await post(body(over))).toMatchObject({ status: 400, json: { error: { code: "invalid_body" } } });
    }
    expect(fake.calls).toEqual([]);
  });
});

describe("without a session", () => {
  it("answers 401", async () => {
    const getUser = vi.spyOn(fake.client.auth, "getUser").mockResolvedValue({ data: { user: null } } as never);
    expect((await get()).status).toBe(401);
    expect((await post()).status).toBe(401);
    getUser.mockRestore();
  });
});
