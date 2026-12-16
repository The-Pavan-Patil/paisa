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

export async function submitSalaryForm(formData: FormData) {
  const month = String(formData.get("month") ?? "");
  const rupees = Number(formData.get("rupees"));
  await upsertSalary(month, rupees);
}

export async function submitCreditForm(formData: FormData) {
  const month = String(formData.get("month") ?? "");
  const rupees = Number(formData.get("rupees"));
  const description = String(formData.get("description") ?? "");
  await addCredit(month, rupees, description);
}

export async function submitExpenseForm(formData: FormData) {
  const month = String(formData.get("month") ?? "");
  const rupees = Number(formData.get("rupees"));
  const merchant = String(formData.get("merchant") ?? "");
  const categoryId = String(formData.get("categoryId") ?? "");
  await addExpense(month, rupees, merchant, categoryId);
}

export async function submitInvestmentForm(formData: FormData) {
  const month = String(formData.get("month") ?? "");
  const rupees = Number(formData.get("rupees"));
  const kind = String(formData.get("kind") ?? "other") as InvestmentKind;
  const account = String(formData.get("account") ?? "");
  const scheme = formData.get("scheme") ? String(formData.get("scheme")) : undefined;
  await addInvestment(month, rupees, kind, account, scheme);
}

export async function submitCloseMonthForm(formData: FormData) {
  const month = String(formData.get("month") ?? "");
  await closeMonthAction(month);
}
