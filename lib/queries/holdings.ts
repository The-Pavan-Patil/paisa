import { investedPaise, type HoldingRow } from "@/lib/domain/holdings";
import type { DbClient } from "@/types/supabase";

export type HoldingWithTotal = HoldingRow & { investedPaise: number };

/** The owner's holdings by name. */
export async function loadHoldingRows(supabase: DbClient, userId: string): Promise<HoldingRow[]> {
  const { data, error } = await supabase
    .from("holdings")
    .select("*")
    .eq("user_id", userId)
    .order("name", { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** The owner's holdings by name, with the money put into each. */
export async function loadHoldings(supabase: DbClient, userId: string): Promise<HoldingWithTotal[]> {
  const [holdings, rows] = await Promise.all([
    supabase.from("holdings").select("*").eq("user_id", userId).order("name", { ascending: true }),
    // The ledger entry only has a month. The statement row has the date.
    supabase
      .from("imported_transactions")
      .select("holding_id, amount_paise, txn_date")
      .eq("user_id", userId)
      .eq("review_status", "imported")
      .not("holding_id", "is", null),
  ]);
  const error = holdings.error ?? rows.error;
  if (error) throw new Error(error.message);

  return (holdings.data ?? []).map((h) => {
    const entries = (rows.data ?? [])
      .filter((r) => r.holding_id === h.id)
      .map((r) => ({ amountPaise: r.amount_paise, date: r.txn_date }));
    return { ...h, investedPaise: investedPaise(h, entries) };
  });
}
