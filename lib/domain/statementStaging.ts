import { assignRowKeys, toKeyableRow } from "@/lib/domain/statementRowKey";
import { rupeesToPaise } from "@/lib/money";
import type { ParsedStatement, ParsedTransaction } from "@/lib/parsers/hdfc-xls";
import type { ImportResolutionType } from "@/types/database";

/** Salaries already set, by month ("YYYY-MM"). The default counts only for a month that has none. */
export type SalaryContext = { salaryPaiseByMonth: Record<string, number>; defaultSalaryPaise: number | null };

/** One row of `p_rows` for `stage_statement_import`. */
export type StagingRow = {
  txn_date: string;
  amount_paise: number;
  direction: "credit" | "debit";
  bank_ref: string | null;
  dedup_key: string;
  narration_raw: string;
  normalized_merchant: string;
  detected_type: string;
  confidence_score: number;
  resolution_type: ImportResolutionType;
  resolved_category_name: string | null;
  suggested_category_id: string | null;
  closing_balance_paise: number;
  staging_meta: { requires_fund_name: boolean; fund_name: string | null };
};

const SALARY_WORD = /(?<![a-z])salary(?![a-z])/i;

/** A credit with the employer's name, the word "salary", or exactly the month's salary. */
export function looksLikeSalary(t: ParsedTransaction, ctx: SalaryContext): boolean {
  if (t.direction !== "credit") return false;
  if (t.suggestedType === "salary_credit" || SALARY_WORD.test(t.narrationRaw)) return true;
  const expected = ctx.salaryPaiseByMonth[t.date.slice(0, 7)] ?? ctx.defaultSalaryPaise;
  return rupeesToPaise(t.amount) === expected;
}

export function buildStagingRows(
  p: ParsedStatement,
  ctx: SalaryContext & { categoryIdByName: Map<string, string> },
): StagingRow[] {
  const keys = assignRowKeys(p.transactions.map(toKeyableRow));
  return p.transactions.map((t, i) => {
    // Money between the owner's own accounts is never income, whatever its amount or text.
    const salary = t.suggestedType !== "own_transfer" && looksLikeSalary(t, ctx);
    const type = salary ? "salary_credit" : t.suggestedType;
    const category = salary ? "Salary" : t.suggestedCategory;
    return {
      txn_date: t.date,
      amount_paise: rupeesToPaise(t.amount),
      direction: t.direction,
      bank_ref: t.bankRef,
      dedup_key: keys[i]!,
      narration_raw: t.narrationRaw,
      normalized_merchant: t.merchantClean,
      detected_type: type,
      confidence_score: t.confidence,
      resolution_type: type,
      resolved_category_name: category,
      suggested_category_id: (category && ctx.categoryIdByName.get(category.toLowerCase())) ?? null,
      closing_balance_paise: rupeesToPaise(t.closingBalanceSnapshot),
      staging_meta: { requires_fund_name: t.requiresFundName === true, fund_name: t.fundNameHint ?? null },
    };
  });
}
