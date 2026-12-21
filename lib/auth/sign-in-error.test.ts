import { describe, expect, it } from "vitest";
import { signInErrorFrom, signInMessage } from "./sign-in-error";

const from = (query: string) => signInErrorFrom(new URLSearchParams(query));

describe("signInErrorFrom", () => {
  it("tells a refused account from a cancelled sign-in", () => {
    expect(from("error=access_denied&error_code=signup_disabled")).toBe("no_access");
    expect(from("error=access_denied&error_description=The+user+denied")).toBe("cancelled");
  });

  it("treats every other error as a failure, and no error as none", () => {
    expect(from("error=invalid_request&error_code=bad_oauth_state")).toBe("failed");
    expect(from("error=access_denied&error_code=something_new")).toBe("failed");
    expect(from("error_code=unexpected_failure")).toBe("failed");
    expect(from("code=abc")).toBeNull();
  });
});

describe("signInMessage", () => {
  it("has a message for each code, a general one for the rest, and none without a code", () => {
    expect(signInMessage("no_access")).toMatch(/no access/i);
    expect(signInMessage("cancelled")).toMatch(/cancelled/i);
    expect(signInMessage("<b>raw text</b>")).toBe(signInMessage("failed"));
    expect(signInMessage(null)).toBeNull();
  });
});
