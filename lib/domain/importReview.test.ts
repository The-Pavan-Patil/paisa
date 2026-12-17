import { describe, expect, it } from "vitest";
import type { Sorted } from "@/lib/sorting/sortRows";
import { canDelete, canUndo, reviewGroup, rowAccess, rowAccessText } from "./importReview";

const row = (review_status: string, txn_date = "2026-11-05") => ({ review_status, txn_date });

describe("rowAccess", () => {
  it.each([
    ["pending", "editable"],
    ["imported", "saved"],
    ["skipped", "left_out"],
    ["ignored", "left_out"],
    ["duplicate", "repeat"],
  ])("%s is %s in an open month", (status, access) => {
    expect(rowAccess(row(status), ["2026-10"])).toBe(access);
  });

  it("closes a waiting row whose month is closed", () => {
    expect(rowAccess(row("pending", "2026-10-31"), ["2026-10"])).toBe("month_closed");
  });

  it("still says saved when the month was closed afterwards", () => {
    expect(rowAccess(row("imported", "2026-10-31"), ["2026-10"])).toBe("saved");
  });
});

describe("rowAccessText", () => {
  it("says why a row cannot be changed", () => {
    expect(rowAccessText("editable", "2026-10-31")).toBeNull();
    expect(rowAccessText("saved", "2026-10-31")).toBe("Saved");
    expect(rowAccessText("left_out", "2026-10-31")).toBe("Left out");
    expect(rowAccessText("repeat", "2026-10-31")).toBe("Already imported");
    expect(rowAccessText("month_closed", "2026-10-31")).toBe("October 2026 is closed");
  });
});

describe("reviewGroup", () => {
  const sorted = (over: Partial<Sorted>): Sorted => ({
    type: "expense", category: "Food", holdingId: null, sure: true, reason: null, flag: null, by: "known_name", ...over,
  });
  const group = (over: Partial<Sorted>) => reviewGroup({ review_status: "pending", sorted: sorted(over) });

  it.each<[string, Partial<Sorted>]>([
    ["a row with no guess", { type: "pending", category: null, sure: false }],
    ["a guess", { sure: false }],
    ["an expense without a category", { category: null }],
    ["an investment without a holding", { type: "investment_debit", category: null }],
    ["a salary of another amount", { type: "salary_credit", category: null, sure: false }],
    ["a transfer Paisa is not sure about", { type: "own_transfer", category: null, sure: false }],
  ])("%s needs the owner", (_name, over) => {
    expect(group(over)).toBe("needs_you");
  });

  it.each<[string, Partial<Sorted>]>([
    ["a transfer between own accounts", { type: "own_transfer", category: null }],
    ["a reversed payment", { type: "ignore", category: null }],
    ["a salary that is already set", { type: "salary_credit", category: null, flag: "confirms_salary" }],
  ])("%s is left out", (_name, over) => {
    expect(group(over)).toBe("left_out");
  });

  it.each<[string, Partial<Sorted>]>([
    ["a sorted expense", {}],
    ["an investment with a holding", { type: "investment_debit", category: null, holdingId: "h1" }],
    ["a new salary", { type: "salary_credit", category: null }],
    ["a credit", { type: "additional_credit", category: null }],
  ])("%s is ready", (_name, over) => {
    expect(group(over)).toBe("ready");
  });

  it.each([
    ["imported", "ready"],
    ["skipped", "left_out"],
    ["ignored", "left_out"],
    ["duplicate", "left_out"],
  ])("a row that is already %s is %s", (review_status, expected) => {
    expect(reviewGroup({ review_status, sorted: null })).toBe(expected);
  });
});

describe("undo and delete", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

  it("undo works for 7 days after the last save", () => {
    expect(canUndo({ committed_at: daysAgo(6) }, now)).toBe(true);
    expect(canUndo({ committed_at: daysAgo(8) }, now)).toBe(false);
    expect(canUndo({ committed_at: null }, now)).toBe(false);
  });

  it("delete works for the same time once something was saved", () => {
    expect(canDelete({ committed_at: daysAgo(6), imported_count: 3 }, now)).toBe(true);
    expect(canDelete({ committed_at: daysAgo(8), imported_count: 3 }, now)).toBe(false);
  });

  it("delete works at any age when nothing was saved", () => {
    expect(canDelete({ committed_at: null, imported_count: 0 }, now)).toBe(true);
    expect(canDelete({ committed_at: daysAgo(90), imported_count: 0 }, now)).toBe(true);
  });
});
