"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { rupeesToPaise } from "@/lib/money";
import { defaultSalaryInputSchema, employerNameInputSchema } from "@/lib/validation/schemas";

/** What a Settings form shows after a save. Returned, not thrown: a production build hides a thrown message. */
export type SettingsResult = { ok: true } | { ok: false; message: string };

const SAVE_FAILED = "Could not save. Try again.";

/** The signed-in user's id, or null. */
async function signedInId(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

export async function updateDefaultSalaryTemplate(_previous: SettingsResult | null, formData: FormData): Promise<SettingsResult> {
  const parsed = defaultSalaryInputSchema.safeParse(String(formData.get("rupees") ?? ""));
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Enter an amount" };
  }

  const supabase = await createClient();
  const userId = await signedInId(supabase);
  if (!userId) return { ok: false, message: "Sign in again to save." };

  const { error } = await supabase
    .from("profiles")
    .update({
      default_salary_paise: parsed.data === null ? null : rupeesToPaise(parsed.data),
      updated_at: new Date().toISOString(),
    })
    .eq("id", userId);
  if (error) return { ok: false, message: SAVE_FAILED };

  revalidatePath("/settings");
  revalidatePath("/monthly");
  return { ok: true };
}

export async function updateEmployerName(_previous: SettingsResult | null, formData: FormData): Promise<SettingsResult> {
  const parsed = employerNameInputSchema.safeParse(String(formData.get("employer_name") ?? ""));
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Enter a name" };
  }

  const supabase = await createClient();
  const userId = await signedInId(supabase);
  if (!userId) return { ok: false, message: "Sign in again to save." };

  const { error } = await supabase
    .from("profiles")
    .update({ employer_name: parsed.data, updated_at: new Date().toISOString() })
    .eq("id", userId);
  if (error) return { ok: false, message: SAVE_FAILED };

  revalidatePath("/settings");
  return { ok: true };
}

/** The switch for AI sorting. While it is off, nothing is sent and stored answers are not used. */
export async function setAiSorting(on: boolean): Promise<{ ok: boolean }> {
  if (typeof on !== "boolean") return { ok: false };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false };

  const { error } = await supabase
    .from("profiles")
    .update({ ai_sorting: on, updated_at: new Date().toISOString() })
    .eq("id", user.id);
  if (error) return { ok: false };

  revalidatePath("/settings");
  return { ok: true };
}

export async function updateUserName(formData: FormData) {
  const name = String(formData.get("user_name") ?? "").trim();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    throw new Error("Unauthorized");
  }

  await supabase
    .from("profiles")
    .update({ full_name: name.length ? name : null, updated_at: new Date().toISOString() })
    .eq("id", user.id);

  await supabase.auth.updateUser({
    data: { user_name: name.length ? name : null, full_name: name.length ? name : null },
  });

  revalidatePath("/settings");
  revalidatePath("/", "layout");
}
