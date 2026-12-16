import type { Json } from "@/types/database";

/**
 * `imported_transactions.staging_meta`: what the upload knew about a row (`own_account`) and what the owner
 * decided in the review (`chosen`, `remember`). The save function reads `remember`, and writes what became of
 * a salary row (`salary_outcome`).
 */
function asRecord(meta: unknown): Record<string, unknown> {
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {};
}

/** Null for a row uploaded before this was stored. */
export function stagingOwnAccount(meta: unknown): boolean | null {
  const value = asRecord(meta).own_account;
  return typeof value === "boolean" ? value : null;
}

export function stagingChoice(meta: unknown): { chosen: boolean; remember: boolean } {
  const { chosen, remember } = asRecord(meta);
  return { chosen: chosen === true, remember: remember === true };
}

/** What the save made of a salary row. Null for one saved before this was stored. */
export function stagingSalaryOutcome(meta: unknown): string | null {
  const value = asRecord(meta).salary_outcome;
  return typeof value === "string" ? value : null;
}

/** Only a row the owner decided is remembered. Fund names of older uploads go: a holding replaced them. */
export function mergeChoice(existing: unknown, c: { chosen: boolean; remember: boolean }): Json {
  const rest = { ...asRecord(existing) };
  delete rest.fund_name;
  delete rest.requires_fund_name;
  return { ...rest, chosen: c.chosen, remember: c.chosen && c.remember } as Json;
}
