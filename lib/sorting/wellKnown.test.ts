import { describe, expect, it } from "vitest";
import { readPayee } from "./payee";
import { wellKnown } from "./wellKnown";

const known = (text: string) => wellKnown(readPayee(text).searchText);

describe("wellKnown", () => {
  it("does not sort by the sender's note", () => {
    expect(known("UPI-A FRIEND-FRIEND@EXAMPLE-EXMP0000001-400004-UBER AND SWIGGY")).toBeNull();
  });

  it.each([
    ["FD THROUGH NET BANKING DEPOSIT", "investment_debit", null, false],
    ["UPI-SWIGGY LIMITED-SWIGGY@EXAMPLE-EXMP0000001-400005-PAY", "expense", "Food", true],
    ["ACH D- ICICI PRUDENTIAL LIFE-400006", "expense", "Insurance", true],
    ["ACH D- BAJAJ FINANCE LTD-400007", "expense", "Loan EMI", true],
    ["POS 400099XXXXXX1234 APPLE.COM/BILL", "expense", "Subscriptions", true],
    ["UPI-GROWW-GROWW@EXAMPLE-EXMP0000001-400008-PAY", "investment_debit", null, false],
    ["ACH D- ICICI PRUDENTIAL-400006", "investment_debit", null, false],
    ["UPI-CRED CLUB-CRED@EXAMPLE-EXMP0000001-400005-PAY", "expense", "Credit card", true],
    ["ATM CASH EXAMPLE ROAD", "expense", "Cash", true],
    ["SMS CHARGES 400011", "expense", "Bank charges", true],
    ["UPI-TATA 1MG-PAY@EXAMPLE-EXMP0000001-400005-PAY", "expense", "Health", true],
    ["UPI-BOOKMYSHOW-PAY@EXAMPLE-EXMP0000001-400005-PAY", "expense", "Entertainment", true],
    ["UPI-UBER INDIA-PAY@EXAMPLE-EXMP0000001-400005-PAY", "expense", "Travel", true],
    ["POS 400099XXXXXX1234 DECATHLON", "expense", "Shopping", true],
    ["POS 400099XXXXXX1234 400012 05NOV26 10:15:30 EXAMPLE CITY AMAZONIN", "expense", "Shopping", true],
    ["UPI-AIRTEL-PAY@EXAMPLE-EXMP0000001-400005-PAY", "expense", "Utilities", true],
  ])("%s", (text, type, category, sure) => {
    expect(known(text)).toMatchObject({ type, category, sure });
  });

  it("matches whole words only", () => {
    expect(wellKnown("CREDENCE STORES")).toBeNull(); // not CRED
    expect(wellKnown("KOLAM CRAFTS")).toBeNull(); // not OLA
    expect(wellKnown("TERM DEPOSIT")).toBeNull();
  });

  it("prefers the longest name", () => {
    expect(wellKnown("AMAZON PAY CREDIT CARD")).toMatchObject({ category: "Credit card" });
  });

  it("names what it matched, to show the owner", () => {
    expect(wellKnown("SWIGGY LIMITED")?.name).toBe("Swiggy");
    expect(wellKnown("APPLE COM BILL")?.name).toBe("Apple.com/bill");
  });
});
