import { addMonths, toPgMonthDate } from "@/lib/month";
import type { SortContext } from "@/lib/sorting/sortRows";
import type { DbClient } from "@/types/supabase";

/**
 * Everything sorting needs to know about the owner, for statement rows in these months ("YYYY-MM"). Throws
 * when a lookup fails: without the salary or the SIPs, a sorted row would only be a guess.
 */
export async function loadSortContext(supabase: DbClient, userId: string, months: string[]): Promise<SortContext> {
  const ordered = [...months].sort();
  const first = ordered[0];
  const last = ordered[ordered.length - 1];

  const [profile, salaries, holdings, choices, categories, saved] = await Promise.all([
    supabase.from("profiles").select("employer_name, default_salary_paise").eq("id", userId).maybeSingle(),
    supabase
      .from("monthly_salary")
      .select("month, amount_paise")
      .eq("user_id", userId)
      .in("month", ordered.map(toPgMonthDate)),
    supabase
      .from("holdings")
      .select("id, name, sip_amount_paise, sip_day, sip_payee_key")
      .eq("user_id", userId)
      .not("sip_day", "is", null),
    supabase
      .from("payee_choices")
      .select("direction, payee_key, resolution_type, category_id, holding_id")
      .eq("user_id", userId),
    supabase.from("categories").select("id, name").eq("user_id", userId),
    // A payment can belong to a SIP date in the month before or after its own.
    first && last
      ? supabase
          .from("imported_transactions")
          .select("holding_id, txn_date")
          .eq("user_id", userId)
          .eq("review_status", "imported")
          .not("holding_id", "is", null)
          .gte("txn_date", toPgMonthDate(addMonths(first, -1)))
          .lt("txn_date", toPgMonthDate(addMonths(last, 2)))
      : { data: [], error: null },
  ]);
  const error =
    profile.error ?? salaries.error ?? holdings.error ?? choices.error ?? categories.error ?? saved.error;
  if (error) throw new Error(error.message);

  const categoryNames = new Map((categories.data ?? []).map((c) => [c.id, c.name]));
  return {
    employerName: profile.data?.employer_name ?? null,
    defaultSalaryPaise: profile.data?.default_salary_paise ?? null,
    salaryPaiseByMonth: Object.fromEntries((salaries.data ?? []).map((s) => [s.month.slice(0, 7), s.amount_paise])),
    sips: (holdings.data ?? []).flatMap((h) =>
      h.sip_amount_paise === null || h.sip_day === null
        ? []
        : [{ holdingId: h.id, name: h.name, amountPaise: h.sip_amount_paise, day: h.sip_day, payeeKey: h.sip_payee_key }],
    ),
    savedSips: (saved.data ?? []).flatMap((r) => (r.holding_id ? [{ holdingId: r.holding_id, date: r.txn_date }] : [])),
    choices: (choices.data ?? []).map((c) => ({
      direction: c.direction,
      payeeKey: c.payee_key,
      type: c.resolution_type,
      category: (c.category_id && categoryNames.get(c.category_id)) || null,
      holdingId: c.holding_id,
    })),
  };
}
