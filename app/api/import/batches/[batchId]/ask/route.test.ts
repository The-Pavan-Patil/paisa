import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Decision } from "@/lib/integrations/openrouter";
import type { OutgoingFacts } from "@/lib/ai/outgoing";
import { runAskLoop, type AskProgress, type AskRound } from "@/lib/domain/askLoop";

type Question = { facts: OutgoingFacts; criteria: Record<string, string> };
const fake = await vi.hoisted(async () => (await import("@/tests/support/fake-postgrest")).createFakePostgrest());
const { decide } = vi.hoisted(() => ({ decide: vi.fn<(q: Question) => Promise<Decision>>() }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake.client }));
vi.mock("@/lib/integrations/openrouter", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/openrouter")>()),
  decide,
}));

import { POST } from "./route";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [BATCH, OTHER_BATCH] = [uuid(1), uuid(2)];
const FIVE = ["CORNER SHOP", "TEA STALL", "BOOK HOUSE", "GREEN GROCER", "A FRIEND"];
const answered = (choice: string, confidence = 0.8): Decision => ({ status: "answered", choice, confidence });

let n = 10;
const tx = (payee: string, over: object = {}) => ({
  id: uuid(++n), batch_id: BATCH, user_id: "u1", txn_date: "2026-12-05", amount_paise: 50_000, direction: "debit",
  narration_raw: `UPI-${payee}-SOMEONE@EXAMPLE-EXMP0000001-400005-LUNCH`, bank_ref: null, review_status: "pending",
  resolution_type: "pending", resolved_category_name: null, holding_id: null, detected_type: null,
  staging_meta: { own_account: false }, ...over,
});

const post = async (body: unknown = { skip: [] }, batchId = BATCH) => {
  const res = await POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve({ batchId }),
  });
  return { status: res.status, json: await res.json() };
};
const round = async (skip: string[] = []): Promise<AskRound> => (await post({ skip })).json;
const stored = () => (fake.tables.payee_answers ?? []).map((a) => [a.payee_key, a.kind]);
const asked = () => decide.mock.calls.map(([q]) => q.facts.other_party);
/** What the model says about each payee. "Food" when it is not listed. */
const says = (answers: Record<string, Decision | (() => Decision)>) =>
  decide.mockImplementation(async ({ facts }) => {
    const answer = answers[facts.other_party] ?? answered("Food");
    return typeof answer === "function" ? answer() : answer;
  });

beforeEach(() => {
  fake.reset();
  decide.mockReset();
  says({});
  vi.stubEnv("OPENROUTER_API_KEY", "test-key");
  vi.stubEnv("OPENROUTER_MODEL", "example/model");
  vi.stubGlobal("fetch", () => {
    throw new Error("a test reached for the network");
  });
  Object.assign(fake.tables, {
    profiles: [{ id: "u1", full_name: null, employer_name: null, default_salary_paise: null, ai_sorting: true }],
    import_batches: [
      { id: BATCH, user_id: "u1", account_holder: "MR. TEST USER" },
      { id: OTHER_BATCH, user_id: "u2", account_holder: "SOMEONE ELSE" },
    ],
    categories: [
      { id: "c1", user_id: "u1", name: "Food", is_expense: true },
      { id: "c2", user_id: "u1", name: "Travel", is_expense: true },
      { id: "c3", user_id: "u1", name: "Bonus", is_expense: false },
      { id: "c4", user_id: "u2", name: "Their own", is_expense: true },
    ],
    imported_transactions: FIVE.map((payee) => tx(payee)),
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/import/batches/[batchId]/ask", () => {
  describe("sends nothing", () => {
    afterEach(() => {
      expect(decide).not.toHaveBeenCalled();
      expect(stored()).toEqual([]);
    });

    it("for an upload of somebody else", async () => {
      fake.tables.imported_transactions = [tx("CORNER SHOP", { batch_id: OTHER_BATCH, user_id: "u2" })];
      expect(await post({ skip: [] }, OTHER_BATCH)).toMatchObject({ status: 404, json: { error: { code: "not_found" } } });
    });

    it("without a session", async () => {
      const getUser = vi.spyOn(fake.client.auth, "getUser").mockResolvedValue({ data: { user: null } } as never);
      expect((await post()).status).toBe(401);
      getUser.mockRestore();
    });

    it("while AI sorting is off, whatever else is missing", async () => {
      fake.tables.profiles![0]!.ai_sorting = false;
      vi.stubEnv("OPENROUTER_API_KEY", "");
      expect(await round(["TEA STALL"])).toEqual({ status: "off", answered: 0, skip: ["TEA STALL"], left: 5 });
    });

    it("without a key, also when no name is known", async () => {
      vi.stubEnv("OPENROUTER_API_KEY", "");
      fake.tables.import_batches![0]!.account_holder = null;
      expect(await round()).toEqual({ status: "unavailable", answered: 0, skip: [], left: 5 });
    });

    it.each([null, "", "  ", "MR. ", "123"])("when no name of the owner's is known (%j)", async (name) => {
      fake.tables.import_batches![0]!.account_holder = name;
      fake.tables.profiles![0]!.full_name = name;
      expect(await round()).toEqual({ status: "no_name", answered: 0, skip: [], left: 5 });
    });

    it.each(["Testy", "annu99", "Test U"])("when Settings only has a short name (%j), and the statement none", async (name) => {
      fake.tables.import_batches![0]!.account_holder = null;
      fake.tables.profiles![0]!.full_name = name;
      expect(await round()).toMatchObject({ status: "no_name", answered: 0 });
    });

    it("when nothing waits for an answer", async () => {
      for (const row of fake.tables.imported_transactions!) row.review_status = "imported";
      expect(await round(["TEA STALL"])).toEqual({ status: "ok", answered: 0, skip: [], left: 0 });
    });

    it.each([
      null, {}, { skip: "TEA STALL" }, { skip: [1] }, { skip: [""] }, { skip: ["x".repeat(1_001)] },
      { skip: Array.from({ length: 1_001 }, (_, i) => `P${i}`) },
    ])("for a body it does not understand (case %#)", async (body) => {
      expect(await post(body)).toMatchObject({ status: 400, json: { error: { code: "invalid_body" } } });
    });

    it.each(["import_batches", "imported_transactions", "profiles", "categories", "payee_choices", "payee_answers"])(
      "when %s cannot be read",
      async (table) => {
        fake.failing.add(table);
        expect(await post()).toMatchObject({ status: 500, json: { error: { code: "lookup_failed" } } });
      },
    );
  });

  it("asks about three payees at once, and stores what the model said", async () => {
    says({ "TEA STALL": answered("Investment", 1), "BOOK HOUSE": answered("Cannot tell", 0.3) });
    expect(await round()).toEqual({ status: "ok", answered: 3, skip: [], left: 2 });
    expect(asked()).toEqual(["CORNER SHOP", "TEA STALL", "BOOK HOUSE"]);
    const mine = { user_id: "u1", model: "example/model" };
    expect(fake.tables.payee_answers).toMatchObject([
      { ...mine, payee_key: "CORNER SHOP", label: "Corner Shop", kind: "category", category_id: "c1", confidence: 0.8 },
      { ...mine, payee_key: "TEA STALL", label: "Tea Stall", kind: "investment", category_id: null, confidence: 1 },
      { ...mine, payee_key: "BOOK HOUSE", label: "Book House", kind: "cannot_tell", category_id: null, confidence: 0.3 },
    ]);
    expect(await round()).toEqual({ status: "ok", answered: 2, skip: [], left: 0 });
    expect(asked()).toEqual(FIVE);
  });

  it("offers the owner's spending categories, and sends neither their name nor an ID or a note", async () => {
    fake.tables.profiles![0]!.full_name = "Other Spelling";
    fake.tables.imported_transactions = [tx("CORNER SHOP TEST USER SPELLING")];
    await round();
    const [question] = decide.mock.calls[0]!;
    expect(Object.keys(question.criteria)).toEqual(["Food", "Travel", "Investment", "Own transfer", "Cannot tell"]);
    expect(question.facts.other_party).toBe("CORNER SHOP");
    expect(JSON.stringify(question)).not.toMatch(/TEST|USER|SPELLING|SOMEONE|LUNCH|400005/i);
  });

  it("needs only one of the two names, as long as it is a full one", async () => {
    fake.tables.profiles![0]!.full_name = "Testy";
    expect(await round()).toMatchObject({ status: "ok", answered: 3 });
    fake.tables.import_batches![0]!.account_holder = null;
    fake.tables.profiles![0]!.full_name = "Test User";
    expect(await round()).toMatchObject({ status: "ok", answered: 2, left: 0 });
  });

  it("asks only about the waiting payments of this upload", async () => {
    fake.tables.imported_transactions = [
      tx("SAVED PLACE", { review_status: "imported" }),
      tx("OTHER UPLOAD", { batch_id: uuid(3) }),
      tx("THEIR PLACE", { user_id: "u2" }),
      tx("CORNER SHOP"),
    ];
    await round();
    expect(asked()).toEqual(["CORNER SHOP"]);
  });

  it("finds payees beyond the first 1,000 payments", async () => {
    fake.tables.imported_transactions = [...Array.from({ length: 1_000 }, () => tx("SWIGGY LIMITED")), tx("CORNER SHOP")];
    expect(await round()).toMatchObject({ answered: 1, left: 0 });
  });

  it("never asks again about a payee with an answer", async () => {
    const answer = { user_id: "u1", label: "", category_id: null };
    fake.tables.payee_answers = [
      { ...answer, payee_key: "CORNER SHOP", kind: "cannot_tell" },
      { ...answer, payee_key: "TEA STALL", kind: "removed" },
      { ...answer, payee_key: "A FRIEND", kind: "cannot_tell", user_id: "u2" },
    ];
    await round();
    expect(asked()).toEqual(["BOOK HOUSE", "GREEN GROCER", "A FRIEND"]);
  });

  it("stores each answer as it arrives", async () => {
    let finish: (d: Decision) => void = () => {};
    decide.mockImplementation(({ facts }) =>
      facts.other_party === "CORNER SHOP" ? new Promise((resolve) => (finish = resolve)) : Promise.resolve(answered("Food")),
    );
    const running = round();
    await vi.waitFor(() => expect(stored()).toEqual([["TEA STALL", "category"], ["BOOK HOUSE", "category"]]));
    finish(answered("Travel"));
    expect(await running).toMatchObject({ answered: 3 });
  });

  it("keeps the other answers when the service is busy for one, and asks about that one again", async () => {
    says({ "TEA STALL": { status: "busy" } });
    expect(await round()).toEqual({ status: "busy", answered: 2, skip: [], left: 3 });
    expect(stored().map(([key]) => key)).toEqual(["CORNER SHOP", "BOOK HOUSE"]);
    decide.mockClear();
    await round();
    expect(asked()).toContain("TEA STALL");
  });

  it("says that the service is gone rather than busy", async () => {
    says({ "CORNER SHOP": { status: "unavailable" }, "TEA STALL": { status: "busy" } });
    expect(await round()).toEqual({ status: "unavailable", answered: 1, skip: [], left: 4 });
  });

  it("leaves out a payee with a bad answer, and drops names that no longer wait", async () => {
    says({ "CORNER SHOP": { status: "bad_answer" } });
    expect(await round(["BOOK HOUSE", "SAVED MEANWHILE"])).toEqual({
      status: "ok", answered: 2, skip: ["CORNER SHOP", "BOOK HOUSE"], left: 3,
    });
    expect(asked()).toEqual(["CORNER SHOP", "TEA STALL", "GREEN GROCER"]);
    expect(stored().map(([key]) => key)).toEqual(["TEA STALL", "GREEN GROCER"]);
  });

  it("leaves out a payee whose category was deleted meanwhile", async () => {
    const deleted = () => {
      fake.tables.categories = fake.tables.categories!.filter((c) => c.name !== "Travel");
      return answered("Travel");
    };
    says({ "CORNER SHOP": deleted });
    expect(await round()).toEqual({ status: "ok", answered: 2, skip: ["CORNER SHOP"], left: 3 });
    expect(stored().map(([key]) => key)).toEqual(["TEA STALL", "BOOK HOUSE"]);
  });

  it("leaves a payee removed that the owner removed meanwhile, and one that another tab got an answer for", async () => {
    const meanwhile = (payee_key: string, kind: string) => () => {
      (fake.tables.payee_answers ??= []).push({ user_id: "u1", payee_key, label: "", kind, category_id: null });
      return answered("Food");
    };
    says({ "CORNER SHOP": meanwhile("CORNER SHOP", "removed"), "TEA STALL": meanwhile("TEA STALL", "cannot_tell") });
    expect(await round()).toEqual({ status: "ok", answered: 3, skip: [], left: 2 });
    expect(stored().sort()).toEqual([["BOOK HOUSE", "category"], ["CORNER SHOP", "removed"], ["TEA STALL", "cannot_tell"]]);
  });

  it("says so when an answer cannot be stored for another reason, after the others are done", async () => {
    says({
      "CORNER SHOP": () => {
        fake.failing.add("payee_answers");
        return answered("Food");
      },
    });
    expect(await post()).toMatchObject({ status: 500, json: { error: { code: "store_failed" } } });
    expect(decide).toHaveBeenCalledTimes(3);
  });

  it("finishes the others when the first payee never gets a good answer", async () => {
    fake.tables.imported_transactions = FIVE.slice(0, 4).map((payee) => tx(payee));
    says({ "CORNER SHOP": { status: "bad_answer" } });
    const skips: string[][] = [];
    const progress: AskProgress[] = [];
    await runAskLoop({
      ask: (skip) => {
        skips.push(skip);
        return round(skip);
      },
      onAnswers: async () => {},
      onProgress: (p) => progress.push(p),
      wait: async () => {},
      signal: new AbortController().signal,
    });
    expect(skips).toEqual([[], ["CORNER SHOP"]]);
    expect(progress.at(-1)).toEqual({ state: "stopped", left: 1 });
    expect(asked().filter((name) => name === "CORNER SHOP")).toHaveLength(1);
  });
});
