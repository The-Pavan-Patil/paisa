import { closedMonthFromError } from "@/lib/domain/monthLock";
import type { DbClient } from "@/types/supabase";

/** `extra_credit`: the row is not the salary. */
export type SalaryChoice = "keep" | "use_statement" | "extra_credit";
/** `movedPaise`: an earlier row was this month's salary until now, and became extra credit. */
export type SalaryResult = {
  month: string;
  outcome: "set" | "confirmed" | "kept" | "updated" | "extra_credit";
  movedPaise?: number;
};

export type CommitOutcome =
  | {
      status: "saved";
      saved: number;
      leftOut: number;
      waiting: number;
      salary: SalaryResult[];
    }
  | {
      status: "salary_choice_needed";
      rows: { id: string; month: string; currentPaise: number; statementPaise: number }[];
    }
  | { status: "category_needed"; ids: string[] }
  | { status: "holding_needed"; ids: string[] }
  | { status: "month_closed"; months: string[] }
  | { status: "rows_not_found"; ids: string[] };

/**
 * Saves reviewed rows through the `commit_statement_import_batch` function, in one transaction. Any
 * status other than `saved` means nothing was written. `salaryChoices` is keyed by row id.
 */
export async function commitStatementImportBatch(
  supabase: DbClient,
  p: { batchId: string; transactionIds: string[]; salaryChoices?: Record<string, SalaryChoice> },
): Promise<CommitOutcome> {
  const { data, error } = await supabase.rpc("commit_statement_import_batch", {
    p_batch_id: p.batchId,
    p_ids: p.transactionIds,
    p_salary_choices: p.salaryChoices ?? {},
  });

  if (error || !data) {
    // The month was closed between the function's own check and the write. The trigger refused it.
    const closed = closedMonthFromError(error);
    if (closed) return { status: "month_closed", months: [closed] };
    throw new Error(error?.message ?? "Save failed");
  }

  switch (data.status) {
    case "saved":
      return {
        status: "saved",
        saved: data.saved,
        leftOut: data.left_out,
        waiting: data.waiting,
        salary: data.salary.map((s) => ({ month: s.month, outcome: s.outcome, movedPaise: s.moved_paise })),
      };
    case "salary_choice_needed":
      return {
        status: "salary_choice_needed",
        rows: data.rows.map((r) => ({
          id: r.id,
          month: r.month,
          currentPaise: r.current_paise,
          statementPaise: r.statement_paise,
        })),
      };
    default:
      return data;
  }
}
