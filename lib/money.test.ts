import { describe, expect, it } from "vitest";
import { formatPaise } from "./money";

describe("formatPaise", () => {
  it("shows no paise for a whole-rupee amount", () => {
    expect(formatPaise(8_500_000)).toBe("₹85,000");
  });

  it("keeps the paise when there are some, instead of rounding them away", () => {
    expect(formatPaise(8_500_050)).toBe("₹85,000.50");
  });
});
