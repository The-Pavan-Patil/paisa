# Google sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One "Continue with Google" button replaces the email, password and sign-up forms.

**Architecture:** The sign-in page starts Supabase's Google flow in the browser. `/auth/callback` swaps the code for a
session, or sends a short reason to `/login`, which shows a plain message.

**Tech Stack:** Next.js 15 App Router, `@supabase/ssr` 0.5, Vitest (node env).

**Spec:** `docs/superpowers/specs/2026-12-21-google-sign-in-design.md`

## Global Constraints

- Google's basic scopes only: openid, email, profile. No new packages.
- Raw text from Google or Supabase is never shown.
- Live data and accounts are not touched. Sign-ups and the Email provider stay on until Google works on the live app.
- The repo is public: no project ref, key or email in any file.

## Review Focus

- The wrong Google account is picked: "no access", and the next try offers the account list (`prompt: "select_account"`).
- Google's page is cancelled: "cancelled", not a failure.
- The Google page is left open too long: Supabase sends the error to the site root, which must pass it on to `/login`.
- `next` points outside the app (`//evil.com`, `/\evil.com`, `https://evil.com`): `/dashboard`.
- The profile check itself fails: not treated as a missing profile.

### Task 1: Helpers, callback and site root

**Files:** create `lib/auth/safe-next.ts`, `lib/auth/sign-in-error.ts` and a test for each; modify
`app/auth/callback/route.ts`, `app/page.tsx`; create `app/auth/callback/route.test.ts`.

**Interfaces, produces:**
- `safeNextPath(next: string | null | undefined): string`
- `type SignInError = "cancelled" | "no_access" | "failed"`
- `signInErrorFrom(params: URLSearchParams): SignInError | null`, from `error` and `error_code`
- `signInMessage(error: string | null): string | null`, any unknown code gives the general message

- [x] Failing tests: safe paths keep their query; the unsafe ones above give `/dashboard`. `signup_disabled` gives
  `no_access`; `access_denied` without a code gives `cancelled`; anything else `failed`; none `null`.
- [x] Failing callback tests: a good code goes to `next`; a bad code, no code, a refusal and a cancel go to
  `/login?error=<SignInError>`, and a refusal never calls `exchangeCodeForSession`.
- [x] Implement, run `npx vitest run lib/auth app/auth`, commit.

### Task 2: Middleware loop

**Files:** modify `middleware.ts`; create `middleware.test.ts` (mock `@supabase/ssr`).

- [x] Failing tests: no profile on `/dashboard` goes to `/login?reason=profile_missing`; no profile on that page stays;
  a profile on `/login` goes to `/dashboard`; a failed profile check on `/dashboard` stays; no session on `/dashboard`
  goes to `/login?next=/dashboard`.
- [x] Implement, run, commit.

### Task 3: Sign-in page and notes

**Files:** modify `app/login/page.tsx`, `.env.example`, `supabase/README.md`, `notes/decision-log.md`.

- [x] One button: `signInWithOAuth({ provider: "google", options: { redirectTo: authCallbackUrl(safeNextPath(next)),
  queryParams: { prompt: "select_account" } } })`. `reason=profile_missing` shows a message and a sign-out button.
- [x] README: the live sign-in settings and the order for going live. Decision log: one row.
- [x] `npx tsc --noEmit`, `npx vitest run`, `npm run lint`, `npm run build`, then the browser on the dev server. Commit.
