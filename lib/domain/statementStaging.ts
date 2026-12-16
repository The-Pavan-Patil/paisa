import { assignRowKeys, toKeyableRow } from "@/lib/domain/statementRowKey";
import { rupeesToPaise } from "@/lib/money";
import type { ParsedStatement } from "@/lib/parsers/hdfc-xls";
import { normalizeText, readPayee, withoutTitle } from "@/lib/sorting/payee";

/** One row of `p_rows` for `stage_statement_import`. Facts only: sorting happens when the upload is opened. */
export type StagingRow = {
  txn_date: string;
  amount_paise: number;
  direction: "credit" | "debit";
  bank_ref: string | null;
  dedup_key: string;
  narration_raw: string;
  normalized_merchant: string;
  closing_balance_paise: number;
  resolution_type: "pending";
  staging_meta: { own_account: boolean };
};

/** The words of a name in one order, so "A B EXAMPLE" and "EXAMPLE A B" are the same person. */
const wordsOf = (name: string) => normalizeText(withoutTitle(name)).split(" ").filter(Boolean).sort().join(" ");

/**
 * The other party has exactly one of the owner's names. With more words it can be a relative or a firm, and
 * one word alone would match strangers.
 */
function isOwnAccount(narration: string, ownNames: string[]): boolean {
  if (/\bSELF\s+TO\s+SELF\b/i.test(narration)) return true;
  const payee = wordsOf(readPayee(narration).name ?? "");
  return payee.includes(" ") && ownNames.includes(payee);
}

export function buildStagingRows(p: ParsedStatement, ownNames: string[]): StagingRow[] {
  const keys = assignRowKeys(p.transactions.map(toKeyableRow));
  const names = ownNames.map(wordsOf);
  return p.transactions.map((t, i) => ({
    txn_date: t.date,
    amount_paise: rupeesToPaise(t.amount),
    direction: t.direction,
    bank_ref: t.bankRef,
    dedup_key: keys[i]!,
    narration_raw: t.narrationRaw,
    normalized_merchant: t.merchantClean,
    closing_balance_paise: rupeesToPaise(t.closingBalanceSnapshot),
    resolution_type: "pending",
    staging_meta: { own_account: isOwnAccount(t.narrationRaw, names) },
  }));
}
