import { beforeEach, describe, expect, it } from "vitest";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import type { DbClient } from "@/types/supabase";
import { loadMonthPayments, loadSameWay, loadSavedPayment } from "./savedPayments";

const fake = createFakePostgrest();
const client = fake.client as unknown as DbClient;

const row = (id: string, over: object = {}) => ({
  id, user_id: "u1", txn_date: "2026-12-05", amount_paise: 30_000, direction: "debit", review_status: "imported",
  resolution_type: "expense", normalized_merchant: "UPI from Corner Shop", description_raw: null,
  narration_raw: "UPI-CORNER SHOP-SHOP@EXAMPLE-EXMP0000001-400001-THINGS", resolved_category_name: "Transport",
  holding_id: null, payee_key: null, staging_meta: {}, linked_table: "expense_entries", linked_row_id: `e-${id}`, ...over,
});
const entry = (id: string, over: object = {}) => ({ id: `e-${id}`, user_id: "u1", month: "2026-12-01", category_id: "c1", ...over });
const leftOut = { review_status: "skipped", resolution_type: "own_transfer", linked_table: null, linked_row_id: null };

beforeEach(() => {
  fake.reset();
  Object.assign(fake.tables, { imported_transactions: [], expense_entries: [], investment_entries: [], month_locks: [] });
});
const add = (id: string, over: object = {}, entryOver: object = {}) => {
  fake.tables.imported_transactions!.push(row(id, over));
  fake.tables.expense_entries!.push(entry(id, entryOver));
};

describe("loadMonthPayments", () => {
  it("shows an old payment in the month it counts in, under the category it has now", async () => {
    add("a", { txn_date: "2026-12-01" }, { month: "2026-11-01" });
    expect(await loadMonthPayments(client, "u1", "2026-11")).toMatchObject([{ id: "a", month: "2026-11", categoryId: "c1" }]);
    expect(await loadMonthPayments(client, "u1", "2026-12")).toEqual([]);
  });

  it("lists money out that was saved or left out, and nothing else", async () => {
    add("saved");
    add("out", leftOut);
    add("waiting", { review_status: "pending" });
    add("repeat", { review_status: "duplicate" });
    add("credit", { direction: "credit" });
    add("theirs", { user_id: "u2" }, { user_id: "u2" });
    add("other-month", { txn_date: "2026-11-30" }, { month: "2026-11-01" });
    expect((await loadMonthPayments(client, "u1", "2026-12")).map((p) => p.id)).toEqual(["out", "saved"]);
  });

  it("finds a payment however far its date is from the month it counts in", async () => {
    add("a", { txn_date: "2026-06-10" }, { month: "2026-04-01" });
    const investment = { linked_table: "investment_entries", linked_row_id: "i1", txn_date: "2026-08-10" };
    fake.tables.imported_transactions!.push(row("b", investment));
    fake.tables.investment_entries!.push({ id: "i1", user_id: "u1", month: "2026-04-01", holding_id: "h1" });
    expect(await loadMonthPayments(client, "u1", "2026-04")).toMatchObject([{ id: "a" }, { id: "b", holdingId: "h1" }]);
    for (const month of ["2026-05", "2026-06", "2026-08"]) expect(await loadMonthPayments(client, "u1", month)).toEqual([]);
  });

  it("keeps a payment the owner left out in the month it counted in", async () => {
    add("a", { ...leftOut, txn_date: "2026-12-01", staging_meta: { month: "2026-10" } });
    expect(await loadMonthPayments(client, "u1", "2026-10")).toMatchObject([{ id: "a", month: "2026-10", type: "own_transfer" }]);
    expect(await loadMonthPayments(client, "u1", "2026-12")).toEqual([]);
  });

  it("finds all of more than 1,000 payments in a month", async () => {
    for (let i = 0; i < 1_100; i++) add(`p${i}`);
    expect(await loadMonthPayments(client, "u1", "2026-12")).toHaveLength(1_100);
  });

  it("says how each payee is treated now, with the owner's pick first", async () => {
    const upi = (name: string) => ({ narration_raw: `UPI-${name}-X@EXAMPLE-EXMP0000001-400002-X` });
    add("shop");
    add("friend", upi("A FRIEND"));
    add("picked", upi("B FRIEND"));
    add("new", upi("NEW PAYEE"));
    add("sip", { staging_meta: { sorted_by: "sip" } });
    const answer = { user_id: "u1", kind: "cannot_tell", category_id: null };
    const choice = { user_id: "u1", direction: "debit", payee_key: "B FRIEND", mode: "always" };
    Object.assign(fake.tables, {
      profiles: [{ id: "u1", ai_sorting: true }],
      payee_answers: [
        { ...answer, payee_key: "CORNER SHOP", kind: "category", category_id: "c1" },
        { ...answer, payee_key: "A FRIEND" },
        { ...answer, payee_key: "B FRIEND" },
      ],
      payee_choices: [
        choice,
        { ...choice, payee_key: "A FRIEND", mode: null },
        { ...choice, payee_key: "NEW PAYEE", direction: "credit" },
        { ...choice, payee_key: "NEW PAYEE", user_id: "u2" },
      ],
    });
    const modes = async () =>
      Object.fromEntries((await loadMonthPayments(client, "u1", "2026-12")).map((p) => [p.id, p.mode]));
    expect(await modes()).toEqual({ shop: "always", friend: "ask", picked: "always", new: "ask", sip: null });
    fake.tables.profiles![0]!.ai_sorting = false;
    expect(await modes()).toEqual({ shop: "always", friend: "always", picked: "always", new: "always", sip: null });
  });

  it("marks what the model sorted, until the owner corrects it", async () => {
    add("ai", { staging_meta: { sorted_by: "ai" } });
    add("corrected", { staging_meta: { sorted_by: "ai", chosen: true } });
    expect(await loadMonthPayments(client, "u1", "2026-12")).toMatchObject([
      { id: "ai", byAi: true },
      { id: "corrected", byAi: false },
    ]);
  });

  it("finds the owner's pick beyond the first 1,000 payees", async () => {
    add("a");
    const choice = { user_id: "u1", direction: "debit", mode: "always" };
    fake.tables.payee_choices = [
      ...Array.from({ length: 1_100 }, (_, i) => ({ ...choice, payee_key: `P${i}` })),
      { ...choice, payee_key: "CORNER SHOP", mode: "ask" },
    ];
    expect(await loadMonthPayments(client, "u1", "2026-12")).toMatchObject([{ id: "a", mode: "ask" }]);
  });

  it.each(["imported_transactions", "expense_entries", "payee_choices", "profiles"])("fails when %s cannot be read", async (table) => {
    add("a");
    fake.failing.add(table);
    await expect(loadMonthPayments(client, "u1", "2026-12")).rejects.toThrow(`${table} is down`);
  });
});

describe("loadSameWay", () => {
  const load = async (id: string) => loadSameWay(client, "u1", (await loadSavedPayment(client, "u1", id))!);

  it("finds every payment of a payee among more than 1,000", async () => {
    add("first");
    const other = { narration_raw: "UPI-OTHER SHOP-O@EXAMPLE-EXMP0000001-400002-X" };
    for (let i = 0; i < 1_200; i++) fake.tables.imported_transactions!.push(row(`n${i}`, other));
    add("last", { txn_date: "2026-10-05" }, { month: "2026-10-01" });
    expect(await load("first")).toMatchObject({ ids: ["last"], closed: 0 });
  });

  it("looks up the entries of many payments in groups", async () => {
    for (let i = 0; i < 250; i++) add(`p${i}`);
    expect((await load("p0")).ids).toHaveLength(249);
  });

  it("leaves out payments sorted another way, waiting, or of another payee", async () => {
    add("a");
    add("travel", {}, { category_id: "c2" });
    add("out", leftOut);
    add("waiting", { review_status: "pending" });
    add("friend", { narration_raw: "UPI-A FRIEND-F@EXAMPLE-EXMP0000001-400002-X" });
    add("theirs", { user_id: "u2" }, { user_id: "u2" });
    expect(await load("a")).toEqual({ ids: [], closed: 0, allByAi: false });
  });

  it("counts those in closed months, by the month they count in", async () => {
    add("a");
    add("october", { txn_date: "2026-11-01" }, { month: "2026-10-01" });
    add("november", { txn_date: "2026-11-01" }, { month: "2026-11-01" });
    fake.tables.month_locks!.push({ user_id: "u1", month: "2026-10-01" });
    expect(await load("a")).toEqual({ ids: ["november"], closed: 1, allByAi: false });
  });

  it("says whether the model sorted every one that would change", async () => {
    const byAi = { staging_meta: { sorted_by: "ai" } };
    add("a", { staging_meta: { sorted_by: "ai", chosen: true } });
    add("b", byAi);
    add("c", byAi);
    // In a closed month, so it does not change and does not count.
    add("d", { txn_date: "2026-10-05" }, { month: "2026-10-01" });
    fake.tables.month_locks!.push({ user_id: "u1", month: "2026-10-01" });
    expect(await load("a")).toEqual({ ids: ["b", "c"], closed: 1, allByAi: true });
    add("e");
    expect(await load("a")).toMatchObject({ ids: ["b", "c", "e"], allByAi: false });
  });

  it("leaves out one that a reversal or a SIP sorted, because its payee does not decide it", async () => {
    add("a", leftOut);
    add("b", leftOut);
    add("reversed", { ...leftOut, staging_meta: { sorted_by: "reversal" } });
    expect((await load("a")).ids).toEqual(["b"]);
    expect((await load("reversed")).ids).toEqual([]);
  });

  it("finds nothing for a payment without a payee", async () => {
    add("a", { narration_raw: "400010" });
    add("b", { narration_raw: "400011" });
    expect(await load("a")).toEqual({ ids: [], closed: 0, allByAi: false });
  });
});

describe("loadSavedPayment", () => {
  it("finds only the owner's saved money out", async () => {
    add("a");
    add("waiting", { review_status: "pending" });
    add("theirs", { user_id: "u2" });
    expect(await loadSavedPayment(client, "u1", "a")).toMatchObject({ id: "a", type: "expense", categoryId: "c1" });
    expect(await loadSavedPayment(client, "u1", "waiting")).toBeNull();
    expect(await loadSavedPayment(client, "u1", "theirs")).toBeNull();
  });
});
