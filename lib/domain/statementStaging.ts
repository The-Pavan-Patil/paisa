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

const words = (name: string) => normalizeText(withoutTitle(name)).split(" ").filter(Boolean);

/** The other party has every word of one of the owner's names. One word alone would match strangers. */
function isOwnAccount(narration: string, ownNames: string[][]): boolean {
  if (/\bSELF\s+TO\s+SELF\b/i.test(narration)) return true;
  const payee = new Set(words(readPayee(narration).name ?? ""));
  return ownNames.some((name) => name.length > 1 && name.every((word) => payee.has(word)));
}

export function buildStagingRows(p: ParsedStatement, ownNames: string[]): StagingRow[] {
  const keys = assignRowKeys(p.transactions.map(toKeyableRow));
  const names = ownNames.map(words);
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
