import { isUnfinished, type ReviewGroup } from "@/lib/domain/importReview";
import type { Sorted } from "@/lib/sorting/sortRows";

export type RowState = {
  /** Goes with the next save. */
  checked: boolean;
  type: Sorted["type"];
  category: string | null;
  holdingId: string | null;
  remember: boolean;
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
  group: ReviewGroup;
  sorted: Sorted;
  state: RowState;
};

/** A row as it opens: what Paisa sorted, or what the owner chose before. Rows in Needs you are not ticked. */
export function initialState(
  row: Pick<ReviewRow, "group" | "sorted">,
  stored: { chosen: boolean; remember: boolean } = { chosen: false, remember: false },
): RowState {
  const { type, category, holdingId } = row.sorted;
  const checked = row.group !== "needs_you";
  const chosen = stored.chosen && checked;
  return { checked, type, category, holdingId, remember: chosen ? stored.remember : true, chosen, filled: false };
}

/** Whether "Remember" means anything for this row. */
export function canRemember(row: Pick<ReviewRow, "payeeKey" | "state">): boolean {
  return row.state.chosen && row.state.type !== "salary_credit" && row.payeeKey !== null;
}

function isTouched({ state, sorted }: ReviewRow): boolean {
  if (state.filled) return false;
  return (
    state.chosen ||
    state.type !== sorted.type ||
    state.category !== sorted.category ||
    state.holdingId !== sorted.holdingId
  );
}

/** Sorting trusts a SIP or a salary more than a remembered payee, so a choice for the payee does too. */
const hasBetterGuess = ({ sorted }: ReviewRow) => sorted.holdingId !== null || sorted.type === "salary_credit";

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
    next.chosen ||= finished && row.group === "needs_you";
  }

  const result: Record<string, RowState> = { [id]: next };
  const changesOthers = decided || "remember" in change || next.chosen !== row.state.chosen;
  if (!changesOthers || row.payeeKey === null) return result;

  const fills = next.remember && canRemember({ payeeKey: row.payeeKey, state: next });
  // One broker can stand for many funds, so the owner still confirms each investment.
  const sure = next.type !== "investment_debit";
  for (const other of rows) {
    const samePayee = other.payeeKey === row.payeeKey && other.direction === row.direction;
    if (other.id === id || !samePayee || other.group !== "needs_you" || isTouched(other)) continue;
    if (fills && !hasBetterGuess(other)) {
      result[other.id] = { ...next, remember: true, checked: sure, chosen: sure, filled: true };
    } else if (other.state.filled) {
      result[other.id] = initialState(other);
    }
  }
  return result;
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
    else if (group === "needs_you") counts.needYou += 1;
  }
  return counts;
}

/** The unsaved edits after the rows were loaded again, for example because a holding was added. */
export function keepEdits(
  edits: Record<string, RowState>,
  rows: { id: string; sorted: Sorted | null }[],
): Record<string, RowState> {
  const matched = new Set(rows.filter((r) => r.sorted?.holdingId).map((r) => r.id));
  return Object.fromEntries(
    Object.entries(edits).filter(([id, state]) => !(state.filled && !state.chosen && matched.has(id))),
  );
}
