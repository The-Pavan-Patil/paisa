import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseHdfcXls } from "../hdfc-xls";
import { buildHdfcWorkbook, type FixtureTxn } from "./hdfc-fixture";

function buildHdfcFixtureWorkbook(opts: { employerName: string }) {
  const rows: unknown[][] = [];
  rows[0] = ["HDFC BANK LTD — Account Statement"];
  rows[1] = ["Customer Name : Test User"];
  rows[2] = ["Statement from 01/05/2026 to 31/05/2026"];

  for (let i = 3; i < 20; i++) rows[i] = [];

  rows[20] = ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];
  rows[21] = [];

  rows[22] = ["2026-05-02", "UPI-RAVI KUMAR-ravi@okaxis-REF-NOTE", "", "", "", 8000, 8129];
  rows[23] = ["2026-05-03", "ACH D-HDFC0000123-PARAG PARIKH FLEX CAP-DIRECT", "", "", 7700, "", 429];
  rows[24] = ["2026-05-04", "POS 1234 0504 1200 MUMBAI NETFLIX ENTERTAINMENT", "", "", 295.78, "", 133.22];
  rows[25] = ["2026-05-04", "UPI-SENDER-sender@paytm-REF", "", "", "", 2400, 2533.22];
  rows[26] = ["2026-05-04", "POS 1234 0504 1400 MUMBAI NETFLIX INDIA", "", "", 2326.78, "", 206.44];
  rows[27] = ["2026-05-11", "IMPS-5098123456789-RANDOM SENDER-BANK-REF", "", "", "", 3800, 4006.44];
  rows[28] = [
    "2026-05-11",
    `NEFT CR-HDFC0000123-${opts.employerName}-SALARY MAY-NEFTREF`,
    "",
    "",
    "",
    63000,
    67006.44,
  ];
  rows[29] = [
    "2026-05-12",
    `NEFT CR-HDFC0000123-${opts.employerName}-SALARY ARREARS-NEFTREF`,
    "",
    "",
    "",
    15993,
    82999.44,
  ];

  rows[30] = ["*** END OF STATEMENT ***"];
  rows[31] = [];
  rows[32] = ["Opening Balance", "", "", "", "", "", 129, ""];
  rows[33] = ["Closing Balance", "", "", "", "", "", 82999.44, ""];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("parseHdfcXls", () => {
  const employerName = "ACME CORP";

  const expectedTransactions = [
    { date: "2026-05-02", direction: "credit", amount: 8000 },
    { date: "2026-05-03", direction: "debit", amount: 7700 },
    { date: "2026-05-04", direction: "debit", amount: 295.78 },
    { date: "2026-05-04", direction: "credit", amount: 2400 },
    { date: "2026-05-04", direction: "debit", amount: 2326.78 },
    { date: "2026-05-11", direction: "credit", amount: 3800 },
    { date: "2026-05-11", direction: "credit", amount: 63000 },
    { date: "2026-05-12", direction: "credit", amount: 15993 },
  ];

  it("reads every transaction, and sorts none of them", () => {
    const buf = buildHdfcFixtureWorkbook({ employerName });
    const parsed = parseHdfcXls(buf);

    expect(parsed.bankName.toUpperCase()).toContain("HDFC");
    expect(parsed.accountHolder).toContain("Test User");
    expect(parsed.transactions).toHaveLength(expectedTransactions.length);

    for (let i = 0; i < expectedTransactions.length; i++) {
      const a = parsed.transactions[i]!;
      const e = expectedTransactions[i]!;
      expect(a.date).toBe(e.date);
      expect(a.direction).toBe(e.direction);
      expect(a.amount).toBeCloseTo(e.amount, 2);
    }

    const totalDebits = parsed.transactions.filter((t) => t.direction === "debit").reduce((s, t) => s + t.amount, 0);
    const totalCredits = parsed.transactions.filter((t) => t.direction === "credit").reduce((s, t) => s + t.amount, 0);
    expect(totalDebits).toBeCloseTo(10322.56, 2);
    expect(totalCredits).toBeCloseTo(93193, 2);

    expect(Object.keys(parsed.transactions[0]!).sort()).toEqual([
      "amount", "bankRef", "closingBalanceSnapshot", "date", "direction", "merchantClean", "narrationRaw",
    ]);

    expect(parsed.openingBalance).toBeCloseTo(129, 2);
    expect(parsed.closingBalance).toBeCloseTo(82999.44, 2);
  });

  it("parses HDFC export with DD/MM/YY dates and asterisk separator row after header", () => {
    const rows: unknown[][] = [];
    rows[0] = ["HDFC BANK Ltd.                                      Page No .:   1"];
    for (let i = 1; i < 19; i++) rows[i] = [];
    rows[19] = ["********************************************************************************************************************************************************************************************"];
    rows[20] = ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];
    rows[21] = ["********", "**********************************", "************", "********", "******************", "******************", "******************"];
    rows[22] = ["02/05/26", "UPI-ASHA MENON-ASHA.MENON@EXAMPLE-REF", "", "02/05/26", "", 8000, 8129];
    rows[23] = ["03/05/26", "ACH D- T00001000000000001-MANDATE", "", "03/05/26", 7700, "", 429];
    rows[24] = [""];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const parsed = parseHdfcXls(buf);
    expect(parsed.transactions).toHaveLength(2);
    expect(parsed.transactions[0]?.date).toBe("2026-05-02");
    expect(parsed.transactions[1]?.date).toBe("2026-05-03");
  });
});

describe("parseHdfcXls on the real HDFC layout", () => {
  const base = {
    txns: [
      { date: "03/11/26", text: "UPI-CORNER SHOP-SHOP@EXAMPLE-PAYMENT", ref: "0000000000300001", withdrawal: 300 },
      { date: "09/11/26", text: "UPI-CORNER SHOP-SHOP@EXAMPLE-PAYMENT", ref: "0000000000300002", withdrawal: 100 },
      { date: "17/11/26", text: "POS 1234 CORNER SHOP", ref: "0000000000300003", withdrawal: 5.25 },
    ] satisfies FixtureTxn[],
    opening: 1000,
    from: "01/11/2026",
    to: "30/11/2026",
  };

  it("keeps the first transaction when there is no separator row", () => {
    const p = parseHdfcXls(buildHdfcWorkbook({ ...base, separator: false }));
    expect(p.transactions).toHaveLength(base.txns.length);
    expect(p.transactions[0]?.amount).toBe(300);
  });

  it("reads a negative withdrawal as a credit", () => {
    const ref = "0000000000577001";
    const p = parseHdfcXls(
      buildHdfcWorkbook({
        ...base,
        txns: [
          { date: "18/11/26", text: "POS 1234 BOOK SHOP", ref, withdrawal: 120.5 },
          { date: "18/11/26", text: "POS 1234 BOOK SHOP FEE", ref, withdrawal: 5.25 },
          { date: "18/11/26", text: "POS 1234 BOOK SHOP", ref, withdrawal: -120.5 },
        ],
      }),
    );
    expect(p.transactions.map((t) => [t.direction, t.amount])).toEqual([
      ["debit", 120.5],
      ["debit", 5.25],
      ["credit", 120.5],
    ]);
  });

  it("reads a negative deposit as a debit", () => {
    const p = parseHdfcXls(
      buildHdfcWorkbook({ ...base, txns: [{ date: "18/11/26", text: "INTEREST REVERSAL", deposit: -12 }] }),
    );
    expect(p.transactions.map((t) => [t.direction, t.amount])).toEqual([["debit", 12]]);
  });

  it("reads the bank reference without leading zeros, and null when it is all zeros", () => {
    const p = parseHdfcXls(
      buildHdfcWorkbook({
        ...base,
        txns: [
          { date: "18/11/26", text: "POS 1234 BOOK SHOP", ref: "0000000000577001", withdrawal: 120.5 },
          { date: "19/11/26", text: "ATM CASH", ref: "000000000000000", withdrawal: 500 },
        ],
      }),
    );
    expect(p.transactions.map((t) => t.bankRef)).toEqual(["577001", null]);
  });

  it("has no bank reference when the cell is blank", () => {
    const p = parseHdfcXls(
      buildHdfcWorkbook({ ...base, txns: [{ date: "18/11/26", text: "ATM CASH", withdrawal: 500 }] }),
    );
    expect(p.transactions[0]?.bankRef).toBeNull();
  });

  it("reads the stated range even when no transaction falls on its ends", () => {
    const p = parseHdfcXls(buildHdfcWorkbook(base));
    expect([p.statementFrom, p.statementTo]).toEqual(["2026-11-01", "2026-11-30"]);
  });

  it("reads balances and counts from the summary block", () => {
    const p = parseHdfcXls(buildHdfcWorkbook(base));
    expect(p.summary).toEqual({ opening: 1000, closing: 594.75, debitCount: 3, creditCount: 0 });
    expect([p.openingBalance, p.closingBalance]).toEqual([1000, 594.75]);
  });

  it("reads an opening balance of zero", () => {
    const p = parseHdfcXls(
      buildHdfcWorkbook({ ...base, opening: 0, txns: [{ date: "03/11/26", text: "CASH DEPOSIT", deposit: 50 }] }),
    );
    expect(p.summary).toEqual({ opening: 0, closing: 50, debitCount: 0, creditCount: 1 });
  });

  it("has no summary when the file does not state one", () => {
    const p = parseHdfcXls(buildHdfcWorkbook({ ...base, summary: false }));
    expect(p.summary).toBeNull();
    expect([p.openingBalance, p.closingBalance]).toEqual([null, null]);
  });

  describe("account holder", () => {
    const holderOf = (holder: string, ...address: string[]) =>
      parseHdfcXls(buildHdfcWorkbook({ ...base, holder, address })).accountHolder;

    it.each(["MR.", "MRS", "MS.", "MISS", "DR", "SMT", "SMT.", "SHRI", "M/S", "M/S."])(
      "is read from a cell of its own, without its title: %s",
      (title) => {
        expect(holderOf(`${title} A B EXAMPLE`, "FLAT 4 EXAMPLE HEIGHTS", "DR EXAMPLE ROAD")).toBe("A B EXAMPLE");
      },
    );

    it.each([
      "DR EXAMPLE ROAD", "DR. EXAMPLE RD WORLI", "SHRI EXAMPLE NAGAR", "MS EXAMPLE STREET", "DR EXAMPLE MARG",
      "SHRI EXAMPLE APARTMENTS", "DR EXAMPLE SALAI", "SHRI EXAMPLE CHOWK", "DR EXAMPLE, PUNE", "SHRI EXAMPLE 411001",
    ])("is not a line of the address: %s", (line) => {
      expect(holderOf("A B EXAMPLE", "FLAT 4 EXAMPLE HEIGHTS", line)).toBe("");
    });

    it("is read from its own label, and from no other", () => {
      expect(holderOf("Customer Name : MRS A B EXAMPLE")).toBe("A B EXAMPLE");
      expect(holderOf("Account Holder Name: A B EXAMPLE")).toBe("A B EXAMPLE");
      expect(holderOf("MRS A B EXAMPLE", "Branch Name : CAMP PUNE", "Nominee Name : SOMEONE ELSE")).toBe("A B EXAMPLE");
      expect(holderOf("A B EXAMPLE", "Branch Name : CAMP PUNE", "Nominee Name : SOMEONE ELSE")).toBe("");
    });

    it("is empty when no cell has a title, and is never taken from a transaction", () => {
      const txns = [{ date: "18/11/26", text: "MR SOMEONE ELSE", withdrawal: 5 }];
      expect(parseHdfcXls(buildHdfcWorkbook({ ...base, txns })).accountHolder).toBe("");
      expect(parseHdfcXls(buildHdfcWorkbook({ ...base, holder: "MRINAL ROAD BRANCH" })).accountHolder).toBe("");
    });
  });
});
