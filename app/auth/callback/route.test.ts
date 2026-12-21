import { beforeEach, describe, expect, it, vi } from "vitest";

const { exchangeCodeForSession } = vi.hoisted(() => ({ exchangeCodeForSession: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { exchangeCodeForSession } }) }));

import { GET } from "./route";

const landsOn = async (query: string) => {
  const response = await GET(new Request(`https://paisa.test/auth/callback?${query}`));
  return response.headers.get("location");
};

beforeEach(() => {
  exchangeCodeForSession.mockReset().mockResolvedValue({ error: null });
});

describe("GET /auth/callback", () => {
  it("swaps the code for a session and goes to the page that was asked for", async () => {
    expect(await landsOn("code=abc&next=%2Fmonthly%3Fmonth%3D2026-11")).toBe("https://paisa.test/monthly?month=2026-11");
    expect(exchangeCodeForSession).toHaveBeenCalledWith("abc");
  });

  it("never leaves the app", async () => {
    expect(await landsOn("code=abc&next=%2F%5Cevil.com")).toBe("https://paisa.test/dashboard");
  });

  it("says why a refused or cancelled sign-in stopped, without trying the code", async () => {
    expect(await landsOn("error=access_denied&error_code=signup_disabled")).toBe("https://paisa.test/login?error=no_access");
    expect(await landsOn("error=access_denied")).toBe("https://paisa.test/login?error=cancelled");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("reports a missing or used code as a failure", async () => {
    expect(await landsOn("")).toBe("https://paisa.test/login?error=failed");
    exchangeCodeForSession.mockResolvedValue({ error: { message: "raw text" } });
    expect(await landsOn("code=used")).toBe("https://paisa.test/login?error=failed");
  });
});
