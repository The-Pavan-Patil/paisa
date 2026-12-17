import { stagingSalaryOutcome } from "@/lib/domain/stagingMeta";
import { addMonths, toPgMonthDate } from "@/lib/month";
import { allRows } from "@/lib/queries/all-rows";
import type { AiContext } from "@/lib/sorting/payeeMode";
import type { SortContext } from "@/lib/sorting/sortRows";
import type { DbClient } from "@/types/supabase";

/** A saved salary row that is its month's salary. The others became extra credit. */
const IS_SALARY = ["set", "confirmed", "kept", "updated"];

/** The owner's switch for AI sorting, and what the model answered. While it is off, stored answers sort nothing. */
export async function loadAiContext(supabase: DbClient, userId: string): Promise<AiContext> {
  const profile = await supabase.from("profiles").select("ai_sorting").eq("id", userId).maybeSingle();
  if (profile.error) throw new Error(profile.error.message);
  if (!profile.data?.ai_sorting) return { on: false, answers: [] };

  const [answers, categories] = await Promise.all([
    allRows((first, last) =>
      supabase
        .from("payee_answers")
        .select("payee_key, kind, category_id")
        .eq("user_id", userId)
        .order("id", { ascending: true })
        .range(first, last),
    ),
    supabase.from("categories").select("id, name").eq("user_id", userId),
  ]);
  if (categories.error) throw new Error(categories.error.message);

  const names = new Map((categories.data ?? []).map((c) => [c.id, c.name]));
  return {
    on: true,
    answers: answers.map((a) => ({
      payeeKey: a.payee_key,
      kind: a.kind,
      category: (a.category_id && names.get(a.category_id)) || null,
    })),
  };
}

/**
 * Everything sorting needs to know about the owner, for statement rows in these months ("YYYY-MM"). Throws
 * when a lookup fails: without the salary or the SIPs, a sorted row would only be a guess.
 */
export async function loadSortContext(supabase: DbClient, userId: string, months: string[]): Promise<SortContext> {
  const ordered = [...months].sort();
  const first = ordered[0];
  const last = ordered[ordered.length - 1];

  const [profile, salaries, holdings, choices, categories, saved, savedSalaries, ai] = await Promise.all([
    supabase.from("profiles").select("employer_name, default_salary_paise").eq("id", userId).maybeSingle(),
    supabase
      .from("monthly_salary")
      .select("id, month, amount_paise")
      .eq("user_id", userId)
      .in("month", ordered.map(toPgMonthDate)),
    supabase
      .from("holdings")
      .select("id, name, sip_amount_paise, sip_day, sip_payee_key")
      .eq("user_id", userId)
      .not("sip_day", "is", null),
    allRows((first, last) =>
      supabase
        .from("payee_choices")
        .select("direction, payee_key, resolution_type, category_id, holding_id, mode")
        .eq("user_id", userId)
        .order("id", { ascending: true })
        .range(first, last),
    ),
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
    // A salary saved before rows were filed by their date can be under the month before or after its own.
    first && last
      ? supabase
          .from("imported_transactions")
          .select("txn_date, amount_paise, staging_meta, linked_row_id")
          .eq("user_id", userId)
          .eq("review_status", "imported")
          .eq("resolution_type", "salary_credit")
          .gte("txn_date", toPgMonthDate(addMonths(first, -1)))
          .lt("txn_date", toPgMonthDate(addMonths(last, 2)))
      : { data: [], error: null },
    loadAiContext(supabase, userId),
  ]);
  const error =
    profile.error ??
    salaries.error ??
    holdings.error ??
    categories.error ??
    saved.error ??
    savedSalaries.error;
  if (error) throw new Error(error.message);

  const categoryNames = new Map((categories.data ?? []).map((c) => [c.id, c.name]));
  const salaryMonths = new Map((salaries.data ?? []).map((s) => [s.id, s.month.slice(0, 7)]));
  return {
    employerName: profile.data?.employer_name ?? null,
    defaultSalaryPaise: profile.data?.default_salary_paise ?? null,
    salaryPaiseByMonth: Object.fromEntries((salaries.data ?? []).map((s) => [s.month.slice(0, 7), s.amount_paise])),
    savedSalaries: (savedSalaries.data ?? []).flatMap((r) => {
      const outcome = stagingSalaryOutcome(r.staging_meta);
      // Saved before outcomes were stored: it is the salary of the month it is linked to, if any.
      const month = outcome === null ? salaryMonths.get(r.linked_row_id ?? "") : r.txn_date.slice(0, 7);
      if (!month || (outcome !== null && !IS_SALARY.includes(outcome))) return [];
      return [{ month, amountPaise: r.amount_paise, setIt: outcome === null || outcome === "set" }];
    }),
    sips: (holdings.data ?? []).flatMap((h) =>
      h.sip_amount_paise === null || h.sip_day === null
        ? []
        : [{ holdingId: h.id, name: h.name, amountPaise: h.sip_amount_paise, day: h.sip_day, payeeKey: h.sip_payee_key }],
    ),
    savedSips: (saved.data ?? []).flatMap((r) => (r.holding_id ? [{ holdingId: r.holding_id, date: r.txn_date }] : [])),
    choices: choices.map((c) => ({
      direction: c.direction,
      payeeKey: c.payee_key,
      type: c.resolution_type,
      category: (c.category_id && categoryNames.get(c.category_id)) || null,
      holdingId: c.holding_id,
      mode: c.mode,
    })),
    ai,
  };
}
