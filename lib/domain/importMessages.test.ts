import { describe, expect, it } from "vitest";
import { statementCheckText, uploadSummaryText, type UploadResult } from "./importMessages";

const result: UploadResult = {
  batchId: "b1",
  from: "2026-12-01",
  to: "2026-12-31",
  total: 57,
  new: 41,
  repeats: 16,
  waiting: [],
  check: { status: "ok" },
};

describe("uploadSummaryText", () => {
  it("counts new and repeated rows", () => {
    expect(uploadSummaryText(result)).toBe("1 Dec to 31 Dec 2026: 57 rows. 41 new, 16 already in Paisa.");
  });

  it("says so when nothing is new", () => {
    expect(uploadSummaryText({ ...result, new: 0, repeats: 57 })).toBe(
      "1 Dec to 31 Dec 2026: nothing new. All 57 rows are already in Paisa.",
    );
    expect(uploadSummaryText({ ...result, total: 1, new: 0, repeats: 1 })).toBe(
      "1 Dec to 31 Dec 2026: nothing new. The only row is already in Paisa.",
    );
  });

  it("says so when everything is new", () => {
    expect(uploadSummaryText({ ...result, new: 57, repeats: 0 })).toBe("1 Dec to 31 Dec 2026: 57 rows, all new.");
    expect(uploadSummaryText({ ...result, total: 1, new: 1, repeats: 0 })).toBe("1 Dec to 31 Dec 2026: 1 new row.");
  });

  it("names both years when the statement crosses one", () => {
    expect(uploadSummaryText({ ...result, from: "2026-12-15", to: "2027-01-14" })).toContain(
      "15 Dec 2026 to 14 Jan 2027:",
    );
  });
});

describe("statementCheckText", () => {
  it("has nothing to say when the file is complete", () => {
    expect(statementCheckText({ status: "ok" })).toBeNull();
  });

  it("reports missing rows and the difference", () => {
    expect(statementCheckText({ status: "mismatch", differencePaise: 12050, rowsRead: 56, rowsListed: 57 })).toBe(
      "Some rows may be missing. The bank lists 57 rows and Paisa read 56. The balances differ by ₹120.50.",
    );
  });

  it("leaves out the row count when the bank gives none, or it agrees", () => {
    const text = "Some rows may be missing. The balances differ by ₹120.50.";
    expect(statementCheckText({ status: "mismatch", differencePaise: -12050, rowsRead: 56, rowsListed: null })).toBe(text);
    expect(statementCheckText({ status: "mismatch", differencePaise: -12050, rowsRead: 56, rowsListed: 56 })).toBe(text);
  });

  it("leaves out the balances when they agree", () => {
    expect(statementCheckText({ status: "mismatch", differencePaise: 0, rowsRead: 55, rowsListed: 57 })).toBe(
      "Some rows may be missing. The bank lists 57 rows and Paisa read 55.",
    );
  });

  it("admits when it could not check", () => {
    expect(statementCheckText({ status: "unknown" })).toBe(
      "Paisa could not check this file for missing rows, because it has no summary.",
    );
  });
});
