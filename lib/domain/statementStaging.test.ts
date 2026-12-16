import { describe, expect, it } from "vitest";
import { parseHdfcXls, type ParsedTransaction } from "@/lib/parsers/hdfc-xls";
import { buildHdfcWorkbook, DECEMBER, type FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { buildStagingRows, looksLikeSalary, type SalaryContext } from "./statementStaging";

function parse(txns: FixtureTxn[], employerName: string | null = null) {
  const file = buildHdfcWorkbook({ txns, opening: 100000, from: "01/12/2026", to: "31/12/2026" });
  return parseHdfcXls(file, { employerName });
}
const credit = (text: string, deposit: number): ParsedTransaction =>
  parse([{ date: "04/12/26", text, deposit }]).transactions[0]!;

const none: SalaryContext = { salaryPaiseByMonth: {}, defaultSalaryPaise: null };
const december: SalaryContext = { salaryPaiseByMonth: { "2026-12": 8_500_000 }, defaultSalaryPaise: null };

describe("looksLikeSalary", () => {
  it("accepts the month's salary amount, with no employer set", () => {
    expect(looksLikeSalary(credit("NEFT CR-X-SOMEONE", 85000), december)).toBe(true);
    expect(looksLikeSalary(credit("NEFT CR-X-SOMEONE", 84999), december)).toBe(false);
  });

  it("accepts the word salary", () => {
    expect(looksLikeSalary(credit("NEFT CR-X-SOMEONE-SALARY NOV", 100), none)).toBe(true);
    expect(looksLikeSalary(credit("NEFT CR-X-SOMEONE-Salary_Nov", 100), none)).toBe(true);
  });

  it("does not accept the word inside another word", () => {
    expect(looksLikeSalary(credit("UPI-SALARYMAN CAFE-REFUND", 100), none)).toBe(false);
  });

  it("accepts what the parser recognised by employer name", () => {
    const [t] = parse([{ date: "04/12/26", text: "NEFT CR-X-EXAMPLE EMPLOYER-PAY", deposit: 10 }], "Example Employer").transactions;
    expect(looksLikeSalary(t!, none)).toBe(true);
  });

  it("never accepts a debit", () => {
    const [t] = parse([{ date: "04/12/26", text: "UPI-SALARY ADVANCE BACK", withdrawal: 85000 }]).transactions;
    expect(looksLikeSalary(t!, december)).toBe(false);
  });

  it("uses the default salary only when the month has none", () => {
    const t = credit("NEFT CR-X-SOMEONE", 90000);
    expect(looksLikeSalary(t, { salaryPaiseByMonth: {}, defaultSalaryPaise: 9_000_000 })).toBe(true);
    expect(looksLikeSalary(t, { ...december, defaultSalaryPaise: 9_000_000 })).toBe(false);
  });

  it("does not turn an own transfer into salary", () => {
    const rows = buildStagingRows(
      { ...parse([]), transactions: [{ ...credit("IMPS-1-X", 85000), suggestedType: "own_transfer" }] },
      { ...december, categoryIdByName: new Map() },
    );
    expect(rows[0]?.resolution_type).toBe("own_transfer");
  });
});

describe("buildStagingRows", () => {
  const ctx = { ...december, categoryIdByName: new Map([["shopping", "cat-1"]]) };

  it("gives every row its key and reference, in file order", () => {
    const rows = buildStagingRows(parse(DECEMBER), ctx);
    expect(rows).toHaveLength(DECEMBER.length);
    expect(new Set(rows.map((r) => r.dedup_key)).size).toBe(DECEMBER.length);
    expect(rows[1]).toMatchObject({
      txn_date: "2026-12-02",
      amount_paise: 2000,
      direction: "debit",
      bank_ref: "400002",
      dedup_key: "v2|2026-12-02|2000|debit|400002|1",
      narration_raw: "UPI-TEA STALL-Q111122223@YBL-PAYMENT",
      closing_balance_paise: 8_198_000,
      resolution_type: "expense",
    });
  });

  it("stages a recognised salary as salary", () => {
    const salary = buildStagingRows(parse(DECEMBER), ctx).filter((r) => r.resolution_type === "salary_credit");
    expect(salary).toHaveLength(1);
    expect(salary[0]).toMatchObject({ amount_paise: 8_500_000, detected_type: "salary_credit", resolved_category_name: "Salary" });
  });

  it("links a suggested category the owner has", () => {
    const rows = buildStagingRows(parse(DECEMBER), ctx);
    expect(rows.find((r) => r.narration_raw === "POS 1234 BOOK SHOP")).toMatchObject({
      resolved_category_name: "Shopping",
      suggested_category_id: "cat-1",
    });
    expect(rows[0]?.suggested_category_id).toBeNull();
  });

  it("marks an investment without a known fund as needing its name", () => {
    const rows = buildStagingRows(
      parse([
        { date: "05/12/26", text: "ACH D- T0001-SOME MANDATE", withdrawal: 1000 },
        { date: "06/12/26", text: "ACH D- T0002-PARAG PARIKH", withdrawal: 1000 },
      ]),
      ctx,
    );
    expect(rows.map((r) => r.staging_meta)).toEqual([
      { requires_fund_name: true, fund_name: null },
      { requires_fund_name: false, fund_name: "PARAG PARIKH" },
    ]);
  });
});
