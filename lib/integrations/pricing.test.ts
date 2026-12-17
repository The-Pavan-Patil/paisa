import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimateGoldValuePaise } from "./goldapi";
import { latestPrice, searchFunds } from "./mfapi";

describe("estimateGoldValuePaise", () => {
  it("converts grams * INR/gram to paise", () => {
    expect(estimateGoldValuePaise({ grams: 10, pricePerGramInr: 7000 })).toBe(7_000_000);
  });
});

describe("mfapi.in", () => {
  const fetchStub = vi.fn();
  const answer = (body: unknown, status = 200) => fetchStub.mockResolvedValue(new Response(JSON.stringify(body), { status }));

  beforeEach(() => {
    fetchStub.mockReset();
    vi.stubGlobal("fetch", fetchStub);
    vi.stubEnv("MFAPI_BASE_URL", "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("finds funds by name", async () => {
    answer([{ schemeCode: 100001, schemeName: "Example Flexi Fund - Direct Plan - Growth" }]);
    expect(await searchFunds("example & co")).toEqual([
      { schemeCode: "100001", name: "Example Flexi Fund - Direct Plan - Growth" },
    ]);
    const [url, options] = fetchStub.mock.calls[0]!;
    expect(url).toBe("https://api.mfapi.in/mf/search?q=example%20%26%20co");
    expect(options.next).toEqual({ revalidate: 3600 });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it("reads the latest price with all its decimals, and its date", async () => {
    answer({ meta: {}, data: [{ date: "15-12-2026", nav: "85.12345" }], status: "SUCCESS" });
    expect(await latestPrice("100001")).toEqual({ price: 85.12345, date: "2026-12-15" });
    expect(fetchStub.mock.calls[0]![0]).toBe("https://api.mfapi.in/mf/100001/latest");
  });

  it("has no price for an unknown code", async () => {
    answer({ meta: {}, data: [], status: "SUCCESS" });
    expect(await latestPrice("999999999")).toBeNull();
  });

  it("can skip the stored answer", async () => {
    answer({ data: [] });
    await latestPrice("100001", { fresh: true });
    expect(fetchStub.mock.calls[0]![1]).toMatchObject({ cache: "no-store" });
  });

  it("fails when the service does, or when its answer makes no sense", async () => {
    answer({}, 500);
    await expect(latestPrice("100001")).rejects.toThrow("500");
    await expect(searchFunds("example")).rejects.toThrow("500");
    answer({ data: [{ date: "yesterday", nav: "85.1" }] });
    await expect(latestPrice("100001")).rejects.toThrow();
    answer({ data: [{ date: "15-12-2026", nav: "N.A." }] });
    await expect(latestPrice("100001")).rejects.toThrow();
    answer({ message: "maintenance" });
    await expect(searchFunds("example")).rejects.toThrow();
  });
});
