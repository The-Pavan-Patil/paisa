import { describe, expect, it } from "vitest";
import { closedMonthFromError, closedMonthMessage, ledgerErrorMessage, reopenPreviewText } from "./monthLock";

describe("closedMonthFromError", () => {
  it("finds the month in the database error", () => {
    expect(closedMonthFromError({ message: "month_closed:2026-10" })).toBe("2026-10");
  });

  it("is null for any other error, or none", () => {
    expect(closedMonthFromError({ message: "duplicate key value" })).toBeNull();
    expect(closedMonthFromError(null)).toBeNull();
  });
});

describe("messages", () => {
  it("name the closed month in words", () => {
    expect(closedMonthMessage("2026-10")).toBe("October 2026 is closed. Reopen it to make changes.");
    expect(ledgerErrorMessage({ message: "month_closed:2026-10" })).toBe(
      "October 2026 is closed. Reopen it to make changes.",
    );
  });

  it("keep the database message for any other error", () => {
    expect(ledgerErrorMessage({ message: "connection lost" })).toBe("connection lost");
  });
});

describe("reopenPreviewText", () => {
  it("names the one month that reopens", () => {
    expect(reopenPreviewText(["2026-10"])).toBe(
      "This reopens October 2026. Its carry-forward is worked out again when you close it.",
    );
  });

  it("names every later month that reopens with it", () => {
    expect(reopenPreviewText(["2026-10", "2026-11"])).toBe(
      "This reopens October 2026 and November 2026. Their carry-forward is worked out again when you close them.",
    );
    expect(reopenPreviewText(["2026-10", "2026-11", "2026-12"])).toBe(
      "This reopens October 2026, November 2026 and December 2026. Their carry-forward is worked out again when you close them.",
    );
  });
});
