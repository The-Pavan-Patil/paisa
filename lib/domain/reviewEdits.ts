import type { ModeChoice } from "@/lib/domain/importMessages";
import { isUnfinished, type ReviewGroup } from "@/lib/domain/importReview";
import type { Sorted, SortedBy } from "@/lib/sorting/sortRows";
import type { PayeeMode } from "@/types/database";

export type RowState = {
  /** Goes with the next save. */
  checked: boolean;
  type: Sorted["type"];
  category: string | null;
  holdingId: string | null;
  /** How long the choice holds, as the owner picked it. Null until they do: then the payee's own mode counts. */
  mode: ModeChoice | null;
  /** The owner decided this row. A row Paisa sorted is ticked, but not chosen. */
  chosen: boolean;
  /** Filled in from a choice for another row of the same payee, and not touched since. */
  filled: boolean;
};

/** A waiting row that can still be changed. */
export type ReviewRow = {
  id: string;
  direction: "credit" | "debit";
  payeeKey: string | null;
  /** How the payee is treated now. Null when a choice for this row cannot count for its payee. */
  mode: PayeeMode | null;
  group: ReviewGroup;
  sorted: Sorted;
  state: RowState;
};

const opensTicked = (group: ReviewGroup) => group !== "needs_you";

/** A row as it opens: what Paisa sorted, or what the owner chose before. Rows in Needs you are not ticked. */
export function initialState(
  row: Pick<ReviewRow, "group" | "sorted">,
  stored: { chosen: boolean; mode: ModeChoice | null } = { chosen: false, mode: null },
): RowState {
  const { type, category, holdingId } = row.sorted;
  const checked = opensTicked(row.group);
  const chosen = stored.chosen && checked;
  return { checked, type, category, holdingId, mode: chosen ? stored.mode : null, chosen, filled: false };
}

/** How long a choice for this row can hold. A salary is never remembered. */
export function modeOptions(row: Pick<ReviewRow, "mode" | "state">): ModeChoice[] {
  return row.mode === null || row.state.type === "salary_credit" ? ["once"] : ["always", "once", "ask"];
}

/** What the owner picked, or else how the payee is treated now. */
export function modeOf(row: Pick<ReviewRow, "mode" | "state">): ModeChoice {
  return modeOptions(row).length === 1 ? "once" : (row.state.mode ?? row.mode ?? "once");
}

/** What a save stores about the payee. Without a picked mode, the payee keeps the one it has. */
export function payeeChoice(row: Pick<ReviewRow, "mode" | "state">): { remember: boolean; mode: PayeeMode | null } {
  const remember = row.state.chosen && modeOf(row) !== "once";
  const picked = row.state.mode;
  return { remember, mode: remember && picked !== "once" ? picked : null };
}

/** The row still is what Paisa sorted it as, ticked or not. */
export function isAsSorted({ state, sorted }: Pick<ReviewRow, "sorted" | "state">): boolean {
  return (
    !state.chosen &&
    state.type === sorted.type &&
    state.category === sorted.category &&
    state.holdingId === sorted.holdingId
  );
}

function isTouched(row: ReviewRow): boolean {
  if (row.state.filled) return false;
  return !isAsSorted(row) || row.state.checked !== opensTicked(row.group);
}

/** With any other rule, the row has an answer that does not come from its payee. */
const FROM_PAYEE: ReadonlySet<SortedBy | null> = new Set([null, "payee", "known_name", "ai"] as const);

const decidesPayee = (row: ReviewRow) => !row.state.filled && payeeChoice(row).remember;

/** The rows that decide their payee. The last one counts, as in a save: the latest payment with a picked mode. */
function decidingRows(rows: ReviewRow[]): ReviewRow[] {
  const deciding = rows.filter(decidesPayee);
  return [...deciding.filter((r) => r.state.mode === null), ...deciding.filter((r) => r.state.mode !== null)];
}

function filledFrom(row: ReviewRow): RowState {
  // One broker can stand for many funds, so the owner still confirms each investment.
  const sure = modeOf(row) === "always" && row.state.type !== "investment_debit";
  return { ...row.state, checked: sure, chosen: sure, filled: true };
}

/** What changes when the owner edits one row, including other rows of the same payee. */
export function applyChoice(rows: ReviewRow[], id: string, change: Partial<RowState>): Record<string, RowState> {
  const row = rows.find((r) => r.id === id);
  if (!row) return {};

  const next: RowState = { ...row.state, ...change, filled: false };
  if (next.type !== "expense") next.category = null;
  if (next.type !== "investment_debit") next.holdingId = null;
  const finished = !isUnfinished(next);
  const decided = "type" in change || "category" in change || "holdingId" in change;
  if (decided) {
    next.checked = finished;
    next.chosen = finished;
  } else if (next.checked) {
    next.checked = finished;
    next.chosen ||= finished && (row.group === "needs_you" || row.state.filled);
  }

  const result: Record<string, RowState> = { [id]: next };
  const changesOthers = decided || "mode" in change || next.chosen !== row.state.chosen;
  if (!changesOthers || row.payeeKey === null) return result;

  const changed = { ...row, state: next };
  const others = rows.filter((r) => r.id !== id && r.payeeKey === row.payeeKey && r.direction === row.direction);
  const fills = decidesPayee(changed);
  // "Just this time" is about one row. The rest still follow another row the owner decided, if there is one.
  const source = fills ? changed : decidingRows(others).at(-1);
  for (const other of others) {
    if (isTouched(other) || !FROM_PAYEE.has(other.sorted.by)) continue;
    if (source && (fills || other.state.filled)) result[other.id] = filledFrom(source);
    else if (other.state.filled) result[other.id] = initialState(other);
  }
  return result;
}

/** The unsaved edits after one more. A row that is back to how it opened is not an edit, so answers still sort it. */
export function addEdit(
  edits: Record<string, RowState>,
  rows: ReviewRow[],
  id: string,
  change: Partial<RowState>,
): Record<string, RowState> {
  const next = { ...edits, ...applyChoice(rows, id, change) };
  for (const row of rows) {
    const state = next[row.id];
    if (state && !state.filled && !isTouched({ ...row, state })) delete next[row.id];
  }
  return next;
}

/** The edits of an upload as it opens. A refused save stored the owner's choices, but not what they filled in. */
export function fillAgain(rows: ReviewRow[]): Record<string, RowState> {
  let edits: Record<string, RowState> = {};
  for (const { id, state } of decidingRows(rows)) {
    const current = rows.map((r) => ({ ...r, state: edits[r.id] ?? r.state }));
    edits = addEdit(edits, current, id, { mode: state.mode });
  }
  return edits;
}

/** What a save would do now, and how many rows still wait for the owner. */
export function reviewCounts(rows: ReviewRow[]): { save: number; leaveOut: number; needYou: number } {
  const counts = { save: 0, leaveOut: 0, needYou: 0 };
  for (const { state, sorted, group } of rows) {
    const addsNothing =
      state.type === "own_transfer" ||
      state.type === "ignore" ||
      (state.type === "salary_credit" && sorted.flag === "confirms_salary");
    if (state.checked) counts[addsNothing ? "leaveOut" : "save"] += 1;
    else if (group === "needs_you" || state.filled) counts.needYou += 1;
  }
  return counts;
}

/** The unsaved edits after the rows were loaded again, for example because a holding was added. */
export function keepEdits(
  edits: Record<string, RowState>,
  rows: { id: string; sorted: Sorted | null }[],
): Record<string, RowState> {
  const matched = new Set(rows.filter((r) => r.sorted?.by === "sip" && r.sorted.holdingId).map((r) => r.id));
  return Object.fromEntries(
    Object.entries(edits).filter(([id, state]) => !(state.filled && !state.chosen && matched.has(id))),
  );
}

/**
 * The rows after answers arrived. One the owner touched keeps its place and what it was sorted as. A row that no
 * longer waits, because it was saved somewhere else, is always taken as it is now.
 */
export function keepTouched<T extends { id: string; group: ReviewGroup; sorted: Sorted | null }>(
  prev: T[],
  next: T[],
  edits: Record<string, RowState>,
): T[] {
  const before = new Map(prev.map((row) => [row.id, row]));
  return next.map((row) => {
    const old = edits[row.id] && before.get(row.id);
    return old?.sorted && row.sorted ? { ...row, group: old.group, sorted: old.sorted } : row;
  });
}
