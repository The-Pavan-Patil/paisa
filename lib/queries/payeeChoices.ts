import { sortedAsText } from "@/lib/domain/importMessages";
import type { DbClient } from "@/types/supabase";

export type RememberedPayee = { id: string; label: string; direction: "credit" | "debit"; sortedAs: string };

/** The payees the owner asked Paisa to remember, by name. */
export async function loadRememberedPayees(supabase: DbClient, userId: string): Promise<RememberedPayee[]> {
  const [choices, categories, holdings] = await Promise.all([
    supabase
      .from("payee_choices")
      .select("id, label, direction, resolution_type, category_id, holding_id")
      .eq("user_id", userId)
      .order("label", { ascending: true }),
    supabase.from("categories").select("id, name").eq("user_id", userId),
    supabase.from("holdings").select("id, name").eq("user_id", userId),
  ]);
  const error = choices.error ?? categories.error ?? holdings.error;
  if (error) throw new Error(error.message);

  const names = new Map([...(categories.data ?? []), ...(holdings.data ?? [])].map((r) => [r.id, r.name]));
  return (choices.data ?? []).map((c) => ({
    id: c.id,
    label: c.label,
    direction: c.direction,
    sortedAs: sortedAsText(c.resolution_type, names.get(c.category_id ?? c.holding_id ?? "")),
  }));
}
