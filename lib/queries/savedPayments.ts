import { loadClosedMonths } from "@/lib/domain/monthLock";
import {
  payeeKeyOf,
  sortedTheSameWay,
  toSavedPayment,
  type LinkedEntry,
  type SavedPayment,
  type SavedRow,
} from "@/lib/domain/savedPayments";
import { addMonths, toPgMonthDate } from "@/lib/month";
import { allRows } from "@/lib/queries/all-rows";
import { loadAiContext } from "@/lib/queries/sortContext";
import { payeeMode } from "@/lib/sorting/payeeMode";
import type { PayeeMode } from "@/types/database";
import type { DbClient } from "@/types/supabase";

const COLUMNS =
  "id, txn_date, amount_paise, normalized_merchant, description_raw, narration_raw, resolution_type, linked_table, linked_row_id, staging_meta";
/** Ids travel in the address of a request, which has a limit. */
const IDS_PER_REQUEST = 100;

/** Saved and left out money out. */
const savedRows = (supabase: DbClient, userId: string) =>
  supabase
    .from("imported_transactions")
    .select(COLUMNS)
    .eq("user_id", userId)
    .eq("direction", "debit")
    .in("review_status", ["imported", "skipped"]);

/** All of it that `where` keeps, oldest first. */
function loadRows(
  supabase: DbClient,
  userId: string,
  where: (query: ReturnType<typeof savedRows>) => ReturnType<typeof savedRows> = (query) => query,
): Promise<SavedRow[]> {
  return allRows((first, last) =>
    where(savedRows(supabase, userId))
      .order("txn_date", { ascending: true })
      .order("id", { ascending: true })
      .range(first, last),
  );
}

const groups = (ids: string[]) =>
  Array.from({ length: Math.ceil(ids.length / IDS_PER_REQUEST) }, (_, i) =>
    ids.slice(i * IDS_PER_REQUEST, (i + 1) * IDS_PER_REQUEST),
  );

/** The ledger entries these rows are linked to, by entry id. */
async function loadEntries(supabase: DbClient, userId: string, rows: SavedRow[]): Promise<Map<string, LinkedEntry>> {
  const idsIn = (table: string) =>
    rows.flatMap((r) => (r.linked_table === table && r.linked_row_id ? [r.linked_row_id] : []));

  const results = await Promise.all([
    ...groups(idsIn("expense_entries")).map((ids) =>
      supabase.from("expense_entries").select("id, month, category_id").eq("user_id", userId).in("id", ids),
    ),
    ...groups(idsIn("investment_entries")).map((ids) =>
      supabase.from("investment_entries").select("id, month, holding_id").eq("user_id", userId).in("id", ids),
    ),
  ]);
  const entries = new Map<string, LinkedEntry>();
  for (const { data, error } of results) {
    if (error) throw new Error(error.message);
    for (const entry of data ?? []) entries.set(entry.id, entry);
  }
  return entries;
}

type ModeOf = (payeeKey: string) => PayeeMode | null;

/** How each payee that money goes out to is treated now. */
async function loadModeOf(supabase: DbClient, userId: string): Promise<ModeOf> {
  const [choices, ai] = await Promise.all([
    allRows((first, last) =>
      supabase
        .from("payee_choices")
        .select("payee_key, mode")
        .eq("user_id", userId)
        .eq("direction", "debit")
        .order("id", { ascending: true })
        .range(first, last),
    ),
    loadAiContext(supabase, userId),
  ]);
  const picked = new Map(choices.map((c) => [c.payee_key, c.mode]));
  return (payeeKey) => payeeMode({ direction: "debit", payeeKey, picked: picked.get(payeeKey) ?? null }, ai);
}

async function toPayments(
  supabase: DbClient,
  userId: string,
  rows: SavedRow[],
  modeOf: ModeOf,
): Promise<SavedPayment[]> {
  const entries = await loadEntries(supabase, userId, rows);
  return rows.map((r) => toSavedPayment(r, (r.linked_row_id && entries.get(r.linked_row_id)) || null, modeOf));
}

/** The rows whose entry counts in this month, whatever their date. */
async function loadRowsCountedIn(supabase: DbClient, userId: string, month: string): Promise<SavedRow[]> {
  const entryIds = await Promise.all(
    (["expense_entries", "investment_entries"] as const).map((table) =>
      allRows((first, last) =>
        supabase
          .from(table)
          .select("id")
          .eq("user_id", userId)
          .eq("month", toPgMonthDate(month))
          .order("id", { ascending: true })
          .range(first, last),
      ),
    ),
  );
  const rows = await Promise.all(
    groups(entryIds.flat().map((e) => e.id)).map((ids) =>
      loadRows(supabase, userId, (query) => query.in("linked_row_id", ids)),
    ),
  );
  return rows.flat();
}

/** The statement payments that count in this month ("YYYY-MM"), and those left out of it, oldest first. */
export async function loadMonthPayments(supabase: DbClient, userId: string, month: string): Promise<SavedPayment[]> {
  // An entry from an old upload can be in any month, so the dates alone do not find it.
  const [counted, dated, leftOut, modeOf] = await Promise.all([
    loadRowsCountedIn(supabase, userId, month),
    loadRows(supabase, userId, (query) =>
      query.gte("txn_date", toPgMonthDate(month)).lt("txn_date", toPgMonthDate(addMonths(month, 1))),
    ),
    loadRows(supabase, userId, (query) => query.eq("staging_meta->>month", month)),
    loadModeOf(supabase, userId),
  ]);
  const rows = [...new Map([...counted, ...dated, ...leftOut].map((r) => [r.id, r])).values()];
  const payments = (await toPayments(supabase, userId, rows, modeOf)).filter((p) => p.month === month);
  return payments.sort((a, b) => (a.date + a.id < b.date + b.id ? -1 : 1));
}

export async function loadSavedPayment(supabase: DbClient, userId: string, id: string): Promise<SavedPayment | null> {
  const { data, error } = await supabase
    .from("imported_transactions")
    .select(COLUMNS)
    .eq("id", id)
    .eq("user_id", userId)
    .eq("direction", "debit")
    .in("review_status", ["imported", "skipped"])
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? (await toPayments(supabase, userId, [data], await loadModeOf(supabase, userId)))[0]! : null;
}

/**
 * The owner's other payments to the same payee that were sorted the same way, without those that a reversal or a
 * SIP sorted. Older rows have no payee stored, so it is always read from the bank's text. `closed` counts those
 * in closed months, and `allByAi` says whether the model sorted every one in `ids`.
 */
export async function loadSameWay(
  supabase: DbClient,
  userId: string,
  payment: SavedPayment,
): Promise<{ ids: string[]; closed: number; allByAi: boolean }> {
  if (payment.payeeKey === null) return { ids: [], closed: 0, allByAi: false };

  const [rows, closedMonths] = await Promise.all([loadRows(supabase, userId), loadClosedMonths(supabase, userId)]);
  const samePayee = rows.filter((r) => r.id !== payment.id && payeeKeyOf(r) === payment.payeeKey);
  // They have one payee, so its mode is known already.
  const same = (await toPayments(supabase, userId, samePayee, () => payment.mode)).filter(
    (p) => p.mode !== null && sortedTheSameWay(p, payment),
  );
  const open = same.filter((p) => !closedMonths.includes(p.month));
  return {
    ids: open.map((p) => p.id),
    closed: same.length - open.length,
    allByAi: open.length > 0 && open.every((p) => p.byAi),
  };
}
