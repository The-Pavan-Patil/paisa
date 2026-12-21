"use client";

import { signOut } from "@/app/actions/auth";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SubmitButton } from "@/components/ui/submit-button";
import { safeNextPath } from "@/lib/auth/safe-next";
import { signInMessage } from "@/lib/auth/sign-in-error";
import { authCallbackUrl } from "@/lib/auth/site-url";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { createClient } from "@/lib/supabase/client";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.2C12.4 13.7 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M47 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.9c-.6 3-2.2 5.5-4.8 7.2l7.7 6C44.4 38 47 31.8 47 24.6z" />
      <path fill="#FBBC05" d="M10.5 28.6c-.5-1.5-.8-3-.8-4.6s.3-3.1.8-4.6l-7.9-6.2C.9 16.5 0 20.1 0 24s.9 7.5 2.6 10.8l7.9-6.2z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.2C6.5 42.6 14.6 48 24 48z" />
    </svg>
  );
}

function SignIn() {
  const searchParams = useSearchParams();
  const profileMissing = searchParams.get("reason") === "profile_missing";
  const [error, setError] = useState(signInMessage(searchParams.get("error")));

  const { run: signIn, pending } = useAsyncAction(async () => {
    setError(null);
    const { error: failed } = await createClient().auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: authCallbackUrl(safeNextPath(searchParams.get("next"))),
        // Without this, Google silently reuses the last account, also when that one has no access.
        queryParams: { prompt: "select_account" },
      },
    });
    if (failed) setError(signInMessage("failed"));
  });

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4">
      <Card>
        <CardHeader>
          <CardTitle>Paisa</CardTitle>
          <p className="text-xs text-zinc-600">Sign in with your Google account.</p>
        </CardHeader>
        <CardContent className="space-y-3">
          {profileMissing ? (
            <>
              <InlineAlert variant="error">
                You are signed in, but this account has no Paisa profile. Sign out and use another account.
              </InlineAlert>
              <form action={signOut}>
                <SubmitButton variant="outline" pendingLabel="Signing out…">
                  Sign out
                </SubmitButton>
              </form>
            </>
          ) : (
            <>
              {error ? <InlineAlert variant="error">{error}</InlineAlert> : null}
              <Button type="button" variant="outline" className="w-full gap-2" disabled={pending} onClick={() => void signIn()}>
                <GoogleMark />
                {pending ? "Opening Google…" : "Continue with Google"}
              </Button>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-zinc-600">Loading…</div>}>
      <SignIn />
    </Suspense>
  );
}
