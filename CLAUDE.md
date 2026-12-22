# Paisa (FinTrack India) — Claude Code guide

This file is the single source of agent guidance for this repo. Consolidates the
former `fintrack-ai-agent-guide.md` (see git history for the original) and points
at the PRD where appropriate. The product spec lives in `Paisa_fintrack_project.md`.

## What this project is

Salary-first personal finance ledger for India. Tracks salary, additional credits,
investments, expenses, bank-statement imports, and the savings carried over from month to month.
Money is stored as `BIGINT paise` (1 INR = 100 paise) for exact arithmetic.

## Source of truth, in order

1. The PRD (`Paisa_fintrack_project.md`).
2. The AUDIT.md remediation status (what's been done; what's deferred).
3. `notes/decision-log.md`.
4. Existing tests.
5. Existing implementation.
6. Ad-hoc prompt text.

When prompt text conflicts with the PRD, do not guess. Ask, or write a decision
log entry.

## Core rules

- Never invent business logic when the PRD is unclear — ask or document.
- Never silently change a calculation formula.
- Never merge distinct ledger concepts (salary, credit, expense, investment,
  staged import) into one table.
- **Imported transactions are staging.** They do not affect ledgers until an
  explicit commit. The atomic commit RPC is
  `commit_statement_import_batch(p_batch_id, p_ids, p_salary_choices)`; do not
  work around it. A row that is already saved changes only through
  `correct_saved_payments`. Upload, undo and delete are RPCs too: `stage_statement_import`,
  `undo_statement_import_batch`, `delete_statement_import_batch`.
- **A guess is never saved as a fact.** No expense without one of the user's categories, no
  investment without a holding. The commit RPC and `correct_saved_payments` refuse both.
  An AI answer may be saved, only as one of the owner's spending categories, always marked as AI, and always
  correctable.
- **`lib/ai/outgoing.ts` is the only place that builds what leaves the app.** It keeps what it recognises as safe
  and drops the rest. Never send a UPI ID, a number, the sender's note, the exact amount or date, or the owner's name.
- Every destructive action writes an `audit_events` row.
- Every user-owned table has RLS — do not bypass with client-side filtering. A new table also needs its own `grant`:
  since 30 October 2026 Supabase gives nobody access to one.
- No `any` in TypeScript without an inline `// reason: ...` comment.
- No secrets in client components.
- The live database changes only through `supabase db push --remote`, after a backup and with the owner's agreement. Never
  run `supabase config push` or `supabase db reset --remote`. See `supabase/README.md`.

## Architecture

- **Routing**: Next.js 15 App Router. `app/(app)/*` is the authenticated shell;
  `app/login` is public; `app/api/*` is route handlers; `app/actions/*` is
  Server Actions.
- **Data**: Supabase Postgres with RLS. Generated types in `types/database.ts`.
- **Domain**: `lib/domain/*` holds business logic; routes / actions orchestrate.
- **Validation**: `lib/validation/schemas.ts` (Zod) at every boundary —
  `app/actions/ledger.ts` parses inputs before touching the DB.
- **Errors**: API routes return `{ error: { message, code?, details? } }` via
  `lib/http/error.ts`. UI reads `error.message`.
- **Auth**: `middleware.ts` validates the session and checks the profile row
  exists. `lib/auth/session.ts` provides a per-request-cached server client.

## Invariants

```text
remaining_balance = salary + additional_credits − investments − expenses   (the month's own leftover)
savings_end       = starting balance + the leftovers of every finished month
```

- There is no month close. Nothing locks a month, and nothing carries money forward as a ledger row.
- Savings carried over are worked out by `savings_by_month()` on every read and never stored. They start from the
  opening balance of the earliest statement still uploaded; the month in progress (Asia/Kolkata) is not added until
  it is over; they may go below zero. Its bank check must add up:
  `bank in − bank out = (leftover − manual) + own transfers + left out + waiting + unaccounted`.
- Uploads, saves, undos, deletes and corrections take the per-user lock (`statement_import:<uid>`) first.
- Imported rows never become ledger rows except through the commit RPC or `correct_saved_payments`. Each goes
  to the month of its own date.
- A salary row confirms a salary that is already set. One bank row per month is the
  salary, across all uploads; every other salary row is extra credit.
- `(user_id, dedup_key) where dedup_key is not null` is unique — see
  migration `20260528130000_dedup_unique_and_commit_rpc.sql`. The key comes from
  `lib/domain/statementRowKey.ts`: date, amount, direction, bank reference and
  position among identical rows. Never the bank's text, which changes between exports.
- An upload stores facts only. `sortRows` (`lib/sorting/sortRows.ts`) decides what each row is when the
  upload is opened. What it decides is not stored until the owner saves, and `staging_meta.chosen` marks
  what the owner chose themselves.
- A payee's key comes from `lib/sorting/payee.ts`. The sender's note in a UPI, IMPS or NEFT row never names
  the payee or a well-known name. Only the salary rule reads the whole text.
- `sortRows` and the commit RPC must agree on the month's salary, and `matchSips` and `sip_due` on SIP dates.
  `tests/db/sort-and-save.dbtest.ts` runs both, upload after upload.
- Investments come from statement rows, not from a form. Delete a holding or a remembered payee only with
  `delete_holding` and `forget_payee`.
- The owner's choice for a payee always beats the model's answer. Whether a payee is "Always" or "Ask each time"
  comes from `lib/sorting/payeeMode.ts`.

## Distinct concepts — do not collapse

Fixed salary · additional credits · expenses · investments · holdings · remembered payees · AI answers ·
staged imports · audit events. Savings carried over are derived from these, not a ledger concept of their own.

## When you change code

1. Read the relevant PRD section and any related `notes/decision-log.md` entry.
2. Make the smallest correct edit.
3. Run `npx tsc --noEmit`, `npx vitest run`, `npm run test:db` for anything that
   touches SQL, and exercise the dev server for UI work.
4. Update `notes/decision-log.md` if the change is product-visible.
5. Add a regression test for any bug fix.

## Test conventions

- Vitest, node env, files match `**/*.{test,spec}.ts`.
- Pure helpers: test directly.
- Server actions: mock `@/lib/supabase/server` and `next/cache` via `vi.hoisted`.
  See `app/actions/ledger.test.ts` for the pattern.
- Database tests: `npm run test:db` runs `tests/db/*.dbtest.ts` against a throwaway
  local Postgres (15 or newer on your PATH) with every migration applied. It never
  connects to Supabase.
- Real statements: `PAISA_STATEMENTS="<file>:<file>" npx vitest run tests/local`.
  They hold personal data. Never commit one, or any name, reference or file name from one.
- Component tests need jsdom + RTL, which are **not installed** — flagged in
  AUDIT.md H5 as a follow-up.

## Anti-patterns seen historically (do not repeat)

- Reading `error` from a route response as a bare string. It's an envelope:
  `{ error: { message, code?, details? } }`.
- Silent `continue` on insert errors in batch flows. The commit RPC is the
  contract — anything new that writes multiple ledger rows should follow the
  same atomic pattern.
- Treating `linked_table` as free-text. It has a check constraint
  (`20260528160000_audit_followups.sql`); only the four ledger tables are valid.
- Application-layer dedup as the primary guarantee. The DB unique index is the
  hard guarantee; `stage_statement_import` skips repeated rows before they reach it.

## Open questions / known deferrals

See AUDIT.md acceptance checklist and the deferred items list. The big ones:

- Component-level tests need jsdom + `@testing-library/react` + `msw`.
- Sentry / pino wiring in `instrumentation.ts`.

## Final principle

This is a financial ledger with analytics, not a dashboard. Reliability,
auditability, and predictable behavior over flashy UI or speedy guesses.
