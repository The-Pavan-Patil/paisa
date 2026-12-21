export type SignInError = "cancelled" | "no_access" | "failed";

const MESSAGES: Record<SignInError, string> = {
  cancelled: "Sign-in was cancelled. Try again when you are ready.",
  no_access: "That Google account has no access to Paisa. Try again with another account.",
  failed: "Sign-in did not work. Please try again.",
};

/** Why a sign-in stopped, from what Google or Supabase added to the address. Null when nothing went wrong. */
export function signInErrorFrom(params: URLSearchParams): SignInError | null {
  const error = params.get("error");
  const code = params.get("error_code");
  if (!error && !code) return null;
  // Supabase refuses a new account with this code once sign-ups are off.
  if (code === "signup_disabled") return "no_access";
  // Its own refusals carry a code. Google's "Cancel" does not.
  if (error === "access_denied" && !code) return "cancelled";
  return "failed";
}

/** The message for `/login?error=`. An unknown value gets the general one, so its text is never shown. */
export function signInMessage(error: string | null): string | null {
  if (!error) return null;
  return error === "cancelled" || error === "no_access" ? MESSAGES[error] : MESSAGES.failed;
}
