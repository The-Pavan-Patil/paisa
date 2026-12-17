import { sortedAsText } from "@/lib/domain/importMessages";
import { allRows } from "@/lib/queries/all-rows";
import { loadAiContext } from "@/lib/queries/sortContext";
import { payeeMode } from "@/lib/sorting/payeeMode";
import type { PayeeMode } from "@/types/database";
import type { DbClient } from "@/types/supabase";

export type Payee = {
  direction: "credit" | "debit";
  payeeKey: string;
  label: string;
  sortedAs: string;
  mode: PayeeMode;
  /** Only the model has sorted it, not the owner. */
  byAi: boolean;
};

/** The payees the owner sorted, and those the model gave a category while AI sorting is on, by name. */
export async function loadPayees(supabase: DbClient, userId: string): Promise<Payee[]> {
  const [choices, labels, ai, categories, holdings] = await Promise.all([
    allRows((first, last) =>
      supabase
        .from("payee_choices")
        .select("direction, payee_key, label, resolution_type, category_id, holding_id, mode")
        .eq("user_id", userId)
        .order("id", { ascending: true })
        .range(first, last),
    ),
    allRows((first, last) =>
      supabase
        .from("payee_answers")
        .select("payee_key, label")
        .eq("user_id", userId)
        .eq("kind", "category")
        .order("id", { ascending: true })
        .range(first, last),
    ),
    loadAiContext(supabase, userId),
    supabase.from("categories").select("id, name").eq("user_id", userId),
    supabase.from("holdings").select("id, name").eq("user_id", userId),
  ]);
  const error = categories.error ?? holdings.error;
  if (error) throw new Error(error.message);

  const names = new Map([...(categories.data ?? []), ...(holdings.data ?? [])].map((r) => [r.id, r.name]));
  const mine = choices.map((c): Payee => {
    const { direction, payee_key: payeeKey, label } = c;
    return {
      direction,
      payeeKey,
      label,
      sortedAs: sortedAsText(c.resolution_type, names.get(c.category_id ?? c.holding_id ?? "")),
      mode: payeeMode({ direction, payeeKey, picked: c.mode }, ai),
      byAi: false,
    };
  });

  // The model is only asked about money out.
  const sortedByOwner = new Set(choices.flatMap((c) => (c.direction === "debit" ? [c.payee_key] : [])));
  const labelOf = new Map(labels.map((l) => [l.payee_key, l.label]));
  const byModel = ai.answers.flatMap((a): Payee[] =>
    a.kind !== "category" || sortedByOwner.has(a.payeeKey)
      ? []
      : [
          {
            direction: "debit",
            payeeKey: a.payeeKey,
            label: labelOf.get(a.payeeKey) ?? a.payeeKey,
            sortedAs: sortedAsText("expense", a.category),
            mode: payeeMode({ direction: "debit", payeeKey: a.payeeKey, picked: null }, ai),
            byAi: true,
          },
        ],
  );

  return [...mine, ...byModel].sort(
    (a, b) => a.label.localeCompare(b.label) || a.direction.localeCompare(b.direction),
  );
}
