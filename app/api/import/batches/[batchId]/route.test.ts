import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = await vi.hoisted(async () => (await import("@/tests/support/fake-postgrest")).createFakePostgrest());

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake.client }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { GET, PATCH } from "./route";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BATCH = uuid(1);
const [WAITING, SAVED, SKIPPED, FUND, THEIRS] = [uuid(2), uuid(3), uuid(4), uuid(5), uuid(6)];
const ctx = { params: Promise.resolve({ batchId: BATCH }) };
const SHOP = "UPI-CORNER SHOP-SHOP@EXAMPLE-EXMP0000001-400001-THINGS";
const SWIGGY = "UPI-SWIGGY LIMITED-SWIGGY@EXAMPLE-EXMP0000001-400005-PAY";

const tx = (id: string, over: object = {}) => ({
  id, batch_id: BATCH, user_id: "u1", txn_date: "2026-12-05", amount_paise: 50_000, direction: "debit",
  narration_raw: SHOP, bank_ref: null, review_status: "pending", resolution_type: "pending", resolved_category_name: null,
  holding_id: null, payee_key: null, detected_type: null, staging_meta: { own_account: false }, ...over,
});
const item = (over: object = {}) => ({
  id: WAITING, resolved_type: "expense", resolved_category: "Food", holding_id: null, chosen: true, remember: true,
  mode: null, sorted_by: null, ...over,
});

const get = async () => {
  const res = await GET(new Request("http://localhost/"), ctx);
  return { status: res.status, json: await res.json() };
};
const patch = async (body: unknown) => {
  const res = await PATCH(new Request("http://localhost/", { method: "PATCH", body: JSON.stringify(body) }), ctx);
  return { status: res.status, json: await res.json() };
};
const row = (id: string) => fake.tables.imported_transactions!.find((r) => r.id === id)!;
/** The waiting row as the next GET shows it. */
const shown = async (id = WAITING) => (await get()).json.transactions.find((t: { id: string }) => t.id === id);

/** What `save_import_review` does: all the patches, or none when a row is no longer waiting. */
const saveReview = (args: Record<string, unknown>) => {
  const patches = args.p_patches as { id: string }[];
  const rows = fake.tables.imported_transactions!;
  const editable = (id: string) =>
    rows.find((r) => r.id === id && r.batch_id === args.p_batch_id && r.user_id === "u1" && r.review_status === "pending");
  const missing = patches.filter((p) => !editable(p.id)).map((p) => p.id);
  if (missing.length) return { data: null, error: { message: `row_not_editable:${missing.join(",")}` } };
  return { data: patches.map((p) => Object.assign(editable(p.id)!, p)), error: null };
};

beforeEach(() => {
  fake.reset();
  fake.functions.save_import_review = saveReview;
  Object.assign(fake.tables, {
    profiles: [{ id: "u1", employer_name: null, default_salary_paise: null }],
    import_batches: [{ id: BATCH, user_id: "u1" }],
    month_locks: [{ user_id: "u1", month: "2026-10-01" }],
    categories: ["Food", "Travel", "loan emi"].map((name, i) => ({ id: `c${i}`, user_id: "u1", name, is_expense: true })),
    holdings: [
      { id: FUND, user_id: "u1", type: "fund", name: "Example Flexi", sip_amount_paise: null },
      { id: THEIRS, user_id: "u2", type: "fund", name: "Their Fund", sip_amount_paise: null },
    ],
    imported_transactions: [
      tx(WAITING),
      tx(SAVED, { review_status: "imported", resolution_type: "expense", resolved_category_name: "Food" }),
      tx(SKIPPED, { review_status: "skipped" }),
    ],
  });
});

describe("GET /api/import/batches/[batchId]", () => {
  it("sorts the waiting rows, and says what each row is", async () => {
    Object.assign(row(WAITING), { narration_raw: SWIGGY });
    const { status, json } = await get();
    expect(status).toBe(200);
    expect(json.transactions).toMatchObject([
      {
        id: WAITING,
        group: "ready",
        payeeKey: "SWIGGY LIMITED",
        sorted: { type: "expense", category: "Food", sure: true, reason: "Known name: Swiggy" },
      },
      { id: SAVED, group: "ready", sorted: null },
      { id: SKIPPED, group: "left_out", sorted: null },
    ]);
  });

  it("shows all of an upload with more than 1,000 rows, in order", async () => {
    const many = Array.from({ length: 1_200 }, (_, i) => tx(uuid(10_000 - i), { txn_date: i < 600 ? "2026-12-09" : "2026-12-02" }));
    fake.tables.imported_transactions = many;
    const shownIds = (await get()).json.transactions.map((t: { id: string }) => t.id);
    expect(shownIds).toHaveLength(1_200);
    expect(shownIds).toEqual([...many].sort((a, b) => (a.txn_date + a.id < b.txn_date + b.id ? -1 : 1)).map((r) => r.id));
  });

  it("returns the owner's own categories and holdings, and the closed months", async () => {
    const { json } = await get();
    expect(json.closedMonths).toEqual(["2026-10"]);
    expect(json.categories).toHaveLength(3);
    expect(json.holdings).toEqual([fake.tables.holdings![0]]);
  });

  it("sorts a row of an older upload again, whatever the old parser called it", async () => {
    Object.assign(row(WAITING), {
      narration_raw: "ACH D- HDFC LTD-T0001",
      detected_type: "investment_debit",
      resolution_type: "investment_debit",
      staging_meta: { requires_fund_name: true },
    });
    expect(await shown()).toMatchObject({
      group: "ready",
      // In the owner's own spelling, which is the one the list of categories has.
      sorted: { type: "expense", category: "loan emi" },
    });
  });

  it("knows an older upload's own transfers", async () => {
    Object.assign(row(WAITING), { detected_type: "own_transfer", staging_meta: {} });
    expect(await shown()).toMatchObject({ group: "left_out", sorted: { type: "own_transfer" } });
    Object.assign(row(WAITING), { staging_meta: { own_account: false } });
    expect(await shown()).toMatchObject({ group: "needs_you", sorted: { type: "pending" } });
  });

  it("asks for a category the owner no longer has", async () => {
    Object.assign(row(WAITING), { narration_raw: SWIGGY });
    fake.tables.categories = [];
    expect(await shown()).toMatchObject({ group: "needs_you", sorted: { type: "expense", category: null } });
  });

  describe("AI sorting", () => {
    const profile = () => fake.tables.profiles![0]!;
    const ai = async () => (await get()).json.ai;
    const modes = async () => (await get()).json.transactions.map((t: { mode: string | null }) => t.mode);
    const upi = (payee: string) => SHOP.replace("CORNER SHOP", payee);
    beforeEach(() => {
      vi.stubEnv("OPENROUTER_API_KEY", "test-key");
      Object.assign(profile(), { ai_sorting: true, full_name: null });
      fake.tables.import_batches![0]!.account_holder = "TEST USER";
    });
    afterEach(() => vi.unstubAllEnvs());

    it("says whether AI sorting is on and can run, and how many payees are new", async () => {
      fake.tables.imported_transactions!.push(tx(uuid(8)), tx(uuid(9), { narration_raw: upi("TEA STALL") }));
      expect(await ai()).toEqual({ on: true, ready: true, newPayees: 2 });
      vi.stubEnv("OPENROUTER_API_KEY", "");
      expect(await ai()).toEqual({ on: true, ready: false, newPayees: 2 });
    });

    it("counts no payee when there is nothing to ask about", async () => {
      Object.assign(row(WAITING), { narration_raw: SWIGGY });
      expect(await ai()).toEqual({ on: true, ready: true, newPayees: 0 });
      Object.assign(row(WAITING), { narration_raw: SHOP });
      fake.tables.payee_answers = [{ user_id: "u1", payee_key: "CORNER SHOP", kind: "cannot_tell", category_id: null }];
      expect(await ai()).toMatchObject({ newPayees: 0 });
    });

    // So that the sheet can offer to turn it on.
    it("counts new payees while AI sorting is off, without those asked about before", async () => {
      profile().ai_sorting = false;
      fake.tables.imported_transactions!.push(tx(uuid(8), { narration_raw: upi("TEA STALL") }));
      expect(await ai()).toEqual({ on: false, ready: true, newPayees: 2 });
      fake.tables.payee_answers = [
        { user_id: "u1", payee_key: "CORNER SHOP", kind: "cannot_tell", category_id: null },
        { user_id: "u2", payee_key: "TEA STALL", kind: "cannot_tell", category_id: null },
      ];
      expect(await ai()).toEqual({ on: false, ready: true, newPayees: 1 });
    });

    it("counts new payees when the owner's name is not known", async () => {
      fake.tables.import_batches![0]!.account_holder = null;
      expect(await ai()).toMatchObject({ newPayees: 1 });
    });

    it("says how each payee is treated, on waiting and saved rows alike", async () => {
      fake.tables.payee_answers = [{ user_id: "u1", payee_key: "CORNER SHOP", kind: "category", category_id: "c0" }];
      fake.tables.imported_transactions = [SHOP, SWIGGY, upi("A FRIEND"), upi("PICKED ONE")].flatMap((narration_raw, i) => [
        tx(uuid(20 + 2 * i), { narration_raw }),
        tx(uuid(21 + 2 * i), { narration_raw, review_status: "imported" }),
      ]);
      const choice = { user_id: "u1", direction: "debit", resolution_type: "expense", category_id: "c1", holding_id: null };
      fake.tables.payee_choices = [{ ...choice, payee_key: "PICKED ONE", mode: "always" }, { ...choice, payee_key: "A FRIEND", mode: null }];
      expect(await modes()).toEqual(["always", "always", "always", "always", "ask", "ask", "always", "always"]);
      fake.tables.payee_choices[0]!.mode = "ask";
      expect(await modes()).toEqual(["always", "always", "always", "always", "ask", "ask", "ask", "ask"]);
      profile().ai_sorting = false;
      expect(await modes()).toEqual(["always", "always", "always", "always", "always", "always", "ask", "ask"]);
    });

    it("keeps the mode a payee has for money out apart from money in", async () => {
      const choice = { user_id: "u1", payee_key: "CORNER SHOP", resolution_type: "expense", category_id: "c1", holding_id: null };
      fake.tables.payee_choices = [{ ...choice, direction: "debit", mode: "ask" }];
      fake.tables.imported_transactions = [tx(WAITING), tx(SAVED, { direction: "credit" })];
      expect(await modes()).toEqual(["ask", "always"]);
    });

    it("has no mode for a row without a payee, or that a rule before remembered payees sorts", async () => {
      const chosen = { chosen: true, remember: false, mode: null };
      fake.tables.imported_transactions = [
        tx(uuid(20), { narration_raw: "400010" }),
        tx(uuid(21), { staging_meta: { own_account: true } }),
        // Under the owner's choice, and on a saved row, the stored rule counts.
        tx(uuid(22), { resolution_type: "expense", staging_meta: { ...chosen, sorted_by: "reversal" } }),
        tx(uuid(23), { review_status: "imported", staging_meta: { ...chosen, sorted_by: "sip" } }),
        tx(uuid(24), { review_status: "skipped", staging_meta: { own_account: true } }),
        tx(uuid(25), { resolution_type: "expense", staging_meta: { ...chosen, sorted_by: "known_name" } }),
        tx(uuid(26), { review_status: "imported", staging_meta: { chosen: false, sorted_by: "ai" } }),
      ];
      expect(await modes()).toEqual([null, null, null, null, null, "ask", "ask"]);
    });
  });

  it.each(["import_batches", "imported_transactions", "monthly_salary", "holdings", "categories", "month_locks"])(
    "answers 500 when %s cannot be read",
    async (table) => {
      fake.failing.add(table);
      expect(await get()).toMatchObject({ status: 500, json: { error: { code: "lookup_failed" } } });
    },
  );

  it.each(["import_batches", "imported_transactions"])(
    "never shows the database's own words when %s cannot be read",
    async (table) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      fake.failing.add(table);
      const { status, json } = await get();
      expect(status).toBe(500);
      expect(json.error).toEqual({ message: "Could not load this upload. Try again.", code: "lookup_failed" });
      expect(JSON.stringify(json)).not.toContain("is down");
      expect(log).toHaveBeenCalled();
      log.mockRestore();
    },
  );
});

describe("PATCH /api/import/batches/[batchId]", () => {
  it("stores what the owner chose, and who was paid", async () => {
    expect((await patch([item({ resolved_category: "travel" })])).status).toBe(200);
    expect(row(WAITING)).toMatchObject({
      resolution_type: "expense",
      resolved_category_name: "Travel",
      holding_id: null,
      payee_key: "CORNER SHOP",
      staging_meta: { own_account: false, chosen: true, remember: true, mode: null, sorted_by: null },
      review_status: "pending",
    });
  });

  it("saves all the rows in one database call", async () => {
    fake.tables.imported_transactions!.push(tx(uuid(9)));
    const { status, json } = await patch([item(), item({ id: uuid(9), resolved_category: "Travel" })]);
    const calls = fake.calls.filter((c) => c.name === "save_import_review");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toMatchObject({ p_batch_id: BATCH, p_patches: [{ id: WAITING }, { id: uuid(9) }] });
    expect(status).toBe(200);
    expect(json.transactions).toMatchObject([
      { id: WAITING, resolved_category_name: "Food" },
      { id: uuid(9), resolved_category_name: "Travel" },
    ]);
  });

  it("answers 409 when a row was saved by another tab after the check, and changes none", async () => {
    fake.tables.imported_transactions!.push(tx(uuid(9)));
    fake.functions.save_import_review = () => ({ data: null, error: { message: `row_not_editable:${uuid(9)}` } });
    const { status, json } = await patch([item(), item({ id: uuid(9) })]);
    expect(status).toBe(409);
    expect(json.error).toMatchObject({ code: "row_not_editable", details: { ids: [uuid(9)] } });
    expect(row(WAITING).resolution_type).toBe("pending");
  });

  it("does not show the database's message when the save fails", async () => {
    fake.functions.save_import_review = () => ({ data: null, error: { message: 'relation "x" does not exist' } });
    const { status, json } = await patch([item()]);
    expect(status).toBe(500);
    expect(json.error).toEqual({ code: "tx_update_failed", message: "Could not save your answers. Try again." });
  });

  it("can store more than 1,000 rows at once", async () => {
    fake.tables.imported_transactions = Array.from({ length: 1_200 }, (_, i) => tx(uuid(i + 10)));
    expect((await patch(Array.from({ length: 1_200 }, (_, i) => item({ id: uuid(i + 10) })))).status).toBe(200);
    expect(row(uuid(1_209))).toMatchObject({ resolved_category_name: "Food" });
  });

  it("knows a choice that is already remembered, until the owner changes it", async () => {
    await patch([item()]);
    const meta = () => row(WAITING).staging_meta as Record<string, unknown>;
    meta().remembered = true; // the save did this, and the upload was undone
    await patch([item({ sorted_by: "owner" })]);
    expect(meta()).toMatchObject({ remembered: true });
    await patch([item({ sorted_by: "owner", resolved_category: "Travel" })]);
    expect(meta()).not.toHaveProperty("remembered");
  });

  it("stores which rule sorted the row, and keeps it under the owner's choice", async () => {
    await patch([item({ chosen: false, sorted_by: "sip" })]);
    expect(row(WAITING).staging_meta).toMatchObject({ chosen: false, sorted_by: "sip" });
    await patch([item({ sorted_by: "owner" })]);
    expect(row(WAITING).staging_meta).toMatchObject({ chosen: true, sorted_by: "sip" });
    expect(await patch([item({ sorted_by: "magic" })])).toMatchObject({ status: 400, json: { error: { code: "invalid_body" } } });
  });

  it("keeps a chosen row as it is, although a rule says otherwise", async () => {
    Object.assign(row(WAITING), { narration_raw: SWIGGY });
    await patch([item({ resolved_category: "Travel" })]);
    expect(await shown()).toMatchObject({
      group: "ready",
      sorted: { type: "expense", category: "Travel", sure: true, reason: "Your choice" },
    });
  });

  it("stores the picked mode, and that the model sorted a row", async () => {
    await patch([item({ mode: "ask" })]);
    expect(row(WAITING).staging_meta).toMatchObject({ remember: true, mode: "ask" });
    await patch([item({ chosen: false, remember: false, sorted_by: "ai" })]);
    expect(row(WAITING).staging_meta).toMatchObject({ chosen: false, mode: null, sorted_by: "ai" });
    expect(await patch([item({ mode: "once" })])).toMatchObject({ status: 400, json: { error: { code: "invalid_body" } } });
  });

  it("sorts a row again when the owner did not choose it, and does not remember it", async () => {
    Object.assign(row(WAITING), { narration_raw: SWIGGY });
    await patch([item({ resolved_category: "Travel", chosen: false, remember: true })]);
    expect(row(WAITING).staging_meta).toMatchObject({ chosen: false, remember: false });
    expect(await shown()).toMatchObject({ sorted: { category: "Food", reason: "Known name: Swiggy" } });
  });

  it("never remembers a salary", async () => {
    Object.assign(row(WAITING), { direction: "credit" });
    await patch([item({ resolved_type: "salary_credit" })]);
    expect(row(WAITING).staging_meta).toMatchObject({ chosen: true, remember: false });
  });

  it.each<[object, object]>([
    [{ resolved_type: "expense", holding_id: FUND }, { resolved_category_name: "Food", holding_id: null }],
    [{ resolved_type: "investment_debit", holding_id: FUND }, { resolved_category_name: null, holding_id: FUND }],
    [{ resolved_type: "ignore", holding_id: FUND }, { resolved_category_name: null, holding_id: null }],
  ])("keeps a category only on an expense and a holding only on an investment (case %#)", async (change, stored) => {
    Object.assign(row(WAITING), { resolved_category_name: "Travel" });
    expect((await patch([item(change)])).status).toBe(200);
    expect(row(WAITING)).toMatchObject(stored);
  });

  it.each([
    ["unknown_category", { resolved_category: "Pets" }],
    ["unknown_holding", { resolved_type: "investment_debit", holding_id: THEIRS }],
  ])("refuses the whole request with %s, and changes nothing", async (code, change) => {
    fake.tables.imported_transactions!.push(tx(uuid(9)));
    const before = structuredClone(fake.tables.imported_transactions);
    expect(await patch([item({ id: uuid(9) }), item(change)])).toMatchObject({ status: 400, json: { error: { code } } });
    expect(fake.tables.imported_transactions).toEqual(before);
  });

  it("refuses when any row is already saved, and changes none", async () => {
    const { status, json } = await patch([item({ resolved_category: "Travel" }), item({ id: SAVED, resolved_category: "Travel" })]);
    expect(status).toBe(409);
    expect(json.error).toMatchObject({ code: "row_not_editable", details: { ids: [SAVED] } });
    expect(row(WAITING).resolved_category_name).toBeNull();
    expect(row(SAVED).resolved_category_name).toBe("Food");
  });

  it("never lets the client mark a row as saved", async () => {
    await patch([{ ...item(), review_status: "imported" }]);
    expect(row(WAITING).review_status).toBe("pending");
  });

  it("answers 500 when the categories cannot be read, and changes nothing", async () => {
    fake.failing.add("categories");
    expect(await patch([item()])).toMatchObject({ status: 500, json: { error: { code: "lookup_failed" } } });
    expect(row(WAITING).resolution_type).toBe("pending");
  });
});
