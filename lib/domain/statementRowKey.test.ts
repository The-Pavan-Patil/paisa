import { describe, expect, it } from "vitest";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";
import { buildHdfcWorkbook, DECEMBER, type FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { assignRowKeys, toKeyableRow } from "./statementRowKey";

function rowsOf(txns: FixtureTxn[]) {
  const file = buildHdfcWorkbook({ txns, opening: 10000, from: "01/12/2026", to: "31/12/2026" });
  return parseHdfcXls(file).transactions.map(toKeyableRow);
}

describe("assignRowKeys", () => {
  it("names the date, amount, direction, reference and position", () => {
    const refund = { date: "2026-11-18", amountPaise: 12050, direction: "credit", bankRef: "577001" } as const;
    expect(assignRowKeys([refund])).toEqual(["v2|2026-11-18|12050|credit|577001|1"]);
  });

  it("ignores the bank text", () => {
    const row = { date: "02/12/26", ref: "0000000000400002", withdrawal: 20 };
    const shown = assignRowKeys(rowsOf([{ ...row, text: "UPI-TEA STALL-Q111122223@YBL" }]));
    const masked = assignRowKeys(rowsOf([{ ...row, text: "UPI-TEA STALL-***2223@YBL" }]));
    expect(shown).toHaveLength(1);
    expect(masked).toEqual(shown);
  });

  it("keeps two identical rows apart", () => {
    const row = { date: "07/12/26", text: "ATM CASH", withdrawal: 500 };
    expect(assignRowKeys(rowsOf([row, row]))).toEqual([
      "v2|2026-12-07|50000|debit|-|1",
      "v2|2026-12-07|50000|debit|-|2",
    ]);
  });

  it("gives a charge and its refund different keys", () => {
    const row = { date: "12/12/26", text: "POS 1234 BOOK SHOP", ref: "0000000000400006" };
    const keys = assignRowKeys(rowsOf([{ ...row, withdrawal: 120.5 }, { ...row, withdrawal: -120.5 }]));
    expect(new Set(keys).size).toBe(2);
  });

  it("adds each row once for any first part of a month, then the full month", () => {
    const rows = rowsOf(DECEMBER);
    expect(rows).toHaveLength(DECEMBER.length);
    for (let cut = 0; cut <= rows.length; cut++) {
      const seen = new Set([...assignRowKeys(rows.slice(0, cut)), ...assignRowKeys(rows)]);
      expect(seen.size).toBe(rows.length);
    }
  });
});
