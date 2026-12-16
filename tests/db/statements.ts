import { assignRowKeys, toKeyableRow } from "@/lib/domain/statementRowKey";
import { rupeesToPaise } from "@/lib/money";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";
import { buildHdfcWorkbook, type FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { json, type TestDb } from "./harness";

export type StageResult = {
  batch_id: string;
  total: number;
  new: number;
  repeats: number;
  waiting: { batch_id: string; rows: number }[];
};

export const OPENING = 100_000;

/** The SQL that stages an invented statement, read by the real parser. */
export function stageSql(txns: FixtureTxn[]): string {
  const file = buildHdfcWorkbook({ txns, opening: OPENING, from: "01/12/2026", to: "31/12/2026" });
  const parsed = parseHdfcXls(file);
  const keys = assignRowKeys(parsed.transactions.map(toKeyableRow));
  const batch = {
    source_filename: "statement.xls",
    statement_from: parsed.statementFrom,
    statement_to: parsed.statementTo,
    opening_balance_paise: rupeesToPaise(OPENING),
    closing_balance_paise: null,
    statement_check: { status: "ok" },
  };
  const rows = parsed.transactions.map((t, i) => ({
    txn_date: t.date,
    amount_paise: rupeesToPaise(t.amount),
    direction: t.direction,
    bank_ref: t.bankRef,
    dedup_key: keys[i],
    narration_raw: t.narrationRaw,
    normalized_merchant: t.merchantClean,
    detected_type: t.suggestedType,
    confidence_score: t.confidence,
    resolution_type: t.suggestedType,
    resolved_category_name: t.suggestedCategory,
    suggested_category_id: null,
    closing_balance_paise: rupeesToPaise(t.closingBalanceSnapshot),
    staging_meta: { requires_fund_name: t.requiresFundName === true, fund_name: t.fundNameHint ?? null },
  }));
  return `select public.stage_statement_import(${json(batch)}, ${json(rows)}) as r`;
}

export async function stage(db: TestDb, userId: string, txns: FixtureTxn[]): Promise<StageResult> {
  const [row] = await db.select<{ r: StageResult }>(userId, stageSql(txns));
  return row!.r;
}
