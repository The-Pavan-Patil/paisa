import { describe, expect, it } from "vitest";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";
import { buildHdfcWorkbook, DECEMBER, type FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { buildStagingRows } from "./statementStaging";

const parse = (txns: FixtureTxn[]) =>
  parseHdfcXls(buildHdfcWorkbook({ txns, opening: 100000, from: "01/12/2026", to: "31/12/2026" }));
const ownAccount = (text: string, ownNames: string[]) =>
  buildStagingRows(parse([{ date: "04/12/26", text, withdrawal: 100 }]), ownNames)[0]!.staging_meta.own_account;

describe("buildStagingRows", () => {
  it("gives every row its key and reference, in file order, and stores only facts", () => {
    const rows = buildStagingRows(parse(DECEMBER), []);
    expect(rows).toHaveLength(DECEMBER.length);
    expect(new Set(rows.map((r) => r.dedup_key)).size).toBe(DECEMBER.length);
    expect(rows[1]).toEqual({
      txn_date: "2026-12-02",
      amount_paise: 2000,
      direction: "debit",
      bank_ref: "400002",
      dedup_key: "v2|2026-12-02|2000|debit|400002|1",
      narration_raw: "UPI-TEA STALL-Q111122223@YBL-PAYMENT",
      normalized_merchant: "UPI from Tea Stall",
      closing_balance_paise: 8_198_000,
      resolution_type: "pending",
      staging_meta: { own_account: false },
    });
  });

  describe("own_account", () => {
    const upi = (name: string) => `UPI-${name}-SOMEONE@EXAMPLE-EXMP0000001-400001-PAY`;

    it("recognises the owner's full name once in the text, with or without a title", () => {
      expect(ownAccount(upi("MR A B EXAMPLE"), ["A B EXAMPLE"])).toBe(true);
      expect(ownAccount(upi("A B EXAMPLE"), ["MR. A B Example"])).toBe(true);
      expect(ownAccount(upi("EXAMPLE A B"), ["A B EXAMPLE"])).toBe(true);
    });

    it("needs every word of one name", () => {
      expect(ownAccount(upi("A EXAMPLE"), ["A B EXAMPLE"])).toBe(false);
      expect(ownAccount(upi("A B EXAMPLES"), ["A B EXAMPLE"])).toBe(false);
      expect(ownAccount(upi("A B EXAMPLE"), ["SOMEONE ELSE", "A B EXAMPLE"])).toBe(true);
    });

    it("needs nothing but that name, because families and firms carry it too", () => {
      for (const other of ["SITA A B EXAMPLE", "A B EXAMPLE AND SONS TRADERS", "KIRAN A B EXAMPLE"]) {
        expect(ownAccount(upi(other), ["A B EXAMPLE"])).toBe(false);
      }
      expect(ownAccount(upi("A B EXAMPLE"), ["A EXAMPLE"])).toBe(false);
      expect(ownAccount(upi("A B EXAMPLE"), ["A EXAMPLE", "A B EXAMPLE"])).toBe(true);
    });

    it("ignores a name of one word, because it would match strangers", () => {
      expect(ownAccount(upi("SOMEONE EXAMPLE"), ["EXAMPLE"])).toBe(false);
      expect(ownAccount(upi("SOMEONE EXAMPLE"), ["MR EXAMPLE", ""])).toBe(false);
      expect(ownAccount(upi("EXAMPLE"), ["EXAMPLE"])).toBe(false);
    });

    it("does not look in the note", () => {
      expect(ownAccount("UPI-A FRIEND-F@EXAMPLE-EXMP0000001-400001-FOR A B EXAMPLE", ["A B EXAMPLE"])).toBe(false);
    });

    it("recognises SELF TO SELF", () => {
      expect(ownAccount("IB FUNDS TRANSFER SELF TO SELF", [])).toBe(true);
      expect(ownAccount("MYSELF TO SELFRIDGES", [])).toBe(false);
    });
  });
});
