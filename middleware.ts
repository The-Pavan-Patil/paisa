import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/types/database";
import { getSupabaseAnonKey, getSupabaseUrl } from "@/lib/supabase/env";

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const url = getSupabaseUrl();
  const key = getSupabaseAnonKey();

  if (!url || !key) {
    return supabaseResponse;
  }

  const supabase = createServerClient<Database>(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });
        supabaseResponse = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) => {
          supabaseResponse.cookies.set(name, value, options);
        });
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const pathname = request.nextUrl.pathname;
  const isAuthRoute = pathname.startsWith("/login");
  const isApi = pathname.startsWith("/api/");

  const isProtectedPage =
    pathname.startsWith("/dashboard") ||
    pathname.startsWith("/monthly") ||
    pathname.startsWith("/portfolio") ||
    pathname.startsWith("/analytics") ||
    pathname.startsWith("/imports") ||
    pathname.startsWith("/settings");

  if (isApi) {
    if (!user) {
      return NextResponse.json({ error: { message: "Unauthorized", code: "unauthorized" } }, { status: 401 });
    }
    return supabaseResponse;
  }

  if (isProtectedPage && !user) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/login";
    // Keep the query string too, so the month someone was on survives signing in. The original
    // query must not ride along on the sign-in page itself.
    redirectUrl.search = "";
    redirectUrl.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(redirectUrl);
  }

  // AUDIT M6: a valid JWT isn't enough -- if the user's profile row was deleted
  // (or never seeded), every RLS-bound query downstream will silently return
  // empty results. Send them to /login with a reason instead, and let them stay
  // there: sending them on to /dashboard would go round for ever.
  if (user && (isProtectedPage || isAuthRoute)) {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();
    const profileMissing = !profile && !error;
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.search = "";

    if (profileMissing) {
      if (isAuthRoute && request.nextUrl.searchParams.get("reason") === "profile_missing") {
        return supabaseResponse;
      }
      redirectUrl.pathname = "/login";
      redirectUrl.searchParams.set("reason", "profile_missing");
      return NextResponse.redirect(redirectUrl);
    }

    if (isAuthRoute) {
      redirectUrl.pathname = "/dashboard";
      return NextResponse.redirect(redirectUrl);
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
