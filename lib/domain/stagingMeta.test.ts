import { describe, expect, it } from "vitest";
import { mergeChoice, stagingChoice, stagingOwnAccount, stagingSalaryOutcome, stagingSortedBy } from "./stagingMeta";

describe("mergeChoice", () => {
  it("adds the choice, and keeps what the upload stored", () => {
    expect(mergeChoice({ own_account: true }, { chosen: true, remember: true, sortedBy: null })).toEqual({
      own_account: true,
      chosen: true,
      remember: true,
      sorted_by: null,
    });
  });

  it("remembers only what the owner chose", () => {
    expect(mergeChoice({}, { chosen: false, remember: true, sortedBy: "sip" })).toMatchObject({ remember: false });
    const before = { chosen: true, remember: true };
    expect(mergeChoice(before, { chosen: false, remember: false, sortedBy: "sip" })).toEqual({
      chosen: false,
      remember: false,
      sorted_by: "sip",
    });
  });

  it("keeps the rule under the owner's choice", () => {
    const stored = { sorted_by: "reversal" };
    const owner = { chosen: true, remember: false, sortedBy: "owner" as const };
    expect(mergeChoice(stored, owner)).toMatchObject({ sorted_by: "reversal" });
    expect(mergeChoice({}, owner)).toEqual({ chosen: true, remember: false });
    expect(mergeChoice(stored, { chosen: false, remember: false, sortedBy: "sip" })).toMatchObject({ sorted_by: "sip" });
  });

  it("drops the fund name of older uploads, and starts again from anything that is not an object", () => {
    const choice = { chosen: true, remember: false };
    const change = { ...choice, sortedBy: "owner" as const };
    expect(mergeChoice({ requires_fund_name: true, fund_name: "Example" }, change)).toEqual(choice);
    for (const broken of [null, "text", [1]]) expect(mergeChoice(broken, change)).toEqual(choice);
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

describe("what the upload and the owner stored", () => {
  it("is read only when it is literally true", () => {
    expect(stagingChoice({ chosen: true, remember: true })).toEqual({ chosen: true, remember: true });
    expect(stagingChoice({ chosen: "true", remember: 1 })).toEqual({ chosen: false, remember: false });
    expect(stagingChoice(null)).toEqual({ chosen: false, remember: false });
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
