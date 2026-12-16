import { rupeesToPaise } from "@/lib/money";
import type { ParsedStatement } from "@/lib/parsers/hdfc-xls";

/** Is the file complete? `unknown` means the bank's own summary was missing, so nothing could be compared. */
export type StatementCheck =
  | { status: "ok" }
  | { status: "unknown" }
  | { status: "mismatch"; differencePaise: number; rowsRead: number; rowsListed: number | null };

/** Compares the rows we read with the balances and row counts the bank states in the same file. */
export function checkStatement(s: Pick<ParsedStatement, "summary" | "transactions">): StatementCheck {
  if (!s.summary) return { status: "unknown" };

  const { opening, closing, debitCount, creditCount } = s.summary;
  const movedPaise = s.transactions.reduce(
    (sum, t) => sum + (t.direction === "credit" ? 1 : -1) * rupeesToPaise(t.amount),
    0,
  );
  const differencePaise = rupeesToPaise(closing) - (rupeesToPaise(opening) + movedPaise);
  const rowsRead = s.transactions.length;
  const rowsListed = debitCount === null || creditCount === null ? null : debitCount + creditCount;

  if (differencePaise === 0 && (rowsListed === null || rowsListed === rowsRead)) return { status: "ok" };
  return { status: "mismatch", differencePaise, rowsRead, rowsListed };
}
