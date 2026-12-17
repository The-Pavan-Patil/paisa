import { describe, expect, it } from "vitest";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";
import { buildHdfcWorkbook } from "@/lib/parsers/__tests__/hdfc-fixture";
import { checkStatement } from "./statementCheck";

const ref = "0000000000577001";
const refundMonth = parseHdfcXls(
  buildHdfcWorkbook({
    opening: 1000,
    from: "01/11/2026",
    to: "30/11/2026",
    txns: [
      { date: "18/11/26", text: "POS 1234 BOOK SHOP", ref, withdrawal: 120.5 },
      { date: "18/11/26", text: "POS 1234 BOOK SHOP FEE", ref, withdrawal: 5.25 },
      { date: "18/11/26", text: "POS 1234 BOOK SHOP", ref, withdrawal: -120.5 },
    ],
  }),
);

describe("checkStatement", () => {
  it("is ok when every row was read, including a refund", () => {
    expect(checkStatement(refundMonth)).toEqual({ status: "ok" });
  });

  it("is unknown when the file has no summary", () => {
    expect(checkStatement({ ...refundMonth, summary: null })).toEqual({ status: "unknown" });
  });

  it("reports the difference when a row is missing", () => {
    expect(checkStatement({ ...refundMonth, transactions: refundMonth.transactions.slice(1) })).toEqual({
      status: "mismatch",
      differencePaise: -12050,
      rowsRead: 2,
      rowsListed: 3,
      rowsOutside: 0,
    });
  });

  it("reports missing rows that cancel out", () => {
    const onlyFee = refundMonth.transactions.filter((t) => t.amount === 5.25);
    expect(checkStatement({ ...refundMonth, transactions: onlyFee })).toEqual({
      status: "mismatch",
      differencePaise: 0,
      rowsRead: 1,
      rowsListed: 3,
      rowsOutside: 0,
    });
  });

  it("checks balances alone when the file states no counts", () => {
    const summary = { ...refundMonth.summary!, debitCount: null };
    expect(checkStatement({ ...refundMonth, summary })).toEqual({ status: "ok" });
    expect(checkStatement({ ...refundMonth, transactions: refundMonth.transactions.slice(1), summary })).toEqual({
      status: "mismatch",
      differencePaise: -12050,
      rowsRead: 2,
      rowsListed: null,
      rowsOutside: 0,
    });
  });

  // A row's date decides its month, so a date read wrongly would file it in the wrong one.
  it("counts rows dated outside the statement's own range", () => {
    const [first, ...rest] = refundMonth.transactions;
    for (const date of ["2026-10-31", "2026-12-01"]) {
      const transactions = [{ ...first!, date }, ...rest];
      const outside = { status: "mismatch", differencePaise: 0, rowsRead: 3, rowsOutside: 1 };
      expect(checkStatement({ ...refundMonth, transactions })).toEqual({ ...outside, rowsListed: 3 });
      expect(checkStatement({ ...refundMonth, transactions, summary: null })).toEqual({ ...outside, rowsListed: null });
    }
  });

  it("accepts rows on the first and last day", () => {
    const transactions = refundMonth.transactions.map((t, i) => ({ ...t, date: i ? "2026-11-30" : "2026-11-01" }));
    expect(checkStatement({ ...refundMonth, transactions })).toEqual({ status: "ok" });
  });
});
