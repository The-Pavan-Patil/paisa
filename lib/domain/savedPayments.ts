import { z } from "zod";
import type { ModeChoice } from "@/lib/domain/importMessages";
import { isSortedByAi, stagingMonth, stagingSortedBy } from "@/lib/domain/stagingMeta";
import { readPayee } from "@/lib/sorting/payee";
import { beatsPayee } from "@/lib/sorting/sortRows";
import type { Database, PayeeMode } from "@/types/database";

/** What money out can be once it is saved. The last two have no ledger entry. */
export const SAVED_TYPES = ["expense", "investment_debit", "own_transfer", "ignore"] as const;
export type SavedType = (typeof SAVED_TYPES)[number];

/** A payment from a statement that was saved or left out, as the owner sees it. */
export type SavedPayment = {
  id: string;
  date: string;
  /** The month it counts in ("YYYY-MM"). For an old upload this can be another than its date's. */
  month: string;
  name: string;
  amountPaise: number;
  type: SavedType;
  categoryId: string | null;
  holdingId: string | null;
  payeeKey: string | null;
  /** The model sorted it, and the owner has not corrected it. */
  byAi: boolean;
  /**
   * How its payee is treated now. Null when nothing names the payee, or a rule that comes before remembered
   * payees sorted it. Then a correction holds only for this payment.
   */
  mode: PayeeMode | null;
};

export type SavedRow = Pick<
  Database["public"]["Tables"]["imported_transactions"]["Row"],
  | "id"
  | "txn_date"
  | "amount_paise"
  | "normalized_merchant"
  | "description_raw"
  | "narration_raw"
  | "resolution_type"
  | "linked_table"
  | "linked_row_id"
  | "staging_meta"
>;
export type LinkedEntry = { month: string; category_id?: string | null; holding_id?: string | null };

export function payeeKeyOf(row: Pick<SavedRow, "narration_raw" | "description_raw">): string | null {
  return readPayee(row.narration_raw ?? row.description_raw ?? "").key;
}

/**
 * The entry is what counts. The row's own text can still hold a category's old name. `modeOf` says how a
 * payee is treated now.
 */
export function toSavedPayment(
  row: SavedRow,
  entry: LinkedEntry | null,
  modeOf: (payeeKey: string) => PayeeMode | null,
): SavedPayment {
  const payeeKey = payeeKeyOf(row);
  const type =
    entry === null
      ? row.resolution_type === "own_transfer"
        ? "own_transfer"
        : "ignore"
      : row.linked_table === "investment_entries"
        ? "investment_debit"
        : "expense";
  return {
    id: row.id,
    date: row.txn_date,
    month: entry?.month.slice(0, 7) ?? stagingMonth(row.staging_meta) ?? row.txn_date.slice(0, 7),
    name: row.normalized_merchant ?? row.description_raw ?? "Payment without a name",
    amountPaise: row.amount_paise,
    type,
    categoryId: entry?.category_id ?? null,
    holdingId: entry?.holding_id ?? null,
    payeeKey,
    byAi: isSortedByAi(row.staging_meta),
    mode: payeeKey === null || beatsPayee(stagingSortedBy(row.staging_meta)) ? null : modeOf(payeeKey),
  };
}

export function sortedTheSameWay(a: SavedPayment, b: SavedPayment): boolean {
  return (
    a.payeeKey !== null &&
    a.payeeKey === b.payeeKey &&
    a.type === b.type &&
    a.categoryId === b.categoryId &&
    a.holdingId === b.holdingId
  );
}

/**
 * Whether a correction changes the payee's other payments too. Those the model sorted are probably wrong as
 * well, but only when the payee is always this: "Just this time" is about one payment.
 */
export function changesOthers(picked: boolean | null, mode: ModeChoice, others: { allByAi: boolean }): boolean {
  return picked ?? (mode === "always" && others.allByAi);
}

export const correctionSchema = z.object({
  type: z.enum(SAVED_TYPES),
  categoryId: z.string().uuid().nullable(),
  holdingId: z.string().uuid().nullable(),
  /** False for "Just this time". */
  remember: z.boolean(),
  /** Null when the owner did not pick one. Then the payee stays as it is treated now. */
  mode: z.enum(["always", "ask"]).nullable(),
  /** The other payments the owner agreed to change with it. */
  otherIds: z.array(z.string().uuid()),
});
export type CorrectionInput = z.infer<typeof correctionSchema>;
