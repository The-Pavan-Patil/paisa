import type { AskProgress } from "@/lib/domain/askLoop";
import type { StatementCheck } from "@/lib/domain/statementCheck";
import type { CommitOutcome, SalaryResult } from "@/lib/domain/statementImportCommit";
import { formatPaise } from "@/lib/money";
import { formatDay, formatMonthLabel } from "@/lib/month";
import type { ImportResolutionType } from "@/types/database";

export const ROW_TYPE_LABELS: Record<ImportResolutionType, string> = {
  pending: "Not sorted",
  expense: "Expense",
  investment_debit: "Investment",
  investment: "Investment",
  salary_credit: "Salary",
  additional_credit: "Extra credit",
  credit: "Extra credit",
  own_transfer: "Own transfer",
  ignore: "Leave out",
};

/** "Expense · Food". The detail is a category or a holding. */
export function sortedAsText(type: ImportResolutionType, detail?: string | null): string {
  return detail ? `${ROW_TYPE_LABELS[type]} · ${detail}` : ROW_TYPE_LABELS[type];
}

/** How long a choice for a payee holds. */
export type ModeChoice = "always" | "once" | "ask";

export const MODE_LABELS: Record<ModeChoice, string> = {
  always: "From now on",
  once: "Just this time",
  ask: "Ask each time",
};

/** Shown where AI sorting can be turned on. `lib/ai/outgoing.ts` decides what is sent, so keep the two in step. */
export const AI_SENT_TEXT =
  "Paisa sends each payee's name, the rounded amount, the day of the month, how it was paid, how many payments there were, and your category names. Never UPI IDs, account numbers, notes or your own name.";

/** What the upload route returns. */
export type UploadResult = {
  batchId: string;
  from: string;
  to: string;
  total: number;
  new: number;
  repeats: number;
  /** Repeated rows that an earlier upload still holds unsaved. */
  waiting: { batchId: string; rows: number }[];
  check: StatementCheck;
};

export function rowsText(n: number): string {
  return `${n} row${n === 1 ? "" : "s"}`;
}

/** "1 Dec to 31 Dec 2026". The first year shows only when it differs. Dates are `YYYY-MM-DD`. */
export function dateRangeText(from: string, to: string): string {
  return `${formatDay(from, from.slice(0, 4) !== to.slice(0, 4))} to ${formatDay(to, true)}`;
}

/** Shown after an upload. */
export function uploadSummaryText(r: UploadResult): string {
  const range = dateRangeText(r.from, r.to);
  if (r.new === 0) {
    const known = r.total === 1 ? "The only row is" : `All ${rowsText(r.total)} are`;
    return `${range}: nothing new. ${known} already in Paisa.`;
  }
  if (r.repeats === 0) {
    return r.total === 1 ? `${range}: 1 new row.` : `${range}: ${rowsText(r.total)}, all new.`;
  }
  return `${range}: ${rowsText(r.total)}. ${r.new} new, ${r.repeats} already in Paisa.`;
}

/** A warning about missing rows, or null when the file is complete. */
export function statementCheckText(c: StatementCheck): string | null {
  if (c.status === "ok") return null;
  if (c.status === "unknown") {
    return "Paisa could not check this file for missing rows, because it has no summary.";
  }
  const parts: string[] = [];
  const countDiffers = c.rowsListed !== null && c.rowsListed !== c.rowsRead;
  if (countDiffers || c.differencePaise !== 0) parts.push("Some rows may be missing.");
  if (c.rowsListed !== null && countDiffers) {
    parts.push(`The bank lists ${rowsText(c.rowsListed)} and Paisa read ${c.rowsRead}.`);
  }
  if (c.differencePaise !== 0) {
    parts.push(`The balances differ by ${formatPaise(Math.abs(c.differencePaise))}.`);
  }
  if (c.rowsOutside) {
    const [are, dates] = c.rowsOutside === 1 ? ["is", "its date"] : ["are", "their dates"];
    parts.push(`${rowsText(c.rowsOutside)} ${are} dated outside this statement's dates. Check ${dates} before saving.`);
  }
  return parts.join(" ");
}

function salaryOutcomeText(s: SalaryResult): string {
  const month = formatMonthLabel(s.month);
  switch (s.outcome) {
    case "set":
      return `Salary for ${month} was set from the statement.`;
    case "confirmed":
      return `Salary for ${month} matches the statement.`;
    case "kept":
      return `Your salary for ${month} was kept, and the statement's amount was not added.`;
    case "updated":
      return `Salary for ${month} was changed to the statement's amount.`;
    case "extra_credit":
      return `${month} already has a salary, so the second one was added as extra credit.`;
  }
}

/** Shown after a save. */
export function saveResultText(o: Extract<CommitOutcome, { status: "saved" }>): string {
  const parts: string[] = [];
  if (o.saved && o.leftOut) parts.push(`${rowsText(o.saved)} saved, ${o.leftOut} left out.`);
  else if (o.saved) parts.push(`${rowsText(o.saved)} saved.`);
  else if (o.leftOut) parts.push(`${rowsText(o.leftOut)} left out.`);
  else parts.push("Nothing new to save.");
  if (o.waiting) parts.push(`${o.waiting} still waiting.`);
  for (const s of o.salary) {
    parts.push(salaryOutcomeText(s));
    if (s.movedPaise) parts.push(`The ${formatPaise(s.movedPaise)} saved earlier is now extra credit.`);
  }
  return parts.join(" ");
}

/** Above the Save button: "71 to save, 7 to leave out. 6 still need you." */
export function reviewCountText(c: { save: number; leaveOut: number; needYou: number }): string {
  const ticked = [c.save ? `${c.save} to save` : null, c.leaveOut ? `${c.leaveOut} to leave out` : null];
  const parts = [`${ticked.filter(Boolean).join(", ") || "Nothing ticked yet"}.`];
  if (c.needYou) parts.push(`${c.needYou} still ${c.needYou === 1 ? "needs" : "need"} you.`);
  return parts.join(" ");
}

/** How the sorting by AI goes, above the rows. Null when there is nothing to say. */
export function aiProgressText({ state, left }: AskProgress): string | null {
  const payees = `payee${left === 1 ? "" : "s"}`;
  switch (state) {
    case "working":
      return `Sorting ${left} new ${payees}…`;
    case "stopped":
      return `${left} ${payees} could not be sorted by AI.`;
    case "no_name":
      return `${left} ${payees} could not be sorted by AI, because Paisa does not know your full name. Add it in Settings.`;
    case "done":
      return null;
  }
}

function paymentsText(n: number, other = ""): string {
  return `${n} ${other}payment${n === 1 ? "" : "s"}`;
}

/** Next to the tick that changes the payee's other payments too, or null when there are none. */
export function alsoChangeText(others: { open: number; closed: number }): string | null {
  const inClosed =
    others.closed === 1
      ? "is in a closed month and stays as it is."
      : "are in closed months and stay as they are.";
  if (!others.open) return others.closed ? `${paymentsText(others.closed, "other ")} ${inClosed}` : null;
  const offer = `Also change ${paymentsText(others.open, "other ")}`;
  return others.closed ? `${offer}. ${others.closed} more ${inClosed}` : offer;
}

/** Shown after a correction. */
export function correctionResultText(r: { changed: number; closedOthers: number; remembered: boolean }): string {
  if (!r.changed && !r.closedOthers) return r.remembered ? "Remembered for next time." : "Nothing to change.";
  const changed = `${paymentsText(r.changed)} changed.`;
  if (!r.closedOthers) return changed;
  return `${changed} ${r.closedOthers} in ${r.closedOthers === 1 ? "a closed month was" : "closed months were"} not.`;
}

/** Asked on a salary row when the month's salary is set to another amount. */
export function salaryQuestionText(q: { month: string; currentPaise: number; statementPaise: number }): string {
  return `Your salary for ${formatMonthLabel(q.month)} is ${formatPaise(q.currentPaise)}. The statement shows ${formatPaise(q.statementPaise)}.`;
}

/** The dates an upload covers. Uploads from before statements had dates show the month picked for them. */
export function batchPeriodText(b: {
  statement_from: string | null;
  statement_to: string | null;
  month: string | null;
}): string {
  if (b.statement_from && b.statement_to) return dateRangeText(b.statement_from, b.statement_to);
  return b.month ? formatMonthLabel(b.month.slice(0, 7)) : "—";
}
