import { describe, expect, it } from "vitest";
import type { SortableRow } from "@/lib/sorting/sortRows";
import { answerOptions, outgoingFacts } from "./outgoing";

const OWN = ["MR TEST USER"];
const SWIGGY = "UPI-SWIGGY LIMITED-SWIGGY@EXAMPLE-EXMP0000001-400005-PAY";

let n = 0;
const debit = (narration: string, rupees = 500, over: Partial<SortableRow> = {}): SortableRow => ({
  id: `r${++n}`, date: "2026-12-05", direction: "debit", amountPaise: rupees * 100, narration, bankRef: null, ownAccount: false, ...over,
});

describe("outgoingFacts", () => {
  it.each([
    ["UPI", "UPI-CORNER SHOP-PAYTMQR281005@EXAMPLE-EXMP0000001-400005123456-LUNCH WITH RAVI", { how: "UPI", other_party: "CORNER SHOP", paid_by_shop_qr: true }],
    ["masked UPI", "UPI-CORNER SHOP-XXXXXX4321@EXAMPLE-EXMP0000001-400005123456-LUNCH", { how: "UPI", other_party: "CORNER SHOP", paid_by_shop_qr: false }],
    ["IMPS", "IMPS-400005123456-A FRIEND-EXMP-XXXXXXX1234-TRIP", { how: "IMPS", other_party: "A FRIEND" }],
    ["NEFT", "NEFT DR-EXMP0000001-EXAMPLE LANDLORD-RENT DEC-EXMPN12345678", { how: "NEFT", other_party: "EXAMPLE LANDLORD" }],
    ["card", "POS 400000XXXXXX1234 12345678 05NOV26 10:15:30 PUNE CORNER BAKERY", { how: "card at a shop", other_party: "PUNE CORNER BAKERY" }],
    ["ACH", "ACH D- EXAMPLE AMC-ABC1234567", { how: "automatic debit mandate", other_party: "EXAMPLE AMC" }],
  ])("sends only safe facts for %s", (_name, text, expected) => {
    const facts = outgoingFacts([debit(text, 1794)], OWN)!;
    expect(facts).toMatchObject({ ...expected, money: "out", amount_rupees_about: 1800, day_of_month: 5 });
    const sent = JSON.stringify({ ...facts, amount_rupees_about: 0 });
    expect(sent).not.toMatch(/@|\d{3,}|X{2,}|EXMP|1794|2026|LUNCH|RAVI|TRIP|RENT|USER/);
  });

  it("has these facts and no others", () => {
    expect(outgoingFacts([debit(SWIGGY, 45)], OWN)).toEqual({
      money: "out", how: "UPI", amount_rupees_about: 45, day_of_month: 5, other_party: "SWIGGY LIMITED",
      paid_by_shop_qr: false, payments_like_this_in_statement: 1,
    });
  });

  it.each([
    ["the owner's own name", "UPI-TEST USER-T@EXAMPLE-EXMP0000001-400005-X"],
    ["it written as one word", "UPI-TESTUSER-T@EXAMPLE-EXMP0000001-400005-X"],
    ["a hidden name", "UPI-XXXXXXXX-T@EXAMPLE-EXMP0000001-400005-X"],
    ["a phone number as the name", "UPI-9876543210-T@EXAMPLE-EXMP0000001-400005-X"],
    ["a layout it does not know", "50100012345678-TPT-DINNER WITH RAVI-A FRIEND"],
    ["a NEFT layout it does not know", "NEFT A FRIEND DINNER WITH RAVI"],
    ["a UPI ID in the name", "IMPS-400005-RAVI.K@EXAMPLE-EXMP-XXXXXXX1234-TRIP"],
    ["a card payment with a UPI ID", "POS 400000XXXXXX1234 RAVI@EXAMPLE"],
    ["a mandate that is only a number", "ACH D- T0001-ABC123"],
    // The mask hid the UPI ID, so the name seems to run until the @ in the note.
    ["a note with an @ in it", "UPI-CORNER SHOP-XXXX4321-EXMP0000001-400005-LUNCH WITH RAVI-HOME@EXAMPLE"],
    ["a note with an @ in it, without a bank code", "UPI-CORNER SHOP-CORNERSHOP-EXAMPLE-400005123456-LUNCH WITH RAVI-R@EXAMPLE"],
    ["a NEFT payment without a bank code, where the note can be the name", "NEFT DR-A FRIEND-LUNCH WITH RAVI-N123"],
    ["an IMPS payment without a reference", "IMPS-A FRIEND-LUNCH WITH RAVI-EXMP-XXXXXXX1234-X"],
    ["a name of which only a letter or two is left", "UPI-D-MART-R@EXAMPLE-EXMP0000001-1-X"],
    ["an initial that is left of the owner's name", "UPI-K TEST USER-R@EXAMPLE-EXMP0000001-1-X"],
  ])("sends nothing for %s", (_name, text) => {
    expect(outgoingFacts([debit(text)], OWN)).toBeNull();
  });

  it("sends nothing when the owner's name is not known", () => {
    expect(outgoingFacts([debit(SWIGGY)], ["", " "])).toBeNull();
    expect(outgoingFacts([debit(SWIGGY)], ["12345"])).toBeNull();
    expect(outgoingFacts([debit(SWIGGY)], [])).toBeNull();
  });

  it.each([
    ["the owner's surname in a relative's name", "UPI-RAVI USER-R@EXAMPLE-EXMP0000001-1-X", "RAVI"],
    ["the owner's name inside another word", "UPI-SUPERTESTUSERS SHOP-R@EXAMPLE-EXMP0000001-1-X", "SHOP"],
    ["words with a digit", "UPI-SHOP24 CORNER 9876543210-R@EXAMPLE-EXMP0000001-1-X", "CORNER"],
    ["masked parts", "UPI-COXXXXXER SHOP XX-R@EXAMPLE-EXMP0000001-1-X", "SHOP"],
    ["the first part of a UPI ID with a dash", "UPI-CORNER SHOP-RAVI-KUMAR@EXAMPLE-EXMP0000001-1-X", "CORNER SHOP"],
  ])("leaves out %s", (_name, text, left) => {
    expect(outgoingFacts([debit(text)], OWN)).toMatchObject({ other_party: left });
  });

  it("keeps a name with a dash that cannot be a UPI ID", () => {
    const facts = outgoingFacts([debit("UPI-A-ONE STORE-R@EXAMPLE-EXMP0000001-1-X")], OWN);
    expect(facts).toMatchObject({ other_party: "A ONE STORE" });
  });

  it("does not take a title for the owner's name, and knows a short name written as one word", () => {
    const mission = debit("UPI-CITY MISSION-R@EXAMPLE-EXMP0000001-1-X");
    expect(outgoingFacts([mission], ["MISS TEST USER"])).toMatchObject({ other_party: "CITY MISSION" });
    expect(outgoingFacts([debit("UPI-RAMSEN-R@EXAMPLE-EXMP0000001-1-X")], ["RAM SEN"])).toBeNull();
  });

  describe("finds the owner's name", () => {
    const left = (name: string, own: string) =>
      outgoingFacts([debit(`UPI-${name}-R@EXAMPLE-EXMP0000001-1-X`)], [own])?.other_party ?? null;

    it.each([
      ["cut short by the bank", "VENKATESH SUBRAM", "MR VENKATESH SUBRAMANIAN"],
      ["shortened", "VENKAT SUBRAMANIAN", "MR VENKATESH SUBRAMANIAN"],
      ["split in two", "VENKATESH SUBRA MANIAN", "MR VENKATESH SUBRAMANIAN"],
      ["split and cut short", "VENKATESH SUBRA MANI", "MR VENKATESH SUBRAMANIAN"],
      ["with one word in two", "SAI KUMAR REDDY", "MR SAIKUMAR REDDY"],
      ["with two words in one", "SAIKUMAR REDDY", "MR SAI KUMAR REDDY"],
      ["joined in another order", "SENRAM", "MR RAM SEN"],
      ["joined without the initial", "RAMSEN", "MR RAM K SEN"],
      ["joined with the initial", "RAMKSEN", "MR RAM K SEN"],
      ["joined and cut short", "VENKATESHSUBRA", "MR VENKATESH SUBRAMANIAN"],
    ])("%s", (_how, name, own) => {
      expect(left(name, own)).toBeNull();
      expect(left(`${name} STORES`, own)).toBe("STORES");
    });

    it("and leaves other names alone", () => {
      expect(left("RAVI KUMAR TRADERS", "MR ASHOK KUMAR")).toBe("RAVI TRADERS");
      expect(left("SAI TRADERS", "MR SAIKUMAR REDDY")).toBe("SAI TRADERS");
      expect(left("ROOM SERVICE", "MR OM SEN")).toBe("ROOM SERVICE");
    });
  });

  it.each([
    [1794, 1800], [45, 45], [123_456, 120_000], [99.6, 100], [995, 1000], [0.4, 0],
  ])("rounds ₹%s to %s", (rupees, about) => {
    expect(outgoingFacts([debit(SWIGGY, rupees)], OWN)).toMatchObject({ amount_rupees_about: about });
  });

  it("takes the amount and the day from the latest payment, and counts all", () => {
    const rows = [debit(SWIGGY, 100, { date: "2026-12-21" }), debit(SWIGGY, 900, { date: "2026-12-02" })];
    expect(outgoingFacts(rows, OWN)).toMatchObject({
      amount_rupees_about: 100, day_of_month: 21, payments_like_this_in_statement: 2,
    });
  });

  it.each([
    "PAYTMQR281005", "PAYTM-4412", "PAYTM.S1ABC", "BHARATPE.90", "Q123456789", "GPAY-1123", "PHONEPEMERCHANT1", "MAB.03",
    "VYAPAR.17", "GETEPAY.X", "RAZORPAY.X", "RZP.X", "PAYU.X", "CASHFREE.X", "EZETAP.X", "PINELABS.X", "BILLDESK.X",
  ])("knows the shop QR code %s", (id) => {
    const facts = outgoingFacts([debit(`UPI-CORNER SHOP-${id}@EXAMPLE-EXMP0000001-400005-X`)], OWN);
    expect(facts).toMatchObject({ other_party: "CORNER SHOP", paid_by_shop_qr: true });
  });

  it.each(["QUEEN@EXAMPLE", "RAVI.PAYTMQR@EXAMPLE", "GPAYUSER@EXAMPLE"])("does not take %s for one", (id) => {
    const facts = outgoingFacts([debit(`UPI-CORNER SHOP-${id}-EXMP0000001-400005-PAYTMQR1`)], OWN);
    expect(facts).toMatchObject({ paid_by_shop_qr: false });
  });
});

describe("answerOptions", () => {
  const options = (names: string[], own = OWN) => answerOptions(names.map((name, i) => ({ id: `c${i}`, name })), own);

  it("offers only safe categories", () => {
    const names = ["Food", "other", "Pets", "Mum 9876543210", "Mum 98 76 54", "Flat 987-654", "User's trips", "me@example", "Investment", "cannot tell"];
    expect(options(names).map((o) => o.label)).toEqual(["Food", "Pets", "Investment", "Own transfer", "Cannot tell"]);
  });

  it("says what each one means, and what it stands for", () => {
    expect(options(["food", "Pets"])).toEqual([
      { label: "food", description: "Eating out, food delivery, groceries, tea stalls", kind: "category", categoryId: "c0" },
      { label: "Pets", description: "Spending the owner calls this", kind: "category", categoryId: "c1" },
      { label: "Investment", description: "Mutual funds, SIPs, shares, gold, fixed deposits", kind: "investment", categoryId: null },
      { label: "Own transfer", description: "Moved to the owner's own other account", kind: "own_transfer", categoryId: null },
      {
        label: "Cannot tell", description: "The facts do not show what it was for, for example an unnamed person",
        kind: "cannot_tell", categoryId: null,
      },
    ]);
  });

  it("describes only the categories it knows", () => {
    expect(options(["constructor"])[0]).toMatchObject({ description: "Spending the owner calls this" });
  });

  it("leaves out the owner's name also when it is split or short, and always keeps a common category", () => {
    const names = ["Rent", "Sai Kumar", "Saikum personal", "Trips"];
    expect(options(names, ["SAIKUMAR RENTALA"]).map((o) => o.label).slice(0, -3)).toEqual(["Rent", "Trips"]);
  });

  it("does not take the 's of a category for the owner's initial", () => {
    expect(options(["Kid's things"], ["S KUMAR"])[0]).toMatchObject({ label: "Kid's things" });
  });
});
