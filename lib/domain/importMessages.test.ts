import { describe, expect, it } from "vitest";
import type { AskProgress } from "./askLoop";
import {
  aiProgressText,
  alsoChangeText,
  batchPeriodText,
  correctionResultText,
  reviewCountText,
  salaryQuestionText,
  saveResultText,
  statementCheckText,
  uploadSummaryText,
  type UploadResult,
} from "./importMessages";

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
    expect(statementCheckText({ status: "mismatch", differencePaise: 12050, rowsRead: 56, rowsListed: 57, rowsOutside: 0 })).toBe(
      "Some rows may be missing. The bank lists 57 rows and Paisa read 56. The balances differ by ₹120.50.",
    );
  });

  it("leaves out the row count when the bank gives none, or it agrees", () => {
    const text = "Some rows may be missing. The balances differ by ₹120.50.";
    expect(statementCheckText({ status: "mismatch", differencePaise: -12050, rowsRead: 56, rowsListed: null, rowsOutside: 0 })).toBe(text);
    expect(statementCheckText({ status: "mismatch", differencePaise: -12050, rowsRead: 56, rowsListed: 56, rowsOutside: 0 })).toBe(text);
  });

  it("leaves out the balances when they agree", () => {
    expect(statementCheckText({ status: "mismatch", differencePaise: 0, rowsRead: 55, rowsListed: 57, rowsOutside: 0 })).toBe(
      "Some rows may be missing. The bank lists 57 rows and Paisa read 55.",
    );
  });

  it("warns about rows dated outside the statement", () => {
    const check = { status: "mismatch", differencePaise: 0, rowsRead: 57, rowsListed: 57 } as const;
    expect(statementCheckText({ ...check, rowsOutside: 1 })).toBe(
      "1 row is dated outside this statement's dates. Check its date before saving.",
    );
    expect(statementCheckText({ ...check, rowsRead: 56, rowsOutside: 2 })).toBe(
      "Some rows may be missing. The bank lists 57 rows and Paisa read 56. 2 rows are dated outside this statement's dates. Check their dates before saving.",
    );
  });

  it("admits when it could not check", () => {
    expect(statementCheckText({ status: "unknown" })).toBe(
      "Paisa could not check this file for missing rows, because it has no summary.",
    );
  });
});

describe("saveResultText", () => {
  const saved = { status: "saved", saved: 41, leftOut: 3, waiting: 12, salary: [] } as const;
  const withSalary = (outcome: "set" | "confirmed" | "kept" | "updated" | "extra_credit") =>
    saveResultText({ ...saved, saved: 1, leftOut: 0, waiting: 0, salary: [{ month: "2026-11", outcome }] });

  it("counts what was saved, left out and still waiting", () => {
    expect(saveResultText({ ...saved, salary: [{ month: "2026-11", outcome: "confirmed" }] })).toBe(
      "41 rows saved, 3 left out. 12 still waiting. Salary for November 2026 matches the statement.",
    );
  });

  it("leaves out what did not happen", () => {
    expect(saveResultText({ ...saved, saved: 0, waiting: 0, salary: [] })).toBe("3 rows left out.");
    expect(saveResultText({ ...saved, saved: 0, leftOut: 0, waiting: 0, salary: [] })).toBe("Nothing new to save.");
  });

  it("says what happened to the salary", () => {
    expect(withSalary("extra_credit")).toBe(
      "1 row saved. November 2026 already has a salary, so the second one was added as extra credit.",
    );
    expect(withSalary("set")).toBe("1 row saved. Salary for November 2026 was set from the statement.");
    expect(withSalary("updated")).toBe("1 row saved. Salary for November 2026 was changed to the statement's amount.");
    expect(withSalary("kept")).toBe(
      "1 row saved. Your salary for November 2026 was kept, and the statement's amount was not added.",
    );
  });

  it("says when an earlier salary row became extra credit", () => {
    expect(
      saveResultText({
        ...saved,
        saved: 1,
        leftOut: 0,
        waiting: 0,
        salary: [{ month: "2026-11", outcome: "set", movedPaise: 450_000 }],
      }),
    ).toBe("1 row saved. Salary for November 2026 was set from the statement. The ₹4,500 saved earlier is now extra credit.");
  });
});

describe("reviewCountText", () => {
  it.each([
    [71, 7, 6, "71 to save, 7 to leave out. 6 still need you."],
    [71, 7, 1, "71 to save, 7 to leave out. 1 still needs you."],
    [71, 7, 0, "71 to save, 7 to leave out."],
    [71, 0, 6, "71 to save. 6 still need you."],
    [0, 7, 6, "7 to leave out. 6 still need you."],
    [0, 0, 6, "Nothing ticked yet. 6 still need you."],
    [0, 0, 0, "Nothing ticked yet."],
  ])("counts %i to save, %i to leave out and %i open", (save, leaveOut, needYou, text) => {
    expect(reviewCountText({ save, leaveOut, needYou })).toBe(text);
  });
});

describe("aiProgressText", () => {
  it.each([
    [{ state: "working", left: 12 }, "Sorting 12 new payees…"],
    [{ state: "working", left: 1 }, "Sorting 1 new payee…"],
    [{ state: "stopped", left: 12 }, "12 payees could not be sorted by AI."],
    [{ state: "stopped", left: 1 }, "1 payee could not be sorted by AI."],
    [{ state: "no_name", left: 3 }, "3 payees could not be sorted by AI, because Paisa does not know your full name. Add it in Settings."],
    [{ state: "done", left: 0 }, null],
  ] satisfies [AskProgress, string | null][])("says how the sorting goes: %j", (progress, text) => {
    expect(aiProgressText(progress)).toBe(text);
  });
});

describe("salaryQuestionText", () => {
  it("shows both amounts", () => {
    expect(salaryQuestionText({ month: "2026-11", currentPaise: 8_200_000, statementPaise: 8_500_000 })).toBe(
      "Your salary for November 2026 is ₹82,000. The statement shows ₹85,000.",
    );
  });
});

describe("batchPeriodText", () => {
  it("shows the statement's dates, or the old month when there are none", () => {
    expect(batchPeriodText({ statement_from: "2026-11-01", statement_to: "2026-11-30", month: "2026-12-01" })).toBe(
      "1 Nov to 30 Nov 2026",
    );
    expect(batchPeriodText({ statement_from: null, statement_to: null, month: "2026-10-01" })).toBe("October 2026");
    expect(batchPeriodText({ statement_from: null, statement_to: null, month: null })).toBe("—");
  });
});

describe("correcting a saved payment", () => {
  it.each([
    [{ open: 3, closed: 0 }, "Also change 3 other payments"],
    [{ open: 1, closed: 0 }, "Also change 1 other payment"],
    [{ open: 3, closed: 2 }, "Also change 3 other payments. 2 more are in closed months and stay as they are."],
    [{ open: 3, closed: 1 }, "Also change 3 other payments. 1 more is in a closed month and stays as it is."],
    [{ open: 0, closed: 1 }, "1 other payment is in a closed month and stays as it is."],
    [{ open: 0, closed: 2 }, "2 other payments are in closed months and stay as they are."],
    [{ open: 0, closed: 0 }, null],
  ])("offers the other payments: %j", (others, text) => {
    expect(alsoChangeText(others)).toBe(text);
  });

  it.each([
    [{ changed: 0, closedOthers: 0, remembered: false }, "Nothing to change."],
    [{ changed: 0, closedOthers: 0, remembered: true }, "Remembered for next time."],
    [{ changed: 1, closedOthers: 0, remembered: true }, "1 payment changed."],
    [{ changed: 4, closedOthers: 2, remembered: false }, "4 payments changed. 2 in closed months were not."],
    [{ changed: 1, closedOthers: 1, remembered: false }, "1 payment changed. 1 in a closed month was not."],
  ])("says what a correction did: %j", (result, text) => {
    expect(correctionResultText(result)).toBe(text);
  });
});
