import { describe, expect, it } from "vitest";
import { matchSips, type Sip, type SipDebit } from "./sip";
import { SIP_DATE_CASES } from "./sip-date-cases";

const sip = (holdingId: string, over: Partial<Sip> = {}): Sip => ({
  holdingId,
  name: holdingId,
  amountPaise: 500_000,
  day: 5,
  payeeKey: null,
  ...over,
});
/** `on` is a December day or a full date. */
const debit = (id: string, on: number | string = 5, over: Partial<SipDebit> = {}): SipDebit => ({
  id,
  date: typeof on === "string" ? on : `2026-12-${String(on).padStart(2, "0")}`,
  amountPaise: 500_000,
  payeeKey: "K1",
  ...over,
});
const match = (debits: SipDebit[], sips: Sip[], saved: { holdingId: string; date: string }[] = []) =>
  Object.fromEntries(matchSips(debits, sips, saved));
const sure = (holdingId: string) => ({ kind: "sure", holdingId });
const firstTime = (holdingId: string) => ({ kind: "first_time", holdingId });
const changed = (holdingId: string) => ({ kind: "amount_changed", holdingId });

describe("matchSips", () => {
  it.each(SIP_DATE_CASES)("SIP day $day, debit on $date: $fits", ({ day, date, fits }) => {
    expect(match([debit("x", date)], [sip("A", { day })])).toEqual(fits ? { x: firstTime("A") } : {});
  });

  it("takes one debit per SIP date, counting the saved ones", () => {
    expect(match([debit("x", 7)], [sip("A")], [{ holdingId: "A", date: "2026-12-05" }])).toEqual({});
    expect(match([debit("x", "2027-01-05")], [sip("A")], [{ holdingId: "A", date: "2026-12-05" }])).toEqual({
      x: firstTime("A"),
    });
    expect(match([debit("x", 7)], [sip("A")], [{ holdingId: "B", date: "2026-12-05" }])).toEqual({ x: firstTime("A") });
  });

  it("does not match another amount or another payee", () => {
    expect(match([debit("x", 5, { amountPaise: 500_001, payeeKey: "K2" })], [sip("A")])).toEqual({});
    expect(match([debit("x", 5, { payeeKey: "K2" })], [sip("A", { payeeKey: "K1" })])).toEqual({});
    expect(match([debit("x", 5, { payeeKey: null })], [sip("A", { payeeKey: "K1" })])).toEqual({});
  });

  it("is sure only once the SIP has that payee", () => {
    expect(match([debit("x")], [sip("A", { payeeKey: "K1" })])).toEqual({ x: sure("A") });
    expect(match([debit("x", 5, { payeeKey: null })], [sip("A")])).toEqual({ x: firstTime("A") });
  });

  it("gives a contested date to the closest debit, then the earlier one", () => {
    expect(match([debit("late", 8), debit("near", 6)], [sip("A")])).toEqual({ near: firstTime("A") });
    expect(match([debit("after", 6), debit("before", 4)], [sip("A")])).toEqual({ before: firstTime("A") });
  });

  it("gives as many debits as equal SIPs one each, by SIP day and then name", () => {
    expect(match([debit("x"), debit("y")], [sip("B"), sip("A")])).toEqual({ x: firstTime("A"), y: firstTime("B") });
    const both = [sip("A", { payeeKey: "K1" }), sip("B", { payeeKey: "K1" })];
    expect(match([debit("x"), debit("y")], both)).toEqual({ x: sure("A"), y: sure("B") });
  });

  it("says several when the numbers differ", () => {
    const several = { kind: "several", holdingIds: ["A", "B"] };
    const sips = [sip("A"), sip("B")];
    expect(match([debit("x"), debit("y"), debit("z", 6)], sips)).toEqual({ x: several, y: several, z: several });
    expect(match([debit("x")], sips)).toEqual({ x: several });
  });

  it("counts each month and each amount on its own", () => {
    const sips = [sip("A"), sip("B"), sip("C", { amountPaise: 300_000 }), sip("D", { amountPaise: 300_000 })];
    expect(
      match(
        [
          debit("nov1", "2026-11-05"),
          debit("nov2", "2026-11-06"),
          debit("dec1"),
          debit("small1", 5, { amountPaise: 300_000 }),
          debit("small2", 5, { amountPaise: 300_000 }),
        ],
        sips,
      ),
    ).toEqual({
      nov1: firstTime("A"),
      nov2: firstTime("B"),
      dec1: { kind: "several", holdingIds: ["A", "B"] },
      small1: firstTime("C"),
      small2: firstTime("D"),
    });
  });

  it("works out the rest from a debit that fits only one SIP", () => {
    expect(match([debit("x", 9), debit("y", 5)], [sip("A"), sip("B", { day: 8 })])).toEqual({
      y: firstTime("A"),
      x: firstTime("B"),
    });
  });

  it("never gives a debit a SIP of another payee, even when sharing out equal ones", () => {
    const sips = [sip("A", { payeeKey: "K1" }), sip("B"), sip("C")];
    const result = match([debit("x", 5, { payeeKey: "K2" }), debit("y"), debit("z", 5, { payeeKey: "K2" })], sips);
    expect(result).toEqual({ x: firstTime("B"), y: sure("A"), z: firstTime("C") });
  });

  it("tells two SIPs of one payee apart by amount", () => {
    const sips = [sip("A", { payeeKey: "K1" }), sip("B", { payeeKey: "K1", amountPaise: 300_000 })];
    expect(match([debit("x"), debit("y", 5, { amountPaise: 300_000 })], sips)).toEqual({ x: sure("A"), y: sure("B") });
  });

  describe("another amount from the SIP's payee", () => {
    const known = sip("A", { payeeKey: "K1" });
    const other = (id: string, on = 5) => debit(id, on, { amountPaise: 600_000 });

    it("looks like a changed amount", () => {
      expect(match([other("x")], [known])).toEqual({ x: changed("A") });
    });

    it("does not when the SIP already has its debit, saved or not", () => {
      expect(match([debit("x"), other("y")], [known])).toEqual({ x: sure("A") });
      expect(match([other("y")], [known], [{ holdingId: "A", date: "2026-12-05" }])).toEqual({});
    });

    it("does not outside the SIP's dates, or when the payee has several SIPs waiting", () => {
      expect(match([other("x", 20)], [known])).toEqual({});
      expect(match([other("x")], [known, sip("B", { payeeKey: "K1", amountPaise: 300_000 })])).toEqual({});
    });

    it("changes one SIP once", () => {
      expect(match([other("far", 8), other("near", 5)], [known])).toEqual({ near: changed("A") });
    });
  });
});
