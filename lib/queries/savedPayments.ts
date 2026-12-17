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
import type { DbClient } from "@/types/supabase";

const COLUMNS =
  "id, txn_date, amount_paise, normalized_merchant, description_raw, narration_raw, resolution_type, linked_table, linked_row_id, staging_meta";
/** Supabase answers with at most this many rows at a time. */
const PAGE = 1_000;
/** Ids travel in the address of a request, which has a limit. */
const IDS_PER_REQUEST = 100;

/** Saved and left out money out, oldest first, optionally only within these dates. */
async function loadRows(
  supabase: DbClient,
  userId: string,
  dates?: { from: string; toExclusive: string },
): Promise<SavedRow[]> {
  const rows: SavedRow[] = [];
  for (let first = 0; ; first += PAGE) {
    let query = supabase
      .from("imported_transactions")
      .select(COLUMNS)
      .eq("user_id", userId)
      .eq("direction", "debit")
      .in("review_status", ["imported", "skipped"]);
    if (dates) query = query.gte("txn_date", dates.from).lt("txn_date", dates.toExclusive);
    const { data, error } = await query
      .order("txn_date", { ascending: true })
      .order("id", { ascending: true })
      .range(first, first + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return rows;
  }
}

/** The ledger entries these rows are linked to, by entry id. */
async function loadEntries(supabase: DbClient, userId: string, rows: SavedRow[]): Promise<Map<string, LinkedEntry>> {
  const idsIn = (table: string) =>
    rows.flatMap((r) => (r.linked_table === table && r.linked_row_id ? [r.linked_row_id] : []));
  const groups = (ids: string[]) =>
    Array.from({ length: Math.ceil(ids.length / IDS_PER_REQUEST) }, (_, i) =>
      ids.slice(i * IDS_PER_REQUEST, (i + 1) * IDS_PER_REQUEST),
    );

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

async function toPayments(supabase: DbClient, userId: string, rows: SavedRow[]): Promise<SavedPayment[]> {
  const entries = await loadEntries(supabase, userId, rows);
  return rows.map((r) => toSavedPayment(r, (r.linked_row_id && entries.get(r.linked_row_id)) || null));
}

/** The statement payments that count in this month ("YYYY-MM"), and those left out of it, oldest first. */
export async function loadMonthPayments(supabase: DbClient, userId: string, month: string): Promise<SavedPayment[]> {
  // An entry from an old upload can be in the month before or after its date.
  const rows = await loadRows(supabase, userId, {
    from: toPgMonthDate(addMonths(month, -1)),
    toExclusive: toPgMonthDate(addMonths(month, 2)),
  });
  return (await toPayments(supabase, userId, rows)).filter((p) => p.month === month);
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
  return data ? (await toPayments(supabase, userId, [data]))[0]! : null;
}

/**
 * The owner's other payments to the same payee that were sorted the same way. Older rows have no payee
 * stored, so it is always read from the bank's text. `closed` counts those in closed months.
 */
export async function loadSameWay(
  supabase: DbClient,
  userId: string,
  payment: SavedPayment,
): Promise<{ ids: string[]; closed: number }> {
  if (payment.payeeKey === null) return { ids: [], closed: 0 };

  const [rows, closedMonths] = await Promise.all([loadRows(supabase, userId), loadClosedMonths(supabase, userId)]);
  const samePayee = rows.filter((r) => r.id !== payment.id && payeeKeyOf(r) === payment.payeeKey);
  const same = (await toPayments(supabase, userId, samePayee)).filter((p) => sortedTheSameWay(p, payment));
  const open = same.filter((p) => !closedMonths.includes(p.month));
  return { ids: open.map((p) => p.id), closed: same.length - open.length };
}
