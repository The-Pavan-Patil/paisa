import { describe, expect, it } from "vitest";
import { buildCsv } from "./csv";

describe("buildCsv", () => {
  it("escapes commas and quotes", () => {
    const csv = buildCsv(
      ["a", "b"],
      [
        [1, "ok"],
        [2, 'say, "hi"'],
      ],
    );
    expect(csv).toContain("\"say, \"\"hi\"\"\"");
  });
});

describe("buildCsv formula safety", () => {
  it.each(["=SUM(A1)", "+1", "-1", "@cmd", "\tx"])("prefixes text starting with %j", (text) => {
    expect(buildCsv(["h"], [[text]])).toBe(`h\n'${text}\n`);
  });

  it("prefixes and quotes text starting with a carriage return", () => {
    expect(buildCsv(["h"], [["\rx"]])).toBe("h\n\"'\rx\"\n");
  });

  it("writes numbers unchanged, even negative ones", () => {
    expect(buildCsv(["h"], [[-500]])).toBe("h\n-500\n");
  });

  it("leaves ordinary text alone", () => {
    expect(buildCsv(["h"], [["Corner Shop"]])).toBe("h\nCorner Shop\n");
  });

  it("still quotes a prefixed cell that has a comma", () => {
    expect(buildCsv(["h"], [["=a,b"]])).toBe("h\n\"'=a,b\"\n");
  });
});
