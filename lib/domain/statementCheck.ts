import { rupeesToPaise } from "@/lib/money";
import type { ParsedStatement } from "@/lib/parsers/hdfc-xls";

/**
 * Was the file read completely and correctly? `unknown` means the bank's own summary was missing, so
 * nothing could be compared. `rowsOutside` counts rows dated outside the range the statement covers.
 */
export type StatementCheck =
  | { status: "ok" }
  | { status: "unknown" }
  | { status: "mismatch"; differencePaise: number; rowsRead: number; rowsListed: number | null; rowsOutside: number };

type CheckedStatement = Pick<ParsedStatement, "summary" | "transactions" | "statementFrom" | "statementTo">;

/** The first date that is not on the calendar, such as 18 December read as month 18. */
export function impossibleDate(transactions: { date: string }[]): string | null {
  const real = (d: string) => new Date(`${d}T00:00:00Z`).toJSON()?.slice(0, 10) === d;
  return transactions.find((t) => !real(t.date))?.date ?? null;
}

/** Compares the rows we read with the dates, balances and row counts the bank states in the same file. */
export function checkStatement(s: CheckedStatement): StatementCheck {
  const rowsRead = s.transactions.length;
  const rowsOutside = s.transactions.filter((t) => t.date < s.statementFrom || t.date > s.statementTo).length;
  if (!s.summary) {
    return rowsOutside
      ? { status: "mismatch", differencePaise: 0, rowsRead, rowsListed: null, rowsOutside }
      : { status: "unknown" };
  }

  const { opening, closing, debitCount, creditCount } = s.summary;
  const movedPaise = s.transactions.reduce(
    (sum, t) => sum + (t.direction === "credit" ? 1 : -1) * rupeesToPaise(t.amount),
    0,
  );
  const differencePaise = rupeesToPaise(closing) - (rupeesToPaise(opening) + movedPaise);
  const rowsListed = debitCount === null || creditCount === null ? null : debitCount + creditCount;

  const complete = differencePaise === 0 && (rowsListed === null || rowsListed === rowsRead);
  if (complete && !rowsOutside) return { status: "ok" };
  return { status: "mismatch", differencePaise, rowsRead, rowsListed, rowsOutside };
}
