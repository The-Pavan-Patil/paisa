import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({
  state: { user: null as { id: string } | null, profile: { data: null as { id: string } | null, error: null as unknown } },
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => state.profile }) }) }),
  }),
}));

import { middleware } from "./middleware";

const landsOn = async (path: string) => {
  const response = await middleware(new NextRequest(`https://paisa.test${path}`));
  return response.headers.get("location");
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "key");
  state.user = { id: "u1" };
  state.profile = { data: { id: "u1" }, error: null };
});

describe("middleware", () => {
  it("sends someone without a session to sign in, and back afterwards", async () => {
    state.user = null;
    expect(await landsOn("/dashboard")).toBe("https://paisa.test/login?next=%2Fdashboard");
    expect(await landsOn("/login")).toBeNull();
  });

  it("sends a signed-in owner from the sign-in page to the dashboard", async () => {
    expect(await landsOn("/login")).toBe("https://paisa.test/dashboard");
    expect(await landsOn("/dashboard")).toBeNull();
  });

  it("stops at the sign-in page when the profile is missing, instead of going round for ever", async () => {
    state.profile = { data: null, error: null };
    expect(await landsOn("/dashboard")).toBe("https://paisa.test/login?reason=profile_missing");
    expect(await landsOn("/login?reason=profile_missing")).toBeNull();
    expect(await landsOn("/login")).toBe("https://paisa.test/login?reason=profile_missing");
  });

  it("does not call a profile missing when the check itself failed", async () => {
    state.profile = { data: null, error: { message: "timeout" } };
    expect(await landsOn("/dashboard")).toBeNull();
  });
});

describe("middleware sign-in return path", () => {
  it("keeps the query string, so the month survives signing in", async () => {
    state.user = null;
    expect(await landsOn("/monthly?month=2026-11")).toBe("https://paisa.test/login?next=%2Fmonthly%3Fmonth%3D2026-11");
  });
});
