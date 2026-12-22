import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fake, rpc } = await vi.hoisted(async () => ({
  fake: (await import("@/tests/support/fake-postgrest")).createFakePostgrest(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...fake.client, rpc }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { DELETE, PATCH } from "./[id]/route";
import { GET, POST } from "./route";

const ID = "00000000-0000-4000-8000-000000000001";
const FUND = {
  type: "fund", name: "Example Flexi Fund", schemeCode: "100001", sipAmount: 5000, sipDay: 5,
  openingUnits: null, openingInvested: null, openingAsOf: null,
};
const OTHER = { type: "other", name: "PPF", openingInvested: null, openingAsOf: null };
const SAVED = {
  id: ID, user_id: "u1", type: "fund", name: "Example Flexi Fund", scheme_code: "100001", sip_amount_paise: 500_000,
  sip_day: 5, sip_payee_key: "ACH T0001", opening_invested_paise: null, opening_as_of: null,
};

const DUPLICATE = { message: 'duplicate key value violates unique constraint "holdings_user_fund_unique"', code: "23505" };

const request = (method: string, body?: unknown) =>
  new Request("http://localhost/", { method, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });
const read = async (res: Response) => ({ status: res.status, json: await res.json() });
const post = async (body: unknown) => read(await POST(request("POST", body)));
const patch = async (body: unknown, id?: string) => read(await PATCH(request("PATCH", body), ctx(id)));
const remove = async () => read(await DELETE(request("DELETE"), ctx()));
const holdings = () => fake.tables.holdings!;

const fetchStub = vi.fn();
const lastPriced = (date: string | null) =>
  fetchStub.mockImplementation(async () => Response.json({ data: date ? [{ date, nav: "10.5" }] : [] }));
const serviceDown = () => fetchStub.mockImplementation(async () => new Response("", { status: 500 }));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-16T12:00:00Z"), toFake: ["Date"] });
  vi.stubGlobal("fetch", fetchStub);
  fetchStub.mockReset();
  rpc.mockReset();
  fake.reset();
  fake.tables.holdings = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("POST /api/holdings", () => {
  it("adds a fund that still has prices", async () => {
    lastPriced("16-11-2026"); // 30 days ago
    const { status, json } = await post(FUND);
    expect(status).toBe(200);
    expect(json.holding).toMatchObject({ type: "fund", scheme_code: "100001", sip_amount_paise: 500_000, user_id: "u1" });
    expect(holdings()).toHaveLength(1);
  });

  it("refuses a fund with no price in 30 days, and says when it last had one", async () => {
    lastPriced("15-11-2026"); // 31 days ago
    expect(await post(FUND)).toMatchObject({
      status: 400,
      json: { error: { code: "fund_closed", message: "Example Flexi Fund looks closed. Its last price was on 15 Nov 2026." } },
    });
    lastPriced(null);
    expect((await post(FUND)).json.error).toEqual({
      code: "fund_closed",
      message: "Example Flexi Fund looks closed. It has no price.",
    });
    expect(holdings()).toEqual([]);
  });

  it("checks again before calling a fund closed, because the stored answer may be old", async () => {
    fetchStub.mockImplementation(async (_url: string, options: RequestInit) =>
      Response.json({ data: [{ date: options.cache === "no-store" ? "15-12-2026" : "01-10-2026", nav: "10.5" }] }),
    );
    expect((await post(FUND)).status).toBe(200);
  });

  it("stores nothing while the price service is down", async () => {
    serviceDown();
    expect(await post(FUND)).toMatchObject({
      status: 502,
      json: {
        error: {
          code: "price_service_down",
          message: "Fund prices are not available right now. Try again in a few minutes.",
        },
      },
    });
    expect(holdings()).toEqual([]);
  });

  it("refuses a fund the owner already holds, in plain words", async () => {
    lastPriced("16-11-2026");
    fake.writeFailures.holdings = DUPLICATE;
    expect(await post(FUND)).toEqual({
      status: 409,
      json: { error: { code: "fund_exists", message: "You already have this fund." } },
    });
  });

  it("does not show the database's message when a holding cannot be saved", async () => {
    lastPriced("16-11-2026");
    fake.writeFailures.holdings = { message: "connection lost" };
    expect(await post(FUND)).toEqual({
      status: 500,
      json: { error: { code: "save_failed", message: "Could not save the holding. Try again." } },
    });
  });

  it("never asks for a price for anything but a fund", async () => {
    expect((await post(OTHER)).status).toBe(200);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("refuses a bad body with a message for the owner", async () => {
    expect(await post({ ...FUND, sipDay: null })).toMatchObject({
      status: 400,
      json: { error: { code: "invalid_body", message: "Enter both the SIP amount and its day, or neither." } },
    });
    expect((await post(undefined)).status).toBe(400);
    expect(holdings()).toEqual([]);
  });
});

describe("PATCH /api/holdings/[id]", () => {
  beforeEach(() => {
    fake.tables.holdings = [{ ...SAVED }];
  });

  it("changes a SIP amount while the price service is down, and keeps the payee it learned", async () => {
    serviceDown();
    const { status, json } = await patch({ ...FUND, sipAmount: 6000 });
    expect(status).toBe(200);
    expect(json.holding).toMatchObject({ sip_amount_paise: 600_000, sip_payee_key: "ACH T0001" });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("checks the price when the fund itself changes", async () => {
    serviceDown();
    expect((await patch({ ...FUND, schemeCode: "100002" })).status).toBe(502);
    expect(holdings()).toEqual([SAVED]);
    lastPriced("15-12-2026");
    expect((await patch({ ...FUND, schemeCode: "100002" })).status).toBe(200);
    expect(holdings()[0]).toMatchObject({ scheme_code: "100002", sip_payee_key: null });
  });

  it("refuses a change to a fund the owner already holds, and leaves the holding as it was", async () => {
    lastPriced("15-12-2026");
    fake.writeFailures.holdings = DUPLICATE;
    expect(await patch({ ...FUND, schemeCode: "100002" })).toEqual({
      status: 409,
      json: { error: { code: "fund_exists", message: "You already have this fund." } },
    });
    expect(holdings()).toEqual([SAVED]);
  });

  it("does not show the database's message when a change cannot be saved", async () => {
    fake.writeFailures.holdings = { message: "connection lost" };
    expect(await patch({ ...FUND, sipAmount: 6000 })).toEqual({
      status: 500,
      json: { error: { code: "save_failed", message: "Could not save the holding. Try again." } },
    });
  });

  it("forgets the payee when the SIP stops", async () => {
    await patch({ ...FUND, sipAmount: null, sipDay: null });
    expect(holdings()[0]).toMatchObject({ sip_amount_paise: null, sip_day: null, sip_payee_key: null });
  });

  it("never changes the type", async () => {
    expect(await patch(OTHER)).toMatchObject({ status: 400, json: { error: { code: "type_fixed" } } });
    expect(holdings()).toEqual([SAVED]);
  });

  it("answers 404 for a holding that is not there or not the owner's", async () => {
    fake.tables.holdings = [{ ...SAVED, user_id: "u2" }];
    expect((await patch(FUND)).status).toBe(404);
    expect((await patch(FUND, "not-an-id")).status).toBe(400);
    expect(holdings()).toEqual([{ ...SAVED, user_id: "u2" }]);
  });
});

describe("DELETE /api/holdings/[id]", () => {
  const returns = (data: unknown) => rpc.mockResolvedValue({ data, error: null });

  it("deletes through the function", async () => {
    returns({ status: "deleted" });
    expect(await remove()).toEqual({ status: 200, json: { status: "deleted" } });
    expect(rpc).toHaveBeenCalledWith("delete_holding", { p_id: ID });
  });

  it.each([
    [3, "This holding has 3 saved payments, so it cannot be deleted."],
    [1, "This holding has 1 saved payment, so it cannot be deleted."],
  ])("refuses while %i payments use it", async (entries, message) => {
    returns({ status: "in_use", entries });
    expect(await remove()).toMatchObject({ status: 409, json: { error: { code: "in_use", message } } });
  });

  it("answers 404 for one that is gone, and 500 when the database fails", async () => {
    returns({ status: "not_found" });
    expect((await remove()).status).toBe(404);
    rpc.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    expect(await remove()).toMatchObject({
      status: 500,
      json: { error: { code: "delete_failed", message: "Could not delete the holding. Try again." } },
    });
  });
});

describe("GET /api/holdings", () => {
  it("does not show the database's message when holdings cannot be read", async () => {
    fake.failing.add("holdings");
    expect(await read(await GET())).toEqual({
      status: 500,
      json: { error: { code: "lookup_failed", message: "Could not load your holdings. Try again." } },
    });
  });

  it("lists holdings with the amount invested, from saved statement rows only", async () => {
    fake.tables.holdings = [{ ...SAVED }, { ...SAVED, id: "other", user_id: "u2" }];
    const tx = { user_id: "u1", holding_id: ID, amount_paise: 500_000, txn_date: "2026-12-05" };
    fake.tables.imported_transactions = [
      { ...tx, review_status: "imported" },
      { ...tx, review_status: "pending" },
      { ...tx, review_status: "imported", holding_id: null },
    ];
    const { json } = await read(await GET());
    expect(json.holdings).toEqual([{ ...SAVED, investedPaise: 500_000 }]);
  });
});
