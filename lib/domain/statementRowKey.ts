import { rupeesToPaise } from "@/lib/money";
import type { ParsedTransaction } from "@/lib/parsers/hdfc-xls";

/** What identifies a bank row. The bank text is left out on purpose: the bank masks it in some exports only. */
export type KeyableRow = {
  date: string;
  amountPaise: number;
  direction: "credit" | "debit";
  bankRef: string | null;
};

export function toKeyableRow(t: ParsedTransaction): KeyableRow {
  return { date: t.date, amountPaise: rupeesToPaise(t.amount), direction: t.direction, bankRef: t.bankRef };
}

/**
 * One key per row, in the same order. Rows that look identical are numbered from 1 in file order, so two
 * real payments stay apart and a longer export of the same days gives the same keys again.
 */
export function assignRowKeys(rows: KeyableRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = `v2|${r.date}|${r.amountPaise}|${r.direction}|${r.bankRef ?? "-"}`;
    const position = (seen.get(base) ?? 0) + 1;
    seen.set(base, position);
    return `${base}|${position}`;
  });
}
