# Savings carried over (replaces month close)

Date: 2026-12-22. Source: the feature review in the import QA report
(https://claude.ai/artifact/2ePEVNbr3ux7HowAMzofUu, "Feature review: keep, simplify, cut"), where the owner marked
month close "cut it entirely", and the brainstorming conversation that followed.

## Intent

Paisa should do one job: upload a statement, let AI sort it, see where the month's money went and what was put away.
Month close (close button, carry-forward rows, month locks, reopen with impact preview) is the heaviest machinery in
the app and did not help the owner track October. The owner wants it gone.

What the owner does want from it: money left over at the end of a month stays in the same bank account. That is
savings. It builds up month after month, and it is not locked away: the owner can spend from it. Paisa should show,
for each month, how much was added to savings and in which month some or all of it was used.

## Goals

- Remove month close completely: the close action, carry-forward, month locks, reopen, and every check for a closed month.
- Show a running savings figure, worked out from the owner's sorted rows, with a month-by-month history of what was added
  and what was used.
- Start the savings from the bank balance the first statement starts with.
- Show, for each month, why the bank's own movement differs from the leftover (own transfers, left-out rows, rows still
  waiting), so the numbers never look wrong without a reason.

## Non-goals

These rows of the feature review are separate pieces of work, in this order, after this one:

1. Cut the reconciliation score, Analytics, the audit feed link and the salary template.
2. Merge Dashboard and Monthly Entry into one month screen with a month picker (also fixes D1, D2).
3. Payee fixes (D3, D5, D6, two choices instead of three).

This piece only touches those screens where month close or carry-forward appears in them.

## Anti-goals

- A savings figure that can drift from the rows: it is never stored, always worked out.
- Anything that locks, freezes or needs a "close" step.
- Savings mixed into investments or the portfolio. Savings is cash left in the account; investments stay separate.
- A number that disagrees with the bank and gives no reason.

## Constraints

- The rules in `CLAUDE.md` hold: RLS on every table, a `grant` for anything new, no `any`, money in paise.
- The live database changes only through `supabase db push --remote`, after a backup and with the owner's agreement.
- Uploads, saves, undos, deletes and corrections keep taking the per-user lock (`statement_import:<uid>`). Only the
  closed-month checks go, not the lock.
- PostgREST aggregates are off on the live project, so totals cannot be summed through the REST API.
- `CLAUDE.md`, the PRD (`Paisa_fintrack_project.md`) and `notes/decision-log.md` all describe month close and
  carry-forward as required. They must be updated in the same change, with a decision-log entry recording the owner's
  decision.

## Approaches

1. **Worked out by the database on every page load; nothing stored (chosen).** One SQL function returns, per month,
   money in, money out, added or used, and the running savings. Undo, corrections and re-uploads show at once because
   nothing has to be kept in step. One small piece of SQL with its own tests.
2. **Worked out in the app.** Same idea, but the app pages through every saved row of every month and adds them up.
   Slower each year, and no gain over 1.
3. **Stored, one row per month,** updated by every save, undo and correction. Fast to read, but every money-changing
   path must remember to update it; that kind of keeping-in-step is what broke in month close (wrong carry amounts,
   overspent months shown as 0).

The owner picked 1.

## What the owner decided

**Leftover of a month** = salary + additional credits − expenses − investments of that month, from the saved ledger
rows (manual and imported alike). Transfers to own accounts and left-out rows do not count either way: moving money
to another of the owner's accounts is not "using savings". Rows still waiting for review do not count until saved.

**Added / used.** A positive leftover adds that amount to savings; a negative one uses that amount.

**Running savings** = starting balance + the leftovers of every finished month so far.

**Starting balance.** Taken from the first statement, not 0. The owner put it as "take the first row's closing balance
as the remaining amount". The first row's closing balance already includes that first payment, so the starting balance
is the balance just before it: the statement's opening balance (October 2026: ₹1,24,012.73). The owner confirmed this.

**One bank account only.** The owner confirmed every statement comes from the same HDFC account, now and later.
Savings are one figure; there is no per-account split.

**Defaults the owner accepted:**

- The month in progress shows its leftover "so far" and is not added to savings until it is over.
- A month with no saved rows adds nothing and uses nothing.
- Savings can go below zero; shown in red as "short by ₹X", not clamped at 0.
- A month's "remaining" is that month's own leftover. Savings are shown beside it, never added into it. (Today's
  formula `remaining = salary + credits + carry_forward_in − investments − expenses` loses its carry-in term.)

## Design

### The savings function

A Postgres function, `security invoker` so RLS applies, granted to `authenticated` only, e.g.
`public.savings_by_month()`. It reads only; it takes no lock. It returns one row per month from the starting month to
the current month (Asia/Kolkata), each with:

- `month`
- `money_in_paise` (salary + additional credits), `money_out_paise` (expenses + investments), `leftover_paise`
- `savings_start_paise`, `savings_end_paise` (the current month: `savings_end` = `savings_start`; its leftover is "so far")
- `in_progress` (true for the current month)
- the bank check, below

Months with no ledger rows still come back (leftover 0), so the running total is continuous; the UI may hide them.

**Starting month and balance.** The starting month is the month of the earliest `statement_from` among the owner's
import batches that still exist (saved, part saved or only staged; a deleted batch no longer counts). The starting
balance is that batch's `opening_balance_paise`. If it is null, derive it from that batch's earliest-dated row:
`closing_balance_paise − amount` for a credit, `+ amount` for a debit. Row order within a day is not stored, so when the
earliest date has several rows, pick the one whose derived "before" balance is not the closing balance of another row
that day. If no starting balance can be worked out at all (no imports, or no balances in the file), start at 0 from the
earliest month that has ledger rows, and say "Starting balance unknown" in the UI.

If the owner later uploads an earlier statement, the starting month and balance move back to it. This is expected.

**Savings are not the bank balance, on purpose.** The owner was shown both options (rows vs bank balance) and chose
rows, knowing transfers to own accounts are not counted as used. Do not re-anchor savings to a later statement's
opening balance; the bank check line explains the gap instead.

**Months before the starting month** (only possible with rows typed by hand before the first statement) are not
counted and are not shown in the history. *(Claude's call.)*

**A month with no statement** between two statements is counted from its ledger rows as usual (often 0); its bank
check line says "No statement for this month" instead of showing bank figures. *(Claude's call.)*

**Months** in the ledger tables are stored as the first of the month (`date`), so the function compares them with
`date_trunc('month', now() at time zone 'Asia/Kolkata')::date`.

**Old rows of kind `cash_carry_forward`** in `investment_entries`, if any exist on live, would count as money out. The
app has no path that writes them today; at rollout, count them, and if any exist show them to the owner before
deciding. The function itself does not special-case them. *(Claude's call.)*

**Bank check, per month.** From `imported_transactions` dated in the month (all review states, any batch still
present): `bank_in_paise`, `bank_out_paise`, and the parts of `bank_in − bank_out` that the leftover does not count:
`own_transfers_paise`, `left_out_paise`, `waiting_paise`, and `manual_paise` (the net of ledger rows typed by hand,
which are in the leftover but not in the bank). All are net amounts (credits − debits). They must add up exactly:

```
bank_in − bank_out = (leftover − manual) + own_transfers + left_out + waiting + unaccounted
```

`unaccounted` should be 0; when it is not (e.g. a salary typed by hand that differs from the statement's), the check
line shows it rather than hiding it.

### What is removed

Database (new migration):

- The `assert_month_open` trigger on every ledger table, and the function.
- `close_month`, `reopen_months_from` and any other close/reopen function; the closed-month checks inside the save,
  save-review, undo, delete and correct functions (each refuses `month_closed:YYYY-MM` today).
- The `month_locks` and `carry_forward_entries` tables, their policies and indexes.
- The `cash_carry_forward` investment kind if nothing uses it (enum values are awkward to drop; hiding it from the UI
  is acceptable, builder's call).
- Audit events already written for closes and reopens stay as history.

App:

- `app/api/months/[month]/close`, `app/api/months/[month]/reopen`, `components/month/ReopenMonthPanel.tsx`,
  `lib/domain/monthLock.ts` and their tests; `tests/db/close-month.dbtest.ts`, `tests/db/closed-months.dbtest.ts`.
- The "Month close" card and the "{month} is closed" state on Monthly Entry; the reopen section in Settings.
- Closed-month handling in the import review (rows shown as locked), in `ChangePayment` ("closed" counts), in the
  commit/undo/saved-payment routes and `lib/http/undo-response.ts`.
- The "Consider closing the month" reminder in `lib/notifications.ts`.
- `carryIn` / `carryForwardInPaise` in `lib/queries/monthSummary.ts`, `lib/calculations/monthSummary.ts`,
  `lib/queries/yearTrend.ts`, the Dashboard's "Carry forward in" card, and the export's `carry_forward_in` line.
- Test cases IM-20, TR-09, TR-10 and RC-08 no longer apply.

### What the owner sees

Monthly Entry, top of the month (replaces the carry-forward figure and the Month close card):

```
October 2026
Salary 63,000 · Credits 7,028 · Invested 7,700 · Spent 44,209.15
Left over this month   +18,118.85
Savings  1,24,012.73 at the start → 1,42,131.58 at the end

Bank: in 70,323 · out 1,50,909   Own transfers −98,7xx · Left out … · Waiting …
```

(Bank figures illustrative.) For the month in progress: "Left over so far" and "Savings available ₹X".

Dashboard, a "Savings" card (replaces "Carry forward in"), with the history:

```
Savings
Starting balance (statement, 1 Oct 2026)          1,24,012.73
Month      Added      Used       Savings at month end
Oct 2026   +18,119    —          1,42,132
Nov 2026   +4,500     —          1,46,632
Dec 2026   so far −9,200                  ← in progress
```

A used month reads in the "Used" column; savings below zero in red as "short by ₹X". Where the history sits after the
later Dashboard/Monthly Entry merge is that piece's call.

**Note for the owner:** because transfers to own accounts are not "used", the savings figure will usually be higher
than this account's bank balance (October: savings ₹1,42,131.58, bank ₹43,426.58). The bank check line is there to
explain that gap every month.

### Docs and records

- `CLAUDE.md`: the remaining-balance invariant, the month-lock invariants, "Closing the same month twice…", and the
  "do not collapse" list (carry-forward, month locks out; savings is derived, not a ledger concept).
- PRD: month close, carry-forward and month lock sections replaced by "Savings carried over".
- `notes/decision-log.md`: a dated entry: the owner cut month close; savings are derived from rows; why not stored.

### Tests

Database tests for the savings function at least: starting balance from the opening balance and from the derived
first row; positive and negative months; a month with no rows; the current month not counted; savings below zero;
undo and correction move the figures at once; uploading an earlier statement moves the start; a deleted batch drops
out; the bank check adds up with `unaccounted` = 0 for statement-only data; one case where a salary typed by hand
differs from the statement's, asserting `unaccounted` equals the difference; RLS (another user sees nothing). Existing save/undo/correct tests lose their
closed-month cases and must still pass.

### Rollout

Backup, then check the live `month_locks` and `carry_forward_entries` rows. If either holds rows, show them to the
owner before dropping. Then `db push --remote` with the owner's agreement, then deploy.

## Left to the builder

- Function and column names, and whether the history and the month figure come from one function or two.
- How the UI hides empty months, and exact wording beyond what is shown above.
- Whether `cash_carry_forward` is dropped or hidden.
- The order of the removal commits.
