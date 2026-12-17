import { describe, expect, it } from "vitest";
import type { Sorted } from "@/lib/sorting/sortRows";
import { reviewGroup } from "./importReview";
import {
  addEdit,
  applyChoice,
  fillAgain,
  initialState,
  isAsSorted,
  keepEdits,
  keepTouched,
  modeOf,
  modeOptions,
  payeeChoice,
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
const AI: Sorted = { ...FOOD, by: "ai", reason: "Sorted by AI" };
const LAST_TIME: Sorted = { ...PENDING, type: "expense", category: "Travel", reason: "Last time: Travel", by: "payee" };
const REVERSED: Sorted = { ...PENDING, type: "ignore", sure: true, reason: "Reversed on 9 Dec", by: "reversal" };

const row = (id: string, sorted: Sorted = PENDING, over: Partial<ReviewRow> = {}): ReviewRow => {
  const group = reviewGroup({ review_status: "pending", sorted });
  const base = { id, direction: "debit" as const, payeeKey: "SHOP", mode: "always" as const, group, sorted };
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

describe("a payee with two decided rows", () => {
  const decided = (id: string, category: string, mode: RowState["mode"]) =>
    row(id, PENDING, { mode: "ask", state: { ...row(id).state, type: "expense", category, mode, checked: true, chosen: true } });
  const rows = [decided("a", "Food", "always"), decided("b", "Travel", null), row("c", PENDING, { mode: "ask" }), row("d", PENDING, { mode: "ask" })];

  it("fills in the rest from the one with a picked mode, as a save remembers that one", () => {
    const states = after(rows, ["c", { type: "expense", category: "Rent" }], ["c", { mode: "once" }]);
    expect(states.d).toMatchObject({ category: "Food", filled: true });
    expect(fillAgain(rows).d).toMatchObject({ category: "Food", filled: true });
  });
});

describe("a row in Needs you", () => {
  it("starts unticked, and one in another group starts ticked", () => {
    expect(row("a").state).toEqual({
      checked: false, type: "pending", category: null, holdingId: null, mode: null, chosen: false, filled: false,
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

  it("are left alone without a payee, for the other direction, or with Just this time", () => {
    const untouched = (rows: ReviewRow[], ...changes: [string, Partial<RowState>][]) =>
      expect(after(rows, ...changes).b).toEqual(rows[1]!.state);
    const none = { payeeKey: null, mode: null };
    untouched([row("a", PENDING, none), row("b", PENDING, none)], ["a", asFood]);
    untouched([row("a"), row("b", PENDING, { direction: "credit" })], ["a", { type: "ignore" }]);
    untouched([row("a"), row("b")], ["a", { mode: "once" }], ["a", asFood]);
  });

  it("are filled in wherever they are listed", () => {
    const leaveOut: Sorted = { ...PENDING, type: "ignore", sure: true, reason: "You chose this before", by: "payee" };
    for (const sorted of [FOOD, AI, LAST_TIME, leaveOut]) {
      const rows = [row("a"), row("b", sorted)];
      expect(after(rows, ["a", { type: "expense", category: "Rent" }]).b).toMatchObject({ category: "Rent", checked: true, chosen: true });
    }
  });

  it("corrects every AI row of a payee at once, with From now on", () => {
    const rows = [row("a", AI, { mode: "always" }), row("b", AI, { mode: "always" })];
    expect(after(rows, ["a", { category: "Travel" }]).b).toMatchObject({ category: "Travel", checked: true, chosen: true });
  });

  it("fills but does not tick the others with Ask each time", () => {
    const friend = [row("a", PENDING, { mode: "ask" }), row("b", PENDING, { mode: "ask" })];
    expect(after(friend, ["a", asFood]).b).toMatchObject({ category: "Food", checked: false, chosen: false, filled: true });
    const shop = [row("a", AI, { mode: "always" }), row("b", AI, { mode: "always" })];
    expect(after(shop, ["a", { mode: "ask" }], ["a", { category: "Travel" }]).b).toMatchObject({ category: "Travel", checked: false });
  });

  it("leaves the others alone with Just this time", () => {
    const rows = [row("a", AI, { mode: "always" }), row("b", AI, { mode: "always" })];
    expect(after(rows, ["a", { mode: "once" }], ["a", { category: "Travel" }]).b).toEqual(rows[1]!.state);
  });

  it("show the same mode as the row they were filled in from", () => {
    const friend = [row("a", PENDING, { mode: "ask" }), row("b", PENDING, { mode: "ask" })];
    const states = after(friend, ["a", asFood], ["a", { mode: "always" }]);
    expect(states.b).toMatchObject({ checked: true, chosen: true, mode: "always" });
    expect(after(friend, ["a", asFood], ["b", { checked: true }]).b).toMatchObject({ chosen: true, category: "Food", mode: null });
  });

  it("still follow the row that decided them when another one is for Just this time", () => {
    const rows = [row("a", AI), row("b", AI), row("c", AI)];
    const exception: [string, Partial<RowState>][] = [["c", { category: "Rent" }], ["c", { mode: "once" }]];
    const states = after(rows, ["a", { category: "Travel" }], ...exception);
    expect(states.b).toMatchObject({ category: "Travel", checked: true, filled: true });
    expect(states.c).toMatchObject({ category: "Rent", mode: "once" });
    expect(after(rows, ["a", { category: "Travel" }], ["b", { mode: "once" }]).c).toMatchObject({ category: "Travel", filled: true });
  });

  it("are left alone when the owner only unticked them", () => {
    const rows = [row("a", AI), row("b", AI)];
    expect(after(rows, ["b", { checked: false }], ["a", { category: "Travel" }]).b).toMatchObject({ category: "Food", checked: false });
  });

  it("are left alone once the owner changed them, finished or not", () => {
    const rows = [row("a"), row("b"), row("c"), row("d")];
    const states = after(
      rows,
      ["b", { mode: "once" }],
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
    expect(after(rows, ["a", asFood], ["a", { mode: "once" }]).b).toEqual(row("b").state);
    expect(after(rows, ["a", asFood], ["a", { type: "investment_debit" }]).b).toEqual(row("b").state);
    expect(after(rows, ["a", asFood], ["a", { mode: "once" }], ["a", { mode: "always" }]).b).toMatchObject({
      category: "Food",
      checked: true,
    });
  });

  it("keep what comes before the payee: their own SIP, a reversal, or a salary", () => {
    const salary: Sorted = {
      ...PENDING, type: "salary_credit", reason: "Your salary is ₹82,000. This is ₹85,000.", by: "salary",
    };
    for (const sorted of [SIP, REVERSED]) {
      expect(after([row("a"), row("b", sorted, { mode: null })], ["a", asFood]).b).toEqual(row("b", sorted).state);
    }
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

describe("a Last time row", () => {
  it("is chosen when the owner ticks it, and keeps what it was", () => {
    const rows = [row("a", LAST_TIME, { mode: "ask" }), row("b", LAST_TIME, { mode: "ask" })];
    const states = after(rows, ["a", { checked: true }]);
    expect(states.a).toMatchObject({ checked: true, chosen: true, type: "expense", category: "Travel" });
    expect(payeeChoice({ ...rows[0]!, state: states.a! })).toEqual({ remember: true, mode: null });
    expect(states.b).toMatchObject({ checked: false, chosen: false, category: "Travel" });
    expect(isAsSorted({ ...rows[1]!, state: states.b! })).toBe(true);
  });
});

describe("how a payee is remembered", () => {
  const chosen = (type: RowState["type"], over: Partial<RowState> = {}): RowState => ({ ...row("a").state, type, chosen: true, ...over });

  it("follows the payee until the owner picks", () => {
    const state = { ...row("a").state, chosen: true, type: "expense" as const };
    expect(modeOf({ mode: "ask", state })).toBe("ask");
    expect(modeOf({ mode: "always", state })).toBe("always"); // the model answered later
    expect(modeOf({ mode: "always", state: { ...state, mode: "ask" } })).toBe("ask");
    expect(modeOptions({ mode: "ask", state })).toEqual(["always", "once", "ask"]);
    expect(modeOptions({ mode: null, state })).toEqual(["once"]);
  });

  it("is only this time for a salary, whatever was picked before", () => {
    const salary = { mode: "always" as const, state: chosen("salary_credit", { mode: "always" }) };
    expect(modeOptions(salary)).toEqual(["once"]);
    expect(modeOf(salary)).toBe("once");
    expect(payeeChoice(salary)).toEqual({ remember: false, mode: null });
  });

  it("is saved for a row the owner decided, with the mode only when they picked one", () => {
    expect(payeeChoice({ mode: "ask", state: chosen("ignore") })).toEqual({ remember: true, mode: null });
    expect(payeeChoice({ mode: "ask", state: chosen("ignore", { mode: "always" }) })).toEqual({ remember: true, mode: "always" });
    expect(payeeChoice({ mode: "always", state: chosen("ignore", { mode: "ask" }) })).toEqual({ remember: true, mode: "ask" });
    expect(payeeChoice({ mode: "always", state: chosen("ignore", { mode: "once" }) })).toEqual({ remember: false, mode: null });
    expect(payeeChoice({ mode: null, state: chosen("ignore") })).toEqual({ remember: false, mode: null });
    expect(payeeChoice(row("a", AI))).toEqual({ remember: false, mode: null });
  });
});

describe("initialState", () => {
  it("shows an earlier choice as chosen, with what the owner picked", () => {
    const base = { group: "ready" as const, sorted: FOOD };
    expect(initialState(base, { chosen: true, mode: "once" })).toMatchObject({ chosen: true, mode: "once", checked: true });
    expect(initialState(base, { chosen: true, mode: null })).toMatchObject({ chosen: true, mode: null });
    expect(initialState(base, { chosen: false, mode: "ask" })).toMatchObject({ chosen: false, mode: null });
    // Its holding was deleted since.
    const gone = { group: "needs_you" as const, sorted: { ...SIP, holdingId: null, sure: true } };
    expect(initialState(gone, { chosen: true, mode: "ask" })).toMatchObject({ chosen: false, checked: false, mode: null });
  });
});

describe("isAsSorted", () => {
  it("is true until the owner, or a choice for the same payee, makes it something else", () => {
    const rows = [row("a", AI), row("b", AI)];
    const is = (...changes: [string, Partial<RowState>][]) => {
      const states = after(rows, ...changes);
      return rows.map((r) => isAsSorted({ ...r, state: states[r.id]! }));
    };
    expect(is()).toEqual([true, true]);
    expect(is(["a", { checked: false }])).toEqual([true, true]);
    expect(is(["a", { category: "Travel" }])).toEqual([false, false]);
    expect(is(["a", { category: "Travel" }], ["a", { mode: "ask" }])).toEqual([false, false]);
    expect(is(["a", { type: "investment_debit" }])).toEqual([false, true]);
  });
});

describe("addEdit", () => {
  it("drops a row that went back to how it opened, so an answer can still sort it", () => {
    const rows = [row("a"), row("b")];
    const filled = addEdit({}, rows, "a", asFood);
    expect(Object.keys(filled)).toEqual(["a", "b"]);
    const now = rows.map((r) => ({ ...r, state: filled[r.id]! }));
    expect(Object.keys(addEdit(filled, now, "a", { mode: "once" }))).toEqual(["a"]);
  });

  it("keeps what the owner unticked, and edits of rows that are not listed", () => {
    const other = row("z").state;
    expect(addEdit({ z: other }, [row("a", AI)], "a", { checked: false })).toEqual({
      z: other,
      a: { ...row("a", AI).state, checked: false },
    });
  });
});

describe("fillAgain", () => {
  /** A row the owner decided, as it opens after a save was refused. */
  const stored = (id: string, category: string, mode: RowState["mode"]) => {
    const sorted: Sorted = { ...FOOD, category, reason: "Your choice", by: "owner" };
    return row(id, sorted, { state: initialState({ group: "ready", sorted }, { chosen: true, mode }) });
  };

  it("fills in the payee's other rows as before the refused save, so the AI's answer does not come back", () => {
    const ask = fillAgain([stored("a", "Travel", "ask"), row("b", AI)]);
    expect(ask.b).toMatchObject({ category: "Travel", checked: false, chosen: false, filled: true });
    expect(fillAgain([row("a", AI), stored("b", "Travel", null)]).a).toMatchObject({ category: "Travel", checked: true });
  });

  it("leaves the rows alone that nothing was decided for", () => {
    expect(fillAgain([row("a", AI), row("b", AI)])).toEqual({});
    expect(fillAgain([stored("a", "Travel", "once"), row("b", AI)])).toEqual({});
  });

  it("never changes a row the owner decided", () => {
    const edits = fillAgain([stored("a", "Travel", "always"), stored("b", "Rent", "once"), row("c", AI)]);
    expect(edits.b?.category ?? "Rent").toBe("Rent");
    expect(edits.c).toMatchObject({ category: "Travel" });
  });
});

describe("keepTouched", () => {
  const listed = (id: string, sorted: Sorted | null, mode: "always" | "ask" | null) => ({
    id,
    sorted,
    mode,
    group: reviewGroup({ review_status: sorted ? "pending" : "imported", sorted }),
  });
  const edits = { a: { ...row("a").state, ...asFood, checked: true, chosen: true } };

  it("keeps the place of a row the owner touched, and takes its new mode", () => {
    const prev = [listed("a", PENDING, "ask"), listed("b", PENDING, "ask")];
    const next = [listed("a", AI, "always"), listed("b", AI, "always")];
    expect(keepTouched(prev, next, edits)).toEqual([{ ...prev[0], mode: "always" }, next[1]]);
  });

  it("takes everything new of a row that was saved meanwhile, or was not there", () => {
    const saved = [listed("a", null, null)];
    expect(keepTouched([listed("a", PENDING, "ask")], saved, edits)).toEqual(saved);
    const waiting = [listed("a", PENDING, "ask")];
    expect(keepTouched(saved, waiting, edits)).toEqual(waiting);
    expect(keepTouched([], waiting, edits)).toEqual(waiting);
  });
});

describe("keepEdits", () => {
  it("keeps what is not saved yet, except a filled-in holding where Paisa now has its own match", () => {
    const suggested = { ...row("a", BROKER).state, holdingId: "h1", filled: true };
    const edits = { a: suggested, b: suggested, c: { ...suggested, filled: false, checked: true, chosen: true } };
    const rows = [{ id: "a", sorted: SIP }, { id: "b", sorted: BROKER }, { id: "c", sorted: SIP }];
    expect(keepEdits(edits, rows)).toEqual({ b: edits.b, c: edits.c });
  });

  it("keeps what was filled in over the holding of last time", () => {
    const lastTime: Sorted = { ...SIP, reason: "Last time: Investment", by: "payee" };
    const edits = { a: { ...row("a").state, ...asFood, filled: true } };
    expect(keepEdits(edits, [{ id: "a", sorted: lastTime }])).toEqual(edits);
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

  it("counts a row that was filled in but not ticked as one that needs the owner, in any group", () => {
    const rows = [row("a", AI), row("b", AI), row("c", AI)];
    const states = after(rows, ["a", { mode: "ask" }], ["a", { category: "Travel" }], ["b", { checked: true }]);
    expect(states.b).toMatchObject({ checked: true, chosen: true, category: "Travel" });
    const now = rows.map((r) => ({ ...r, state: states[r.id]! }));
    expect(reviewCounts(now)).toEqual({ save: 2, leaveOut: 0, needYou: 1 });
  });
});
