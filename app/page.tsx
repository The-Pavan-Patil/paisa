import { signInErrorFrom } from "@/lib/auth/sign-in-error";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    // Supabase sends a sign-in it can no longer match, such as one left open too long, here and not to the callback.
    const { error, error_code } = await searchParams;
    const params = new URLSearchParams();
    if (typeof error === "string") params.set("error", error);
    if (typeof error_code === "string") params.set("error_code", error_code);
    const reason = signInErrorFrom(params);
    redirect(reason ? `/login?error=${reason}` : "/login");
  }

  redirect("/dashboard");
}
