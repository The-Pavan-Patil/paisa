import { payeesToAsk } from "@/lib/ai/payeesToAsk";
import { stagingChoice, stagingOwnAccount } from "@/lib/domain/stagingMeta";
import { allRows } from "@/lib/queries/all-rows";
import { normalizeText, withoutTitle } from "@/lib/sorting/payee";
import type { SortableRow, SortContext, Sorted } from "@/lib/sorting/sortRows";
import type { Database } from "@/types/database";
import type { DbClient } from "@/types/supabase";

/** What the review of an upload and its rounds of questions to the model both need. */

type ImportedTxn = Database["public"]["Tables"]["imported_transactions"]["Row"];

export const bankText = (row: Pick<ImportedTxn, "narration_raw" | "description_raw">) =>
  row.narration_raw ?? row.description_raw ?? "";

export function toSortable(row: ImportedTxn): SortableRow {
  return {
    id: row.id,
    date: row.txn_date,
    direction: row.direction,
    amountPaise: row.amount_paise,
    narration: bankText(row),
    bankRef: row.bank_ref,
    // Uploads from before this was stored have the old parser's answer.
    ownAccount: stagingOwnAccount(row.staging_meta) ?? row.detected_type === "own_transfer",
    chosen: stagingChoice(row.staging_meta).chosen
      ? { type: row.resolution_type, category: row.resolved_category_name, holdingId: row.holding_id }
      : undefined,
  };
}

export async function loadCategories(supabase: DbClient, userId: string) {
  const { data, error } = await supabase
    .from("categories")
    .select("id, name, is_expense")
    .eq("user_id", userId)
    .order("name", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

const wordsOf = (name: string | null | undefined) =>
  normalizeText(withoutTitle(name ?? "")).split(" ").filter((w) => /[A-Z]/.test(w));

/**
 * The names that must not be sent, or none when the owner's full name is not known. The name in Settings can be
 * a nickname, so without the one in the statement it needs two whole words. One without a letter, or in another
 * script, cannot be found in a payee.
 */
export async function loadOwnNames(
  supabase: DbClient,
  userId: string,
  accountHolder: string | null,
): Promise<string[]> {
  const { data, error } = await supabase.from("profiles").select("full_name").eq("id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  const holder = wordsOf(accountHolder);
  const chosen = wordsOf(data?.full_name);
  const isKnown = holder.length > 0 || chosen.filter((w) => w.length > 1).length >= 2;
  return isKnown ? [holder, chosen].filter((words) => words.length).map((words) => words.join(" ")) : [];
}

/** No payee has this in its name. */
const NO_OWN_NAME = "OWNERNAMENOTKNOWN";

/**
 * The payees of these rows that the model has not answered, also while AI sorting is off or the owner's name is
 * not known. Only their keys, for counting: what may be sent comes from `payeesToAsk` with the real names.
 */
export async function unansweredPayees(
  supabase: DbClient,
  userId: string,
  waiting: SortableRow[],
  sorted: Map<string, Sorted>,
  ctx: SortContext,
  ownNames: string[],
): Promise<string[]> {
  // While AI sorting is off, the context has no answers.
  const answers = ctx.ai.on
    ? ctx.ai.answers
    : (
        await allRows((first, last) =>
          supabase
            .from("payee_answers")
            .select("payee_key, kind")
            .eq("user_id", userId)
            .order("id", { ascending: true })
            .range(first, last),
        )
      ).map((a) => ({ payeeKey: a.payee_key, kind: a.kind, category: null }));
  const names = ownNames.length ? ownNames : [NO_OWN_NAME];
  return payeesToAsk(waiting, sorted, { ...ctx, ai: { on: true, answers } }, names).map((p) => p.payeeKey);
}
