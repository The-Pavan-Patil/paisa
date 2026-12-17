import { describe, expect, it } from "vitest";
import { readPayee } from "./payee";

const key = (text: string) => readPayee(text).key;

describe("readPayee", () => {
  it("gives one key to a payee, masked or not, over UPI or IMPS", () => {
    const keys = [
      "UPI-CORNER SHOP-SHOP@EXAMPLE-EXMP0000001-400001-THINGS",
      "UPI-CORNER SHOP-XXXX@EXAMPLE-EXMP0000001-400002-OTHER THINGS",
      "IMPS-400003-CORNER SHOP-EXMP-XXXX1234-THINGS",
    ].map(key);
    expect(keys).toEqual(["CORNER SHOP", "CORNER SHOP", "CORNER SHOP"]);
  });

  it("finds the name when the mask hides the @ too", () => {
    expect(key("UPI-CORNER SHOP-XXXXXX1234-EXMP0000001-400002-THINGS")).toBe("CORNER SHOP");
    expect(key("UPI-A-ONE STORES-XXXXXX1234-EXMP0000001-400002-THINGS")).toBe("A ONE STORES");
  });

  it("reads the party of a NEFT, in or out", () => {
    expect(readPayee("NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL-EXMPN1").name).toBe("EXAMPLE EMPLOYER");
    expect(key("NEFT DR-EXMP0000001-HOME OWNER-NETBANK, MUM-EXMPN2-RENT")).toBe("HOME OWNER");
  });

  it("keeps only the mandate of an ACH debit", () => {
    expect(key("ACH D- T0001-ABC123")).toBe(key("ACH D- T0001-XYZ789"));
    expect(key("ACH D- T0001-ABC123")).not.toBe(key("ACH D- T0002-ABC123"));
    expect(key("ACH D- T0001-ABC123")).toBe("ACH T0001");
  });

  it("drops only the last code of an ACH debit, so two payees of one bank stay apart", () => {
    expect(key("ACH D-EXMP0000001-FIRST FUND-400001")).not.toBe(key("ACH D-EXMP0000001-SECOND FUND-400001"));
  });

  it("keeps a hyphen in a payee's name", () => {
    expect(key("UPI-A-ONE STORES-SHOP@EXAMPLE-EXMP0000001-400009-PAY")).toBe("A ONE STORES");
    expect(key("IMPS-400003-A-ONE STORES-EXMP-XXXX1234-THINGS")).toBe("A ONE STORES");
  });

  it("leaves out a title, so one person has one key", () => {
    expect(readPayee("UPI-MRS. A B EXAMPLE-AB@EXAMPLE-EXMP0000001-400001-PAY")).toMatchObject({
      name: "A B EXAMPLE",
      key: "A B EXAMPLE",
    });
    expect(key("IMPS-400003-MR A B EXAMPLE-EXMP-XXXX1234-THINGS")).toBe("A B EXAMPLE");
    expect(key("UPI-MRINAL EXAMPLE-M@EXAMPLE-EXMP0000001-400001-PAY")).toBe("MRINAL EXAMPLE");
    expect(key("UPI-MS-EXAMPLE STORES-M@EXAMPLE-EXMP0000001-400001-PAY")).toBe("MS EXAMPLE STORES");
  });

  it("drops the card of a POS payment, however it is masked, and keeps the shop", () => {
    const keys = ["POS 400099XXXXXX1234 CAFE 99", "POS XXXXXXXXXXXX1234 CAFE 99", "POS 400099******1234 CAFE 99"].map(key);
    expect(keys).toEqual(["POS CAFE 99", "POS CAFE 99", "POS CAFE 99"]);
  });

  it("drops the date and time of a POS payment, so one shop has one key", () => {
    const keys = [
      "POS 400099XXXXXX1234 400012 05NOV26 10:15:30 EXAMPLE CITY BOOK SHOP",
      "POS 400099XXXXXX1234 400013 21DEC26 09:05:00 EXAMPLE CITY BOOK SHOP",
    ].map(key);
    expect(keys).toEqual(["POS EXAMPLE CITY BOOK SHOP", "POS EXAMPLE CITY BOOK SHOP"]);
  });

  it("drops digits and masks from any other text", () => {
    expect(key("TERM DEPOSIT 400010")).toBe("TERM DEPOSIT"); // not a POS payment
    expect(key("ATW-400099XXXXXX1234-EXAMPLE ROAD")).toBe(key("ATW-XXXXXXXXXXXX1234-EXAMPLE ROAD"));
  });

  it("has no key when nothing stable is left", () => {
    expect(key("400010")).toBeNull();
    expect(key("")).toBeNull();
    expect(key("UPI-SHOP@EXAMPLE-EXMP0000001-400001-PAY")).toBeNull();
    // Every payee hidden this way would share one key.
    expect(key("UPI-XXXXXXXX-XXXX@EXAMPLE-EXMP0000001-400001-PAY")).toBeNull();
    expect(key("UPI-COR****HOP-XXXX@EXAMPLE-EXMP0000001-400001-PAY")).toBeNull();
  });

  it("never puts the sender's note in the search text", () => {
    expect(readPayee("UPI-A FRIEND-FRIEND@EXAMPLE-EXMP0000001-400004-UBER").searchText).toBe("A FRIEND");
    expect(readPayee("IMPS-400004-A FRIEND-EXMP-XXXX1234-UBER").searchText).toBe("A FRIEND");
    expect(readPayee("NEFT DR-EXMP0000001-A FRIEND-NETBANK-UBER").searchText).toBe("A FRIEND");
    expect(readPayee("pos 1234 apple.com/bill").searchText).toBe("POS 1234 APPLE COM BILL");
  });
});
