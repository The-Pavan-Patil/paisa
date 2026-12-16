import { describe, expect, it } from "vitest";
import { mergeChoice, stagingChoice, stagingOwnAccount, stagingSalaryOutcome } from "./stagingMeta";

describe("mergeChoice", () => {
  it("adds the choice, and keeps what the upload stored", () => {
    expect(mergeChoice({ own_account: true }, { chosen: true, remember: true })).toEqual({
      own_account: true,
      chosen: true,
      remember: true,
    });
  });

  it("remembers only what the owner chose", () => {
    expect(mergeChoice({}, { chosen: false, remember: true })).toEqual({ chosen: false, remember: false });
    expect(mergeChoice({ chosen: true, remember: true }, { chosen: false, remember: false })).toEqual({
      chosen: false,
      remember: false,
    });
  });

  it("drops the fund name of older uploads, and starts again from anything that is not an object", () => {
    const choice = { chosen: true, remember: false };
    expect(mergeChoice({ requires_fund_name: true, fund_name: "Example" }, choice)).toEqual(choice);
    for (const broken of [null, "text", [1]]) expect(mergeChoice(broken, choice)).toEqual(choice);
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
