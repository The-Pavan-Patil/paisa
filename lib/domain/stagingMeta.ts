import type { ModeChoice } from "@/lib/domain/importMessages";
import { SORTED_BY, type SortedBy } from "@/lib/sorting/sortRows";
import type { Json, PayeeMode } from "@/types/database";

/**
 * `imported_transactions.staging_meta`: what the upload knew about a row (`own_account`), the rule that sorted
 * it (`sorted_by`) and what the owner decided in the review (`chosen`, `remember`, `mode`). The save function
 * reads `remember` and `mode`, and writes what became of a salary row (`salary_outcome`).
 */
function asRecord(meta: unknown): Record<string, unknown> {
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {};
}

/** Null for a row uploaded before this was stored. */
export function stagingOwnAccount(meta: unknown): boolean | null {
  const value = asRecord(meta).own_account;
  return typeof value === "boolean" ? value : null;
}

/** What the owner decided, and for how long. The mode is null when they did not pick one: it follows the payee. */
export function stagingChoice(meta: unknown): { chosen: boolean; mode: ModeChoice | null } {
  const { chosen, remember, mode } = asRecord(meta);
  if (chosen !== true) return { chosen: false, mode: null };
  if (remember !== true) return { chosen: true, mode: "once" };
  return { chosen: true, mode: mode === "always" || mode === "ask" ? mode : null };
}

/** The rule that sorted the row, also when the owner then chose something else. */
export function stagingSortedBy(meta: unknown): SortedBy | null {
  const { sorted_by } = asRecord(meta);
  const rule = SORTED_BY.find((by) => by === sorted_by);
  // Rows saved before rules were stored.
  return rule ?? (stagingOwnAccount(meta) ? "own_transfer" : null);
}

/** The model sorted this row, and the owner has not changed it. */
export function isSortedByAi(meta: unknown): boolean {
  return stagingSortedBy(meta) === "ai" && !stagingChoice(meta).chosen;
}

/** What the save made of a salary row. Null for one saved before this was stored. */
export function stagingSalaryOutcome(meta: unknown): string | null {
  const value = asRecord(meta).salary_outcome;
  return typeof value === "string" ? value : null;
}

/**
 * Only a row the owner decided is remembered. The rule under the owner's choice stays: a reversal they
 * changed is still a reversal. Fund names of older uploads go: a holding replaced them.
 */
export function mergeChoice(
  existing: unknown,
  c: { chosen: boolean; remember: boolean; mode: PayeeMode | null; sortedBy: SortedBy | null },
): Json {
  const rest = { ...asRecord(existing) };
  delete rest.fund_name;
  delete rest.requires_fund_name;
  if (c.sortedBy !== "owner") rest.sorted_by = c.sortedBy;
  const remember = c.chosen && c.remember;
  return { ...rest, chosen: c.chosen, remember, mode: remember ? c.mode : null } as Json;
}
