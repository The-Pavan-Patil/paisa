import { describe, expect, it } from "vitest";
import type { Sorted } from "@/lib/sorting/sortRows";
import { reviewGroup } from "./importReview";
import {
  applyChoice,
  canRemember,
  initialState,
  keepEdits,
  reviewCounts,
  type ReviewRow,
  type RowState,
} from "./reviewEdits";

const PENDING: Sorted = {
  type: "pending", category: null, holdingId: null, sure: false, reason: null, flag: null, by: null,
};
const FOOD: Sorted = { ...PENDING, type: "expense", category: "Food", sure: true, reason: "Known name: Swiggy", by: "known_name" };
const SIP: Sorted = { ...PENDING, type: "investment_debit", holdingId: "sip", reason: "Looks like your SIP", by: "sip" };
const BROKER: Sorted = { ...PENDING, type: "investment_debit", reason: "Known name: Zerodha", by: "known_name" };

const row = (id: string, sorted: Sorted = PENDING, over: Partial<ReviewRow> = {}): ReviewRow => {
  const base = { id, direction: "debit" as const, payeeKey: "SHOP", group: reviewGroup({ review_status: "pending", sorted }), sorted };
  return { ...base, state: initialState(base), ...over };
};
/** Applies changes one after the other, the way the sheet does, and returns every row's state. */
const after = (rows: ReviewRow[], ...changes: [string, Partial<RowState>][]): Record<string, RowState> => {
  let current = rows;
  for (const [id, change] of changes) {
    const next = applyChoice(current, id, change);
    current = current.map((r) => ({ ...r, state: next[r.id] ?? r.state }));
  }
  return Object.fromEntries(current.map((r) => [r.id, r.state]));
};
const asFood: Partial<RowState> = { type: "expense", category: "Food" };

describe("a row in Needs you", () => {
  it("starts unticked, and one in another group starts ticked", () => {
    expect(row("a").state).toEqual({
      checked: false, type: "pending", category: null, holdingId: null, remember: true, chosen: false, filled: false,
    });
    expect(row("a", FOOD).state).toMatchObject({ checked: true, chosen: false, type: "expense", category: "Food" });
  });

  it("is ticked and chosen once it has everything it needs", () => {
    const rows = [row("a")];
    expect(after(rows, ["a", { type: "expense" }]).a).toMatchObject({ checked: false, chosen: false });
    expect(after(rows, ["a", { type: "expense" }], ["a", { category: "Food" }]).a).toMatchObject({ checked: true, chosen: true });
    expect(after(rows, ["a", { type: "investment_debit" }]).a).toMatchObject({ checked: false, chosen: false });
    expect(after(rows, ["a", { type: "investment_debit", holdingId: "h1" }]).a).toMatchObject({ checked: true, chosen: true });
    expect(after(rows, ["a", { type: "ignore" }]).a).toMatchObject({ checked: true, chosen: true });
  });

  it("cannot be ticked without its category or holding", () => {
    for (const r of [row("a"), row("a", BROKER), row("a", { ...FOOD, category: null })]) {
      expect(after([r], ["a", { checked: true }]).a).toMatchObject({ checked: false, chosen: false });
    }
  });

  it("is chosen when the owner ticks a guess", () => {
    expect(after([row("a", SIP)], ["a", { checked: true }]).a).toMatchObject({ checked: true, chosen: true, holdingId: "sip" });
  });

  it("loses its tick when its type changes to one that needs more", () => {
    const states = after([row("a")], ["a", asFood], ["a", { type: "investment_debit" }]);
    expect(states.a).toMatchObject({ checked: false, chosen: false, category: null, holdingId: null });
  });
});

describe("a row Paisa sorted", () => {
  it("is chosen only when the owner changes it, not when they untick or tick it", () => {
    const rows = [row("a", FOOD)];
    expect(after(rows, ["a", { checked: false }]).a).toMatchObject({ checked: false, chosen: false });
    expect(after(rows, ["a", { checked: false }], ["a", { checked: true }]).a).toMatchObject({ checked: true, chosen: false });
    expect(after(rows, ["a", { category: "Travel" }]).a).toMatchObject({ checked: true, chosen: true, category: "Travel" });
  });
});

describe("the other rows of the same payee", () => {
  it("are filled in and ticked", () => {
    const states = after([row("a"), row("b"), row("c", PENDING, { payeeKey: "OTHER" })], ["a", asFood]);
    expect(states.b).toMatchObject({ checked: true, chosen: true, type: "expense", category: "Food" });
    expect(states.c).toEqual(row("c").state);
  });

  it("are filled in but not ticked for an investment, because one broker can stand for many funds", () => {
    const states = after([row("a", BROKER), row("b", BROKER)], ["a", { holdingId: "h1" }]);
    expect(states.a).toMatchObject({ checked: true, chosen: true });
    expect(states.b).toMatchObject({ checked: false, chosen: false, type: "investment_debit", holdingId: "h1" });
  });

  it("are left alone without a payee, for the other direction, outside Needs you, or with Remember off", () => {
    const untouched = (rows: ReviewRow[], ...changes: [string, Partial<RowState>][]) =>
      expect(after(rows, ...changes).b).toEqual(rows[1]!.state);
    const none = { payeeKey: null };
    untouched([row("a", PENDING, none), row("b", PENDING, none)], ["a", asFood]);
    untouched([row("a"), row("b", PENDING, { direction: "credit" })], ["a", { type: "ignore" }]);
    untouched([row("a"), row("b", FOOD)], ["a", { type: "expense", category: "Travel" }]);
    untouched([row("a"), row("b")], ["a", { remember: false }], ["a", asFood]);
  });

  it("are left alone once the owner changed them, finished or not", () => {
    const rows = [row("a"), row("b"), row("c"), row("d")];
    const states = after(
      rows,
      ["b", { remember: false }],
      ["b", { type: "expense", category: "Travel" }],
      ["c", { type: "investment_debit" }],
      ["a", asFood],
      ["d", { checked: false }],
      ["a", { category: "Rent" }],
    );
    expect(states.b).toMatchObject({ category: "Travel" });
    expect(states.c).toMatchObject({ type: "investment_debit", holdingId: null, checked: false });
    expect(states.d).toMatchObject({ category: "Food", checked: false });
  });

  it("follow a change of mind, and go back when the choice is for one row only", () => {
    const rows = [row("a"), row("b")];
    expect(after(rows, ["a", asFood], ["a", { category: "Travel" }]).b).toMatchObject({ category: "Travel", checked: true });
    expect(after(rows, ["a", asFood], ["a", { remember: false }]).b).toEqual(row("b").state);
    expect(after(rows, ["a", asFood], ["a", { type: "investment_debit" }]).b).toEqual(row("b").state);
    expect(after(rows, ["a", asFood], ["a", { remember: false }], ["a", { remember: true }]).b).toMatchObject({
      category: "Food",
      checked: true,
    });
  });

  it("keep a better guess: their own SIP, or a salary", () => {
    const salary: Sorted = {
      ...PENDING, type: "salary_credit", reason: "Your salary is ₹82,000. This is ₹85,000.", by: "salary",
    };
    expect(after([row("a"), row("b", SIP)], ["a", asFood]).b).toEqual(row("b", SIP).state);
    const credit = { direction: "credit" as const };
    const rows = [row("a", PENDING, credit), row("b", salary, credit)];
    expect(after(rows, ["a", { type: "additional_credit" }]).b).toEqual(rows[1]!.state);
  });

  it("are not filled in with a salary", () => {
    const credit = { direction: "credit" as const };
    const rows = [row("a", PENDING, credit), row("b", PENDING, credit)];
    expect(after(rows, ["a", { type: "salary_credit" }]).b).toEqual(rows[1]!.state);
  });
});

describe("canRemember", () => {
  it("is true only for a row the owner chose, with a payee, that is not a salary", () => {
    const chosen = (type: RowState["type"], over: Partial<ReviewRow> = {}) =>
      row("a", PENDING, { state: { ...row("a").state, type, chosen: true }, ...over });
    expect(canRemember(chosen("ignore"))).toBe(true);
    expect(canRemember(chosen("salary_credit"))).toBe(false);
    expect(canRemember(chosen("ignore", { payeeKey: null }))).toBe(false);
    expect(canRemember(row("a", FOOD))).toBe(false);
  });
});

describe("initialState", () => {
  it("shows an earlier choice as chosen, with its own Remember", () => {
    const base = { group: "ready" as const, sorted: FOOD };
    expect(initialState(base, { chosen: true, remember: false })).toMatchObject({ chosen: true, remember: false, checked: true });
    expect(initialState(base, { chosen: false, remember: false })).toMatchObject({ chosen: false, remember: true });
    // Its holding was deleted since.
    const gone = { group: "needs_you" as const, sorted: { ...SIP, holdingId: null, sure: true } };
    expect(initialState(gone, { chosen: true, remember: true })).toMatchObject({ chosen: false, checked: false });
  });
});

describe("keepEdits", () => {
  it("keeps what is not saved yet, except a filled-in holding where Paisa now has its own match", () => {
    const suggested = { ...row("a", BROKER).state, holdingId: "h1", filled: true };
    const edits = { a: suggested, b: suggested, c: { ...suggested, filled: false, checked: true, chosen: true } };
    const rows = [{ id: "a", sorted: SIP }, { id: "b", sorted: BROKER }, { id: "c", sorted: SIP }];
    expect(keepEdits(edits, rows)).toEqual({ b: edits.b, c: edits.c });
  });
});

describe("reviewCounts", () => {
  it("counts what a save would do now", () => {
    const rows = [
      row("a", FOOD),
      row("b", FOOD, { state: { ...row("b", FOOD).state, checked: false } }),
      row("c", { ...PENDING, type: "own_transfer", sure: true }),
      row("d", { ...PENDING, type: "salary_credit", sure: true, flag: "confirms_salary" }),
      row("e"),
      row("f", SIP, { state: { ...row("f", SIP).state, checked: true, chosen: true } }),
    ];
    expect(reviewCounts(rows)).toEqual({ save: 2, leaveOut: 2, needYou: 1 });
  });
});
