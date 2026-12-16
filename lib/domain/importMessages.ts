import type { StatementCheck } from "@/lib/domain/statementCheck";
import { formatPaise } from "@/lib/money";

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
  const day = (date: string, year: boolean) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      ...(year ? { year: "numeric" } : {}),
      timeZone: "UTC",
    });
  return `${day(from, from.slice(0, 4) !== to.slice(0, 4))} to ${day(to, true)}`;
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
  const parts = ["Some rows may be missing."];
  if (c.rowsListed !== null && c.rowsListed !== c.rowsRead) {
    parts.push(`The bank lists ${rowsText(c.rowsListed)} and Paisa read ${c.rowsRead}.`);
  }
  if (c.differencePaise !== 0) {
    parts.push(`The balances differ by ${formatPaise(Math.abs(c.differencePaise))}.`);
  }
  return parts.join(" ");
}
