# Google sign-in

Date: 21 December 2026. Size: a small change. Replaces `2026-12-18-sign-in-and-password-reset-design.md`.
Status: approved by the owner on 21 December 2026.

## Why

The owner is Paisa's only user and sign-in does not work well: a forgotten password cannot be reset, Supabase's own
email sender is not meant for real use, and anyone with the link can make an account.

## Goals

- Sign in with one button, "Continue with Google", live and on the dev server.
- Only the owner has an account.
- Plain messages when a sign-in fails.

## Non-goals

- Passwords, password reset, emailed links, other sign-in services.
- A new look for any page. The sign-in page keeps its card.
- Changing live Supabase settings from code. `supabase config push` stays forbidden (`supabase/README.md`).

## Anti-goals

- Locking the owner out: the old way in is turned off only after Google sign-in works on the live app.
- Deleting live data without a backup and the owner's clear yes.

## Approaches

- **A. Google through Supabase Auth** (picked by the owner). Free for this use, no emails, and every row-level
  security rule stays as it is. Losing the Google account means losing the way in.
- **B. Email and password with reset**, the December design. Needs an email sender and three more screens.
- **C. Clerk, Auth0 or similar.** The database rules depend on Supabase's user, so they would need rework.

## What changes

- `app/login/page.tsx`: the form and sign-up go. One button calls `signInWithOAuth` with `provider: "google"` and
  `redirectTo: authCallbackUrl(next)`. Only Google's basic scopes: openid, email, profile.
- `app/auth/callback/route.ts` keeps swapping the code for a session. It also passes on a refusal from Google or
  Supabase, which arrives as `error` or `error_code` instead of `code`.
- One small tested helper turns those codes into messages: cancelled, this account has no access, and a general one.
  The raw text is never shown.
- One small tested helper decides whether `next` is a safe path in the app. The callback and the sign-in page both use it.
- `middleware.ts`: a signed-in user without a profile is sent to `/login`, which sends them back to `/dashboard`, for
  ever. `/login?reason=profile_missing` will show a message and a sign-out button instead.
- `supabase/README.md` gets the dashboard settings below, and `notes/decision-log.md` an entry.

## Going live, in order

1. The owner sets up Google Cloud and Supabase (Google provider on, Site URL, redirect URLs).
2. Try it on the dev server, then deploy and try it on the live app.
3. The owner turns off "Allow new users to sign up" and the Email provider. Check that the owner still gets in and
   that another Google account is refused.
4. Fresh start, only after a separate yes from the owner: back up, then delete the old accounts and their data. If
   Google was linked to one of them, clear its data and keep the account.

## Checks

- Unit tests for both helpers and the callback, mocking `@/lib/supabase/server` as `ledger.test.ts` does.
- A middleware test for the profile loop.
- `npx tsc --noEmit`, `npx vitest run`, and the sign-in tried in a browser: works, cancelled, signed out.
