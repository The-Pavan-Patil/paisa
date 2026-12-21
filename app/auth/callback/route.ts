import { safeNextPath } from "@/lib/auth/safe-next";
import { signInErrorFrom, type SignInError } from "@/lib/auth/sign-in-error";
import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";

export async function GET(request: Request) {
  const { origin, searchParams } = new URL(request.url);
  const backToLogin = (error: SignInError) => NextResponse.redirect(`${origin}/login?error=${error}`);

  const refused = signInErrorFrom(searchParams);
  if (refused) return backToLogin(refused);

  const code = searchParams.get("code");
  if (!code) return backToLogin("failed");

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    console.error("[auth] could not swap the sign-in code", error.code ?? error.name);
    return backToLogin("failed");
  }

  return NextResponse.redirect(`${origin}${safeNextPath(searchParams.get("next"))}`);
}
