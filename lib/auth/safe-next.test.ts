import { describe, expect, it } from "vitest";
import { safeNextPath } from "./safe-next";

describe("safeNextPath", () => {
  it("keeps a path in the app, with its query", () => {
    expect(safeNextPath("/monthly?month=2026-11")).toBe("/monthly?month=2026-11");
  });

  it.each([
    null,
    undefined,
    "",
    "dashboard",
    "//evil.com",
    "/\\evil.com",
    "/\t/evil.com",
    "https://evil.com",
    "javascript:alert(1)",
  ])("sends %j to the dashboard", (next) => {
    expect(safeNextPath(next)).toBe("/dashboard");
  });
});
