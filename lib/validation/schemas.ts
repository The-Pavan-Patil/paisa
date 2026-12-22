import { z } from "zod";

export const monthKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, "Month must be YYYY-MM")
  .refine((value) => {
    const month = Number(value.slice(5, 7));
    return month >= 1 && month <= 12;
  }, "Invalid calendar month")
  .refine((value) => {
    const year = Number(value.slice(0, 4));
    return year >= 2000 && year <= 2100;
  }, "Year must be between 2000 and 2100");

export const closeMonthBodySchema = z.object({
  confirm: z.boolean().optional(),
});

export const reopenMonthBodySchema = z.object({
  confirm: z.boolean(),
});

// AUDIT H4: every server-action input goes through one of these schemas.
// `rupees` is finite + positive; `description`/`merchant` are trimmed + length-capped.
/** ₹100 crore. Above it a bigint column or a float starts to lose paise, so no form takes more. */
export const MAX_RUPEES = 1_000_000_000;
export const AMOUNT_TOO_LARGE = "Amount is too large";

export const rupeesSchema = z
  .number({ invalid_type_error: "Amount must be a number" })
  .finite("Amount must be finite")
  .positive("Amount must be greater than zero")
  .max(MAX_RUPEES, AMOUNT_TOO_LARGE);

/** Optional text: trimmed, and a blank (or missing) value is stored as null. */
const optionalTextSchema = z
  .string()
  .trim()
  .max(500)
  .nullish()
  .transform((value) => (value ? value : null));

export const upsertSalaryInputSchema = z.object({
  month: monthKeySchema,
  rupees: rupeesSchema,
});

export const addCreditInputSchema = z.object({
  month: monthKeySchema,
  rupees: rupeesSchema,
  description: optionalTextSchema,
});

export const addExpenseInputSchema = z.object({
  month: monthKeySchema,
  rupees: rupeesSchema,
  merchant: optionalTextSchema,
  categoryId: z.string().uuid("Invalid category"),
});

/** The default salary on Settings. Blank clears it. */
export const defaultSalaryInputSchema = z
  .string()
  .trim()
  .transform((text) => (text === "" ? null : Number(text)))
  .pipe(rupeesSchema.nullable());

export const employerNameInputSchema = z
  .string()
  .trim()
  .max(200, "The name is too long")
  .transform((name) => (name ? name : null));
