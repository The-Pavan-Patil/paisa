import { describe, expect, it } from "vitest";
import { isSortedByAi, mergeChoice, stagingChoice, stagingOwnAccount, stagingSalaryOutcome, stagingSortedBy } from "./stagingMeta";

describe("mergeChoice", () => {
  it("adds the choice, and keeps what the upload stored", () => {
    expect(mergeChoice({ own_account: true }, { chosen: true, remember: true, mode: "ask", sortedBy: null, sameAnswer: false })).toEqual({
      own_account: true,
      chosen: true,
      remember: true,
      mode: "ask",
      sorted_by: null,
    });
  });

  it("keeps a mode only with a payee to remember", () => {
    expect(mergeChoice({ mode: "ask" }, { chosen: true, remember: false, mode: "always", sortedBy: null, sameAnswer: false })).toMatchObject({ mode: null });
    expect(mergeChoice({ mode: "ask" }, { chosen: false, remember: true, mode: "always", sortedBy: null, sameAnswer: false })).toMatchObject({ mode: null });
    expect(mergeChoice({ mode: "ask" }, { chosen: true, remember: true, mode: null, sortedBy: null, sameAnswer: false })).toMatchObject({ mode: null });
  });

  it("remembers only what the owner chose", () => {
    expect(mergeChoice({}, { chosen: false, remember: true, mode: null, sortedBy: "sip", sameAnswer: false })).toMatchObject({ remember: false });
    const before = { chosen: true, remember: true };
    expect(mergeChoice(before, { chosen: false, remember: false, mode: null, sortedBy: "sip", sameAnswer: false })).toEqual({
      chosen: false,
      remember: false,
      mode: null,
      sorted_by: "sip",
    });
  });

  it("keeps the rule under the owner's choice", () => {
    const stored = { sorted_by: "reversal" };
    const owner = { chosen: true, remember: false, mode: null, sortedBy: "owner" as const, sameAnswer: false };
    expect(mergeChoice(stored, owner)).toMatchObject({ sorted_by: "reversal" });
    expect(mergeChoice({}, owner)).toEqual({ chosen: true, remember: false, mode: null });
    expect(mergeChoice(stored, { chosen: false, remember: false, mode: null, sortedBy: "sip", sameAnswer: false })).toMatchObject({ sorted_by: "sip" });
  });

  it("drops the fund name of older uploads, and starts again from anything that is not an object", () => {
    const choice = { chosen: true, remember: false, mode: null };
    const change = { ...choice, sortedBy: "owner" as const, sameAnswer: false };
    expect(mergeChoice({ requires_fund_name: true, fund_name: "Example" }, change)).toEqual(choice);
    for (const broken of [null, "text", [1]]) expect(mergeChoice(broken, change)).toEqual(choice);
  });
});

describe("a choice that a save already remembered", () => {
  const stored = { own_account: false, sorted_by: "ai", chosen: true, remember: true, remembered: true, mode: "ask" };
  const again = { chosen: true, remember: true, mode: "ask" as const, sortedBy: "owner" as const, sameAnswer: true };

  it("is not new when the owner saves it again as it was", () => {
    expect(mergeChoice(stored, again)).toEqual(stored);
  });

  it.each([
    ["the answer", { sameAnswer: false }],
    ["how long it holds", { mode: "always" as const }],
    ["whether it holds", { remember: false }],
    ["whether they chose it", { chosen: false }],
  ])("is new when the owner changed %s", (_name, change) => {
    expect(mergeChoice(stored, { ...again, ...change })).not.toHaveProperty("remembered");
  });
});

describe("stagingSortedBy", () => {
  it("reads the stored rule, and nothing that is not one", () => {
    expect(stagingSortedBy({ sorted_by: "sip", own_account: false })).toBe("sip");
    expect(stagingSortedBy({ sorted_by: "magic" })).toBeNull();
    expect(stagingSortedBy(null)).toBeNull();
  });

  it("reads an own transfer from before rules were stored", () => {
    expect(stagingSortedBy({ own_account: true })).toBe("own_transfer");
    expect(stagingSortedBy({ own_account: false })).toBeNull();
  });
});

describe("isSortedByAi", () => {
  it("is true until the owner chooses", () => {
    expect(isSortedByAi({ sorted_by: "ai", chosen: false })).toBe(true);
    expect(isSortedByAi({ sorted_by: "ai" })).toBe(true);
    expect(isSortedByAi({ sorted_by: "ai", chosen: true })).toBe(false);
    expect(isSortedByAi({ sorted_by: "known_name" })).toBe(false);
    expect(isSortedByAi(null)).toBe(false);
  });
});

describe("what the upload and the owner stored", () => {
  it("is read only when it is literally true", () => {
    expect(stagingChoice({ chosen: true, remember: true })).toEqual({ chosen: true, mode: null });
    expect(stagingChoice({ chosen: true, remember: 1, mode: "ask" })).toEqual({ chosen: true, mode: "once" });
    expect(stagingChoice({ chosen: "true", remember: true, mode: "ask" })).toEqual({ chosen: false, mode: null });
    expect(stagingChoice(null)).toEqual({ chosen: false, mode: null });
  });

  it("has how long the choice holds, as the owner picked it", () => {
    const stored = (remember: boolean, mode: "always" | "ask" | null) =>
      stagingChoice(mergeChoice({}, { chosen: true, remember, mode, sortedBy: "ai", sameAnswer: false }));
    expect(stored(true, "always")).toEqual({ chosen: true, mode: "always" });
    expect(stored(true, "ask")).toEqual({ chosen: true, mode: "ask" });
    expect(stored(true, null)).toEqual({ chosen: true, mode: null });
    expect(stored(false, null)).toEqual({ chosen: true, mode: "once" });
    expect(stagingChoice({ chosen: true, remember: true, mode: "never" })).toEqual({ chosen: true, mode: null });
  });

  it("has the salary's outcome, or null for a row saved before that was stored", () => {
    expect(stagingSalaryOutcome({ salary_outcome: "extra_credit" })).toBe("extra_credit");
    expect(stagingSalaryOutcome({ salary_outcome: 1 })).toBeNull();
    expect(stagingSalaryOutcome(null)).toBeNull();
  });

  it("is null for a row uploaded before own accounts were stored", () => {
    expect(stagingOwnAccount({ own_account: true })).toBe(true);
    expect(stagingOwnAccount({ own_account: false })).toBe(false);
    expect(stagingOwnAccount({})).toBeNull();
    expect(stagingOwnAccount(null)).toBeNull();
  });
});
