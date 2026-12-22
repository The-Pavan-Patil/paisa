# QA defects fix plan

Source: the live QA report of 21 Dec 2026 (commit 4227914). Branch `fix/qa-defects`.
Root causes were traced before this plan was written; each task names them.

## Global constraints

- Read `CLAUDE.md` first. Money is `BIGINT paise`. Every bug fix gets a regression test that fails before the fix.
- Run `npx tsc --noEmit`, `npx vitest run`, and `npm run test:db` for anything touching SQL, before each commit.
- New SQL goes in a new migration file under `supabase/migrations/` dated `20261222…`. Never edit an old migration.
  Every new function: `security invoker`, `set search_path = public`, `revoke all … from public, anon`,
  `grant execute … to authenticated`. A new or changed RPC must also be reflected in `types/database.ts`.
- The per-user lock everywhere is `pg_advisory_xact_lock(hashtextextended('statement_import:' || <uid>::text, 0))`.
- Never touch the live database, never run `supabase` against `--remote`, never push.
- Product-visible changes get a row in `notes/decision-log.md` (same table format as existing rows).
- Plain, short user-facing messages. Never show a raw database message to the user.
- Commit at the end of each task with a conventional message ending in
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### Task 1: Month close in one locked transaction, and negative carry-forward

Root causes:
- `closeMonth` (`lib/domain/month.ts`) reads totals, inserts the carry-forward, locks the month and writes audit as
  separate requests with no lock. An expense or an import saved in between lands after the totals were read, so the
  carry-forward is wrong. Two months closed together: the later month reads its carry-in before the earlier month's
  carry row exists, and money disappears.
- Repeated concurrent closes hit `unique (user_id, origin_month)` and the raw message reaches the user.
- `computeMonthSummary` (`lib/calculations/monthSummary.ts`) clamps `carryForwardInPaise` with `Math.max(0, …)`, so an
  overspent month's negative carry-forward shows as 0 in the next month. The PRD lists "Negative month balance" as a
  supported edge case.

Do:
1. New migration with SQL function `public.close_month(p_month date)` returning `(carry_forward_id uuid,
   destination_month date, amount_paise bigint)`. It takes the per-user lock first, then in one transaction: if this
   month already has a carry-forward and a lock, return the existing carry (idempotent, plus the
   `month_close_idempotent` audit row the TS code writes today); otherwise compute
   salary + credits + carry-in − investments − expenses from the tables in SQL (carry-in may be negative), insert the
   carry-forward to the next month, upsert the `month_locks` row, insert the `month_closed` audit row with the same
   JSON shape as today. Keep the existing trigger behaviour: if the next month is closed, the carry insert raises
   `month_closed:YYYY-MM`, which the route already maps to a 409.
2. Make every ledger write wait on the same lock: in that migration, `create or replace` `public.assert_month_open()`
   so it takes the per-user lock (user id from the row) before its check. Advisory xact locks are re-entrant, so the
   import RPCs that already hold it are unaffected. Also make `reopen_months_from` take the lock first.
3. `closeMonth` in TS becomes a thin call to the RPC and maps the result to `MonthCloseResult`. Delete the now-unused
   `lockMonth`/manual summary code only if nothing else uses it (`assertMonthInvariant` may keep its loader).
4. `computeMonthSummary`: carry-in is no longer clamped; it may be negative. Other clamps stay. `savingsRate` stays 0
   when total available ≤ 0. Add a decision-log row: negative carry-forward is carried, per PRD "Negative month
   balance".
5. Tests: DB tests (new `tests/db/close-month.dbtest.ts`, using the harness the other dbtests use) for: normal close;
   negative month carries a negative amount; repeated close returns the same carry and no error; close then expense in
   that month refused; two concurrent sessions — one closing, one inserting an expense — end with the carry equal to the
   month's final remaining balance (use two connections if the harness supports it; if not, prove the lock by asserting
   `assert_month_open` blocks while another session holds the advisory lock); March and April closed one after the
   other in either order never lose money (April-first makes the March close fail with `month_closed:`). Unit test for
   negative carry-in in `computeMonthSummary`.

### Task 2: Reconciliation score, month validation and exports

Root causes:
- `loadMonthSummaryBundle` (`lib/queries/monthSummary.ts`) asks PostgREST for `amount_paise.sum()`. Aggregates are
  off on live, so it fails with `PGRST123`; the error is ignored, the pending sum is 0, and the score is always 100%.
- The Monthly page (`app/(app)/monthly/page.tsx`) checks the `month` search param with its own `^\d{4}-\d{2}$`, so
  `2026-13` and `2026-00` crash the page. `monthKeySchema` also allows years `0000` and `9999` (next month `10000-01`).
- `app/api/export/route.ts`: expenses/investments/credits kinds use `month` without `monthKeySchema` (500 on month 13);
  the year export never includes salary; `buildCsv` (`lib/export/csv.ts`) writes text starting with `=`, `+`, `-`, `@`
  unchanged, so a spreadsheet may run it as a formula.

Do:
1. Pending-debit sum: select `amount_paise` rows and sum in code. If that query errors, throw (do not score 100%).
   Remove the aggregate helper if unused. Unit test: pending rows lower the score; a query error is not 100%.
2. `monthKeySchema`: also require year 2000–2100. The Monthly page uses `monthKeySchema.safeParse` and falls back to
   the current month on failure. Every export kind validates `month` with `monthKeySchema` and returns the existing
   `badRequest("Invalid month", { code: "invalid_month" })`.
3. Year export adds one `salary` row per month from `monthly_salary` (note column empty).
4. `buildCsv`: a cell whose text starts with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'`. Numbers
   (typeof number) are written unchanged, so negative amounts stay numeric.
5. Tests for each.

### Task 3: Forms, settings, errors and large uploads

Root causes:
- `addExpenseInputSchema.merchant` and `addCreditInputSchema.description` (`lib/validation/schemas.ts`) use
  `shortTextSchema` (`min(1)`), but the form says "Optional" and the columns are nullable. The failed submit also
  clears the form.
- `updateDefaultSalaryTemplate` (`app/actions/profile.ts`) only checks `Number.isFinite`, ignores the update error and
  returns nothing, so −5 is stored, a huge value is dropped silently, and no settings form confirms a save.
- Amounts have no upper bound, so a very large salary or holding reaches Postgres and the raw bigint error is shown.
- `components/import/StatementUpload.tsx`: above ~4.5 MB Vercel answers 413 with a non-JSON body; `res.json()` throws
  and the catch says "Check your connection".

Do:
1. Merchant and credit description optional: blank (after trim) → stored as null. Keep max 500. Check the form keeps
   the other values on a validation error if it currently clears them.
2. One shared upper bound for rupee amounts in `rupeesSchema`: at most `1_000_000_000` rupees (₹100 crore), with message "Amount is too large". Apply the same bound to the holdings schema amounts.
3. Settings actions (`updateDefaultSalaryTemplate`, `updateEmployerName`) parse with zod (salary > 0, same max; blank
   salary clears it to null if the column allows, otherwise is refused), check the DB error, and return
   `{ ok: true } | { ok: false, message }`; the settings forms show "Saved" or the message. Look at how other forms in
   the app show results (`formResult` in `app/actions/ledger.ts`) and follow that pattern.
4. Upload: refuse files over 4 MB in the browser before sending, with "This file is over 4 MB. Export a shorter date
   range." The server route refuses the same limit with a 413 JSON error. When a response is not JSON, show a message
   based on status (413 → the size message; other → "Upload failed (status N). Try again."). Only a thrown `fetch`
   says "Check your connection".
5. Tests for schemas and the settings actions (mock pattern in `app/actions/ledger.test.ts`).

### Task 4: Faster review save and no duplicate holdings

Root causes:
- PATCH in `app/api/import/batches/[batchId]/route.ts` updates each row with its own request (5.5 s for 10 rows,
  23.7 s for 80).
- `holdings` has no uniqueness rule, so four identical "add holding" requests made four holdings.

Do:
1. New RPC (new migration) that applies the whole list of patches in one call under the per-user lock: same filters as
   today (`batch_id`, `user_id = auth.uid()`, `review_status = 'pending'`), all or nothing; if any id is no longer
   pending, raise a coded error the route maps to the existing `notEditable(ids)` response. It returns the updated
   rows. The route builds the same patches as today and calls it once. DB test for success, the not-pending case, and
   another user's row; existing route behaviour and response shape unchanged.
2. Partial unique index on `holdings (user_id, scheme_code) where type = 'fund'` (trimmed, case-insensitive if the
   code can differ in case). `POST /api/holdings` maps the unique violation to a 409 "You already have this fund."
   DB test plus route test.

### Task 5: Screen polish

Root causes and fixes, one commit or a few:
1. Phone menu cut off: `components/app-shell/app-nav.tsx` uses `justify-center` with `overflow-x-auto`; the overflow
   goes past the left edge. Use `justify-start` below `sm` and centre from `sm` up.
2. Times: `new Date(x).toLocaleString()` runs on the server in UTC/US format (Monthly Entry "Updated", Portfolio "as
   of") and differs between server and browser on Imports (React error #418). Add one helper in `lib/` that formats a
   timestamp as `en-IN` in `Asia/Kolkata`, e.g. "21 Dec 2026, 5:18 pm", and use it in all four places
   (`app/(app)/monthly/page.tsx` ×2, `app/(app)/portfolio/page.tsx`, `components/import/ImportsHistoryClient.tsx`).
3. Money rounding: every `maximumFractionDigits: 0` INR formatter shows paise when the amount has them
   (₹85,000.50) and none when it is whole (₹85,000). Prefer one shared helper in `lib/money.ts` if one fits.
4. Analytics (`app/(app)/analytics/analytics-deferred.tsx`): "Manual/Imported expenses (paise)" show rupees with the
   money helper and drop "(paise)".
5. Dashboard line chart gets a legend and clearly different line colours; the empty portfolio chart shows a short
   "No holdings yet" message instead of a blank box.
6. Month, amount, description and file inputs that lack a label get one (visible or `aria-label`).
7. Sign-in keeps the month: `middleware.ts` sets `next` to the pathname only; include the query string. Confirm the
   login/callback code only follows a same-site relative `next` (it does today; keep it that way) and add a test in
   `middleware.test.ts`.
8. Import: the "Nothing is saved yet" message must not show beside the success message.
9. `next.config.ts`: add headers for all routes: `X-Content-Type-Options: nosniff`, `Referrer-Policy:
   strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(),
   geolocation=()`, and a Content-Security-Policy that works with Next.js, Supabase (the project URL from
   `NEXT_PUBLIC_SUPABASE_URL`, https + wss) and Google sign-in redirects. Run the dev server and check the sign-in
   page, Monthly and Imports still load with no CSP errors in the console.
