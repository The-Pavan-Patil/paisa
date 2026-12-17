import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutgoingFacts } from "@/lib/ai/outgoing";
import { aiModel, aiReady, decide } from "./openrouter";

const FACTS: OutgoingFacts = {
  money: "out", how: "UPI", amount_rupees_about: 450, day_of_month: 5, other_party: "CORNER SHOP", paid_by_shop_qr: true,
  payments_like_this_in_statement: 2,
};
const CRITERIA = { Food: "Eating out", "Cannot tell": "Not shown" };
const ask = () => decide({ facts: FACTS, criteria: CRITERIA });

const fetchMock = vi.fn();
const reply = (kind: unknown) => new Response(JSON.stringify({ answers: { kind } }));
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OPENROUTER_API_KEY", "test-key");
  vi.stubEnv("OPENROUTER_MODEL", "");
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("decide", () => {
  it("sends the facts and the options, and nothing else", async () => {
    fetchMock.mockResolvedValue(reply({ type: "choice", choice: "Food", probabilities: { Food: 0.9 }, confidence: 0.8 }));
    expect(await ask()).toEqual({ status: "answered", choice: "Food", confidence: 0.8 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/decisions");
    expect(init).toMatchObject({ method: "POST", cache: "no-store" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toEqual({ "content-type": "application/json", authorization: "Bearer test-key" });
    expect(JSON.parse(init.body as string)).toEqual({
      model: "perplexity/pplx-decider-v1.3:free",
      state: FACTS,
      provider: { zdr: true, data_collection: "deny" },
      questions: {
        kind: {
          type: "choice",
          instructions:
            "One payee in a salaried person's Indian bank statement. Pick what the payment was for. Use only the facts given. If they do not show it, pick 'Cannot tell' instead of guessing.",
          criteria: CRITERIA,
        },
      },
    });
  });

  it("uses the model from the settings", async () => {
    vi.stubEnv("OPENROUTER_MODEL", " example/paid ");
    expect(aiModel()).toBe("example/paid");
    fetchMock.mockResolvedValue(reply({ type: "choice", choice: "Food", confidence: 1 }));
    await ask();
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)).toMatchObject({ model: "example/paid" });
  });

  it.each([
    [{ type: "choice", choice: "Food", probabilities: { Food: 0.7 } }, 0.7],
    [{ type: "choice", choice: "Food" }, 0],
    [{ type: "choice", choice: "Food", confidence: 1.2 }, 1],
    [{ type: "choice", choice: "Food", confidence: -1 }, 0],
  ])("reads the confidence of %j", async (kind, confidence) => {
    fetchMock.mockResolvedValue(reply(kind));
    expect(await ask()).toEqual({ status: "answered", choice: "Food", confidence });
  });

  it.each([429, 500, 503, 408])("is busy on %s", async (status) => {
    fetchMock.mockResolvedValue(new Response("{}", { status }));
    expect(await ask()).toEqual({ status: "busy" });
  });

  it("is busy on a timeout and without a connection", async () => {
    fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    expect(await ask()).toEqual({ status: "busy" });
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect(await ask()).toEqual({ status: "busy" });
  });

  it.each([400, 401, 402, 403, 404])("is unavailable on %s", async (status) => {
    fetchMock.mockResolvedValue(new Response("{}", { status }));
    expect(await ask()).toEqual({ status: "unavailable" });
  });

  it.each([
    { type: "refusal" },
    { type: "choice", choice: "Pets", confidence: 1 },
    { type: "choice", choice: "toString", confidence: 1 },
    { type: "choice" },
    null,
  ])("does not use %j", async (kind) => {
    fetchMock.mockResolvedValue(reply(kind));
    expect(await ask()).toEqual({ status: "bad_answer" });
  });

  it("does not use a reply that is not JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>"));
    expect(await ask()).toEqual({ status: "bad_answer" });
  });

  it("sends nothing without a key", async () => {
    expect(aiReady()).toBe(true);
    vi.stubEnv("OPENROUTER_API_KEY", " ");
    expect(aiReady()).toBe(false);
    expect(await ask()).toEqual({ status: "unavailable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
