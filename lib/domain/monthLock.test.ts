import { describe, expect, it } from "vitest";
import { closedMonthFromError, closedMonthMessage, ledgerErrorMessage } from "./monthLock";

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
