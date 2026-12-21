# Sign-in and password reset

Date: 18 December 2026. Size: a small change.
Status: not built. Replaced by `2026-12-21-google-sign-in-design.md`.

## Why

The owner is Paisa's only user and could not reset a forgotten password: the app has no way to do it. The sign-in
page also looks plain next to the rest of the app. The rest of the app's look is fine and stays as it is.

## Goals

- Reset a forgotten password from the sign-in page, by an emailed link.
- Change the password from Settings while signed in.
- A sign-in page with some character that still belongs to the app's black, white and grey style.
- Plain error messages instead of Supabase's own wording.

## Non-goals

- New look for any other page.
- Sign-up for other people, social sign-in, magic links, passkeys, two-factor.
- Changing the live Supabase settings from code. `supabase config push` stays forbidden (`supabase/README.md`).

## Anti-goals

- A reset flow that tells a stranger whether an email has an account.
- A reset that seems to work in the app but whose email never arrives.

## Approaches

- **A. The browser calls Supabase directly**, as `app/login/page.tsx` does today. Least code; skips the Zod checks
  and scatters error wording across pages.
- **B. Server actions in `app/actions/auth.ts`** (picked by the owner). Matches how every other form works, Zod at
  the boundary, one place that turns Supabase errors into plain messages, testable like `app/actions/ledger.test.ts`.
- **C. A 6-digit code instead of a link.** Avoids the allowed-redirect setting; more steps, and not what people expect.

## What was agreed

**Layout.** On a wide screen, two halves. Left: dark panel (`zinc-950`) with the "Paisa" wordmark, one line on what
the app is, and the month formula in large type (salary + credits − investments − expenses = what's left). Right: the
form. On a phone, only the form, with the wordmark above it. Every screen below uses this layout.

**Screens.**

1. **Sign in** (`/login`): email (`type="email"`), password with show/hide, "Forgot password?" link, plain errors.
2. **Forgot password** (`/login/forgot`): email, then the page changes to "Check your inbox". It says the same thing
   whether or not the email has an account.
3. **Set a new password** (`/reset-password`): new password twice, then the dashboard.
4. **Settings → Change password**: a new section on `app/(app)/settings/page.tsx`.

**Sign-up** leaves the page. The owner also turns it off in the Supabase dashboard, since hiding it in the app does
not stop an account being made through Supabase directly.

## How it works

- `app/actions/auth.ts` gains `signIn`, `requestPasswordReset`, `setNewPassword` and `changePassword`, each parsing
  its input with new schemas in `lib/validation/schemas.ts`. `signOut` stays.
- One helper turns Supabase errors into plain messages (wrong email or password, too many attempts, link expired,
  password too weak). Anything it does not recognise becomes a general message; the raw text is not shown.
- `requestPasswordReset` calls `resetPasswordForEmail` with `redirectTo` set to
  `authCallbackUrl("/reset-password")`. The existing `/auth/callback` swaps the code for a session and sends the
  owner to `/reset-password`. Its safe-`next` check already allows this.
- `/reset-password` needs a session. Without one it goes to `/login?error=reset_expired` with "That link has expired
  or was already used. Ask for a new one."
- The middleware treats `/login/forgot` as a sign-in route (a signed-in owner goes to the dashboard) and
  `/reset-password` as a page that needs a session but not as a sign-in route.
- `/login` also shows a message for `reason=profile_missing`, which the middleware already sends but the page ignores.

## Calls I made (the owner can overrule)

- New passwords need at least 8 characters, checked in Zod. The live Supabase minimum may be lower; the app's rule is
  the stricter one.
- Change password asks for the current password and checks it before saving, so a signed-in browser left open cannot
  change it alone.
- The link must be opened in the same browser it was asked from (Supabase's PKCE flow keeps half the secret in a
  cookie). Opened elsewhere, it shows the expired-link message. Making it work across browsers would need a change to
  the email template in the dashboard; not now.
- Password changes write no `audit_events` row: that table records ledger changes and its `linked_table` allows only
  the four ledger tables. Supabase's own auth log records them.
- Left-panel line: "Your salary, month by month."

## Dashboard steps for the owner

Written into `supabase/README.md`, done by hand in the Supabase dashboard (Authentication):

1. URL configuration: Site URL is the live address; `https://<live address>/auth/callback` is an allowed redirect.
2. Sign-ups: turn off "Allow new users to sign up".
3. Emails: set up your own email sender (SMTP). Supabase's built-in sender allows only a few emails an hour and is
   not meant for real use, so a reset email may not arrive without it.

## Tests and checks

- Unit tests for the error helper and for each action, mocking `@/lib/supabase/server` as `ledger.test.ts` does.
- A middleware test for the three routes, if it can be done without a browser.
- `npx tsc --noEmit`, `npx vitest run`, and every screen tried on the dev server, wide and narrow.
- A `notes/decision-log.md` entry.

## Left to the builder

Exact component structure, copy on the form screens beyond what is above, and the formula's typography.
