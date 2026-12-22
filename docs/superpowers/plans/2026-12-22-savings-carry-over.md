# Savings carried over (replaces month close): implementation plan

> For agentic workers: use superpowers:subagent-driven-development or superpowers:executing-plans, task by task.

**Goal:** remove month close completely and show a running savings figure worked out from saved rows.
**Architecture:** one read-only SQL function `savings_by_month()` (security invoker, RLS, nothing stored), read by `lib/queries/savings.ts`, shown on Monthly Entry and Dashboard.
**Stack:** Next.js 15, Supabase Postgres, Vitest + `npm run test:db`. **Spec:** `docs/superpowers/specs/2026-12-22-savings-carry-over-design.md`. **Branch:** `feat/savings-carry-over`.

## Global constraints
- Money in paise; RLS + `grant` to `authenticated` only; no `any`; uploads/saves/undos/corrections keep the per-user lock.
- Live database is changed only after a backup and the owner's go-ahead (Task 6).

## Review focus (each gets a test in its task)
- Deleting the first statement's batch moves the start to the next statement's opening balance (Task 3).
- A statement that starts mid-month: start = that batch's opening balance, its month is the start month (Task 3).
- 23:30 IST on the last day of a month: that month is still "in progress" (Task 3).
- A month with only hand-typed cash and no statement: counted, bank line reads "No statement for this month" (Tasks 3, 5).
- Savings below zero render as "short by ₹X" in red, never clamped (Tasks 3, 5).

## Task 1: the app stops using month close
- Delete close/reopen routes, `ReopenMonthPanel`, `lib/domain/monthLock.ts` (+ tests), Monthly Entry's Month close card and "is closed" state, Settings' reopen section.
- Remove closed-month handling from the import review, `ChangePayment`, commit/undo/saved-payment routes, `lib/http/undo-response.ts`, the "Consider closing the month" reminder.
- Drop `carryIn` / `carryForwardInPaise` from month summary, year trend, Dashboard card and export; `remaining = salary + credits − investments − expenses`.
- Check: `npx tsc --noEmit` and `npx vitest run` pass; commit.

## Task 2: the database drops month close (new migration)
- Drop `assert_month_open` trigger + function, `close_month`, `reopen_months_from`, `month_locks`, `carry_forward_entries`.
- Recreate the save, save-review, undo, delete and correct functions without their `month_closed` checks (lock stays).
- Delete `close-month` and `closed-months` db tests; strip closed-month cases from the others; update `types/database.ts`.
- Check: `npm run test:db` passes; commit.

## Task 3: `savings_by_month()` (new migration + `tests/db/savings.dbtest.ts`, tests first)
- Returns per month: money in/out, leftover, savings start/end, in_progress, bank in/out, own transfers, left out, waiting, manual, unaccounted, has_statement.
- Start = earliest remaining batch's `opening_balance_paise`, else derived from its first row; none → 0 + "unknown" flag.
- Tests: the spec's list plus the review-focus lines above; October fixture expects leftover ₹18,118.85 and end ₹1,42,131.58.

## Task 4: `loadSavings(supabase): Promise<SavingsMonth[]>` in `lib/queries/savings.ts` (+ unit test of the mapping)

## Task 5: screens
- Monthly Entry: "Left over this month / so far", savings start → end, the bank line (spec sketch).
- Dashboard: "Savings" card with starting balance and Added / Used / Savings at month end; empty months hidden.
- Check in the dev server with the superpowers Chrome (port 9223), phone width included; commit.

## Task 6: records and rollout
- Update `CLAUDE.md` invariants and concept list, the PRD's close/carry-forward sections, a decision-log entry; mark IM-20, TR-09, TR-10, RC-08 retired in the QA doc.
- One Opus review over the whole branch, one fix wave; PR into main.
- With the owner's OK: backup, count live `month_locks` / `carry_forward_entries` / `cash_carry_forward` rows (show any to the owner), `db push --remote`, merge, deploy, check October on live.
