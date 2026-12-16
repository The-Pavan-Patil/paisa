"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import {
  addCreditInputSchema,
  addExpenseInputSchema,
  addInvestmentInputSchema,
  upsertSalaryInputSchema,
  monthKeySchema,
} from "@/lib/validation/schemas";
import { toPgMonthDate } from "@/lib/month";
import { rupeesToPaise } from "@/lib/money";
import type { InvestmentKind } from "@/types/database";
import { closeMonth } from "@/lib/domain/month";
import { ledgerErrorMessage } from "@/lib/domain/monthLock";

function assertSaved(error: { message: string } | null): void {
  if (error) {
    throw new Error(ledgerErrorMessage(error));
  }
}

function firstZodMessage(err: import("zod").ZodError): string {
  const issue = err.issues[0];
  return issue?.message ?? "Invalid input";
}

export async function upsertSalary(month: string, rupees: number) {
  const parsed = upsertSalaryInputSchema.safeParse({ month, rupees });
  if (!parsed.success) {
    throw new Error(firstZodMessage(parsed.error));
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    throw new Error("Unauthorized");
  }

  const { error } = await supabase.from("monthly_salary").upsert(
    {
      user_id: user.id,
      month: toPgMonthDate(parsed.data.month),
      amount_paise: rupeesToPaise(parsed.data.rupees),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,month" },
  );
  assertSaved(error);

  revalidatePath("/dashboard");
  revalidatePath("/monthly");
}

export async function addCredit(month: string, rupees: number, description: string) {
  const parsed = addCreditInputSchema.safeParse({ month, rupees, description });
  if (!parsed.success) {
    throw new Error(firstZodMessage(parsed.error));
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    throw new Error("Unauthorized");
  }

  const { error } = await supabase.from("additional_credit_entries").insert({
    user_id: user.id,
    month: toPgMonthDate(parsed.data.month),
    amount_paise: rupeesToPaise(parsed.data.rupees),
    description: parsed.data.description,
    source: "manual",
  });
  assertSaved(error);

  revalidatePath("/monthly");
  revalidatePath("/dashboard");
}

export async function addExpense(month: string, rupees: number, merchant: string, categoryId: string) {
  const parsed = addExpenseInputSchema.safeParse({ month, rupees, merchant, categoryId });
  if (!parsed.success) {
    throw new Error(firstZodMessage(parsed.error));
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    throw new Error("Unauthorized");
  }

  const { error } = await supabase.from("expense_entries").insert({
    user_id: user.id,
    month: toPgMonthDate(parsed.data.month),
    amount_paise: rupeesToPaise(parsed.data.rupees),
    merchant_name: parsed.data.merchant,
    category_id: parsed.data.categoryId,
    source: "manual",
  });
  assertSaved(error);

  revalidatePath("/monthly");
  revalidatePath("/dashboard");
}

export async function addInvestment(
  month: string,
  rupees: number,
  kind: InvestmentKind,
  accountSource: string,
  schemeCode?: string,
) {
  const parsed = addInvestmentInputSchema.safeParse({ month, rupees, kind, accountSource, schemeCode });
  if (!parsed.success) {
    throw new Error(firstZodMessage(parsed.error));
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    throw new Error("Unauthorized");
  }

  const { error } = await supabase.from("investment_entries").insert({
    user_id: user.id,
    month: toPgMonthDate(parsed.data.month),
    amount_paise: rupeesToPaise(parsed.data.rupees),
    kind: parsed.data.kind,
    account_source: parsed.data.accountSource,
    scheme_code: parsed.data.schemeCode ?? null,
    source: "manual",
  });
  assertSaved(error);

  revalidatePath("/monthly");
  revalidatePath("/dashboard");
  revalidatePath("/portfolio");
}

export async function closeMonthAction(month: string) {
  const mk = monthKeySchema.safeParse(month);
  if (!mk.success) {
    throw new Error("Invalid month");
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    throw new Error("Unauthorized");
  }

  try {
    await closeMonth(supabase, { userId: user.id, month: mk.data });
  } catch (e) {
    throw new Error(e instanceof Error ? ledgerErrorMessage(e) : "Could not close the month");
  }
  revalidatePath("/monthly");
  revalidatePath("/dashboard");
}

/** What a form shows after a submit. Returned, not thrown: a production build hides a thrown message. */
export type FormResult = { error: string | null };

async function formResult(save: () => Promise<void>): Promise<FormResult> {
  try {
    await save();
    return { error: null };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not save" };
  }
}

export async function submitSalaryForm(_previous: FormResult, formData: FormData): Promise<FormResult> {
  const month = String(formData.get("month") ?? "");
  const rupees = Number(formData.get("rupees"));
  return formResult(() => upsertSalary(month, rupees));
}

export async function submitCreditForm(_previous: FormResult, formData: FormData): Promise<FormResult> {
  const month = String(formData.get("month") ?? "");
  const rupees = Number(formData.get("rupees"));
  const description = String(formData.get("description") ?? "");
  return formResult(() => addCredit(month, rupees, description));
}

export async function submitExpenseForm(_previous: FormResult, formData: FormData): Promise<FormResult> {
  const month = String(formData.get("month") ?? "");
  const rupees = Number(formData.get("rupees"));
  const merchant = String(formData.get("merchant") ?? "");
  const categoryId = String(formData.get("categoryId") ?? "");
  return formResult(() => addExpense(month, rupees, merchant, categoryId));
}

export async function submitInvestmentForm(_previous: FormResult, formData: FormData): Promise<FormResult> {
  const month = String(formData.get("month") ?? "");
  const rupees = Number(formData.get("rupees"));
  const kind = String(formData.get("kind") ?? "other") as InvestmentKind;
  const account = String(formData.get("account") ?? "");
  const scheme = formData.get("scheme") ? String(formData.get("scheme")) : undefined;
  return formResult(() => addInvestment(month, rupees, kind, account, scheme));
}

export async function submitCloseMonthForm(_previous: FormResult, formData: FormData): Promise<FormResult> {
  const month = String(formData.get("month") ?? "");
  return formResult(() => closeMonthAction(month));
}
