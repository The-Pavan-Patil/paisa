import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "u1" } } }) },
  }),
}));

import { GET } from "./route";

const fetchStub = vi.fn();
const search = async (q: string) => {
  const res = await GET(new Request(`http://localhost/api/funds/search?q=${encodeURIComponent(q)}`));
  return { status: res.status, json: await res.json() };
};
const funds = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ schemeCode: 100_000 + i, schemeName: `Example Fund ${i}` }));

beforeEach(() => {
  fetchStub.mockReset();
  vi.stubGlobal("fetch", fetchStub);
});
afterEach(() => vi.unstubAllGlobals());

describe("GET /api/funds/search", () => {
  it("returns the first 50, and says when there are more", async () => {
    fetchStub.mockImplementation(async () => Response.json(funds(51)));
    const { json } = await search("example");
    expect(json.funds).toHaveLength(50);
    expect(json.funds[0]).toEqual({ schemeCode: "100000", name: "Example Fund 0" });
    expect(json.more).toBe(true);
  });

  it("does not search for one or two letters", async () => {
    expect((await search(" hd ")).json).toEqual({ funds: [], more: false });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("says when the service is down", async () => {
    fetchStub.mockRejectedValue(new Error("timeout"));
    expect(await search("example")).toMatchObject({ status: 502, json: { error: { code: "price_service_down" } } });
  });
});
