import { describe, expect, it } from "vitest";
import { formatDateTime } from "./time";

describe("formatDateTime", () => {
  it("shows Indian time whatever the server's zone is", () => {
    // 11:48 UTC is 5:18 pm in India (UTC+5:30).
    expect(formatDateTime("2026-12-21T11:48:00Z")).toMatch(/^21 Dec 2026,\s5:18\spm$/i);
  });

  it("rolls the date over when India is already on the next day", () => {
    expect(formatDateTime("2026-12-21T20:00:00Z")).toMatch(/^22 Dec 2026,\s1:30\sam$/i);
  });

  it("gives the same text for a date object and a string", () => {
    expect(formatDateTime(new Date("2026-12-21T11:48:00Z"))).toBe(formatDateTime("2026-12-21T11:48:00Z"));
  });

  it("returns a dash for a missing or unreadable value", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("not a date")).toBe("—");
  });
});
