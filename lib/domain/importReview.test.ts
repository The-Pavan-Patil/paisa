import { describe, expect, it } from "vitest";
import { canDelete, canUndo, rowAccess, rowAccessText } from "./importReview";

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
