# Trustworthy Import (Stage 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Uploading any HDFC statement, in parts or twice, records every bank row exactly once, in the right month, without double-counting salary or touching a closed month.

**Architecture:** The parser reads the whole file and reports whether it is complete. Each row gets a key built from the bank's reference number. Four Postgres functions (stage, save, undo, delete) each do their whole job in one transaction, and a trigger protects closed months. Routes and screens stay thin.

**Tech Stack:** Next.js 15.3 App Router, TypeScript, Supabase Postgres, Zod, xlsx, Vitest 3. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-16-statement-driven-tracking-design.md`, sections "2. Reading the statement", "4. Review and save" and the salary rules in "3. Sorting". Holdings, sorting rules, the three-group review sheet, withdrawals, hand-entry matching and corrections are later stages. Do not build them here.

## Global Constraints

- Work on branch `feat/trustworthy-import`. Commit the spec and this plan first.
- End every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never commit a real statement, or any name, account number, UPI ID or reference copied from one. Fixtures are invented.
- Do not apply anything to the live database. Task 11 hands that to the owner.
- Money is whole paise in `BIGINT`. Use `rupeesToPaise`.
- Every user-owned table keeps RLS. New functions are `security invoker`, use `auth.uid()`, take no user id argument, are revoked from `public` and granted to `authenticated`.
- Every destructive action writes an `audit_events` row in the same transaction.
- API errors use the envelope in `lib/http/error.ts`. No `any` without `// reason:`.
- Migrations only go forward. Never edit an existing one.
- Keep `types/database.ts` in step with each migration, by hand, in the same commit.
- The branch ships as a whole. From Task 7 until Task 10 the import screens do not work end to end.
- Gate before every commit: `npx tsc --noEmit --incremental false && npx eslint . && npx vitest run`, plus `npm run test:db` from Task 3 on.

## Review Focus

Each has a test in the task named.

1. Save pressed twice, or retried after a timeout: entries are written once (Task 8).
2. A small credit from the employer arrives before the salary: it does not become the salary (Task 8).
3. A statement mixes open and closed months: nothing is saved by accident and the closed month is named (Task 8).
4. A file with no transactions, or not from HDFC: a clear message, and no empty upload left behind (Task 7).
5. Salary edited by hand after an import, then the import is undone: the hand edit survives (Task 9).

## File Map

| File | Responsibility |
|------|----------------|
| `lib/parsers/hdfc-xls.ts` | Read every row, the date range and the bank's summary |
| `lib/domain/statementCheck.ts` (new) | Is the file complete? |
| `lib/domain/statementRowKey.ts` (new) | Identity of a bank row |
| `lib/domain/statementStaging.ts` (new) | Parsed statement → rows to stage, salary recognition |
| `lib/domain/importMessages.ts` (new) | Text shown after upload and save |
| `lib/domain/importReview.ts` (new) | What can be edited, undone or deleted |
| `lib/domain/monthLock.ts` (new) | Closed-month lookups and error text |
| `lib/domain/statementImport{Commit,Undo,Delete}.ts` | Thin typed wrappers over the functions |
| `supabase/migrations/20261216100000_closed_months.sql` (new) | Trigger, `reopen_months_from` |
| `supabase/migrations/20261216110000_stage_statement.sql` (new) | Columns, `stage_statement_import` |
| `supabase/migrations/20261216120000_save_import.sql` (new) | Save function |
| `supabase/migrations/20261216130000_undo_delete_import.sql` (new) | Undo and delete functions |
| `tests/db/*` (new) | Tests against a real local Postgres |
| `components/month/ReopenMonthPanel.tsx` (new) | Preview, then reopen |

---

### Task 1: Read the whole statement

**Files:**
- Modify: `lib/parsers/hdfc-xls.ts`. In the existing test file, replace the owner's real name, UPI ID and mandate number with invented ones.
- Create: `lib/domain/statementCheck.ts`, `lib/domain/statementCheck.test.ts`, `lib/parsers/__tests__/hdfc-fixture.ts`
- Test: `lib/parsers/__tests__/hdfc-xls.test.ts`

**Interfaces — Produces:**
```ts
// hdfc-xls.ts: additions to existing types
ParsedTransaction.bankRef: string | null        // leading zeros stripped; null when blank or all zeros
ParsedStatement.summary: StatementSummary | null // null unless the file states both balances
export type StatementSummary = { opening: number; closing: number; debitCount: number | null; creditCount: number | null };

// statementCheck.ts
export type StatementCheck =
  | { status: "ok" }
  | { status: "unknown" }
  | { status: "mismatch"; differencePaise: number; rowsRead: number; rowsListed: number | null };
export function checkStatement(s: Pick<ParsedStatement, "summary" | "transactions">): StatementCheck;

// hdfc-fixture.ts
export type FixtureTxn = { date: string /* DD/MM/YY */; text: string; ref?: string; withdrawal?: number; deposit?: number };
export function buildHdfcWorkbook(o: { txns: FixtureTxn[]; opening: number; from: string; to: string; separator?: boolean; summary?: boolean }): Buffer;
```

The fixture copies the real layout (column numbers start at 0). It computes running balances and the summary itself:
- A1 is `HDFC BANK Ltd.`. One row holds `Statement From  :  01/11/2026         To  :  30/11/2026` in column 0.
- Header: `Date, Narration, Chq./Ref.No., Value Dt, Withdrawal Amt., Deposit Amt., Closing Balance`, then a row of asterisks when `separator` (default true).
- After the transactions: a blank row, an asterisk row, `STATEMENT SUMMARY  :-`, then a label row and a value row: `Opening Balance` in 0, `Debits` in 4, `Credits` in 5, `Closing Bal` in 6. After a blank row, `Dr Count` in 4 and `Cr Count` in 5, with values in the row below.
- The bank counts a negative withdrawal as a debit in both `Debits` and `Dr Count`.

- [ ] **Step 1: Write the failing tests**

```ts
it("keeps the first transaction when there is no separator row", () => {
  const p = parseHdfcXls(buildHdfcWorkbook({ ...base, separator: false }));
  expect(p.transactions).toHaveLength(base.txns.length);
});
it("reads a negative withdrawal as a credit", () => {
  // txns: withdrawal 120.50 ref 0000000000577001, withdrawal 5.25 same ref, withdrawal -120.50 same ref
  expect(p.transactions.map((t) => [t.direction, t.amount])).toEqual([["debit", 120.5], ["debit", 5.25], ["credit", 120.5]]);
});
it("reads the bank reference without leading zeros, and null when it is all zeros", () => {
  expect(p.transactions.map((t) => t.bankRef)).toEqual(["577001", null]);
});
it("reads the stated range even when no transaction falls on its ends", () => {
  expect([p.statementFrom, p.statementTo]).toEqual(["2026-11-01", "2026-11-30"]);
});
it("reads balances and counts from the summary block", () => {
  expect(p.summary).toEqual({ opening: 1000, closing: 594.75, debitCount: 3, creditCount: 0 });
});
it("has no summary when the file does not state one", () => {
  expect(parseHdfcXls(buildHdfcWorkbook({ ...base, summary: false })).summary).toBeNull();
});
```
The summary test uses opening 1000 and withdrawals 300, 100 and 5.25.

`statementCheck.test.ts`: `ok` for a full fixture containing the negative withdrawal; `unknown` when `summary` is null; after removing one 120.50 debit from `transactions`, `{ status: "mismatch", differencePaise: -12050, rowsRead: 2, rowsListed: 3 }`; and `mismatch` with `differencePaise: 0` when two missing rows cancel out but the counts differ.

- [ ] **Step 2: Run** `npx vitest run lib/parsers lib/domain/statementCheck.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - Start reading at `headerIdx + 1`. Skip asterisk rows. Skip blank rows until the first transaction, then stop at the first blank row after one.
  - A negative withdrawal becomes a credit and a negative deposit becomes a debit, both with the positive amount.
  - The range pattern must accept `From  :  ` and `To  :  `.
  - Find the summary by its labels, and read values from the same columns one row below. Keep supporting the older one-line layout in the existing tests.
  - `differencePaise` = stated closing − (opening + credits − debits), in paise. `rowsListed` = debit count + credit count, or null if either is missing.
- [ ] **Step 4: Run the same command.** Expected: PASS, including the three original parser tests.
- [ ] **Step 5: Commit** `fix: read every row, refund and summary in HDFC statements`

### Task 2: Identify a bank row reliably

**Files:**
- Create: `lib/domain/statementRowKey.ts`, `lib/domain/statementRowKey.test.ts`, `tests/local/real-statements.test.ts`
- Modify: `.gitignore` (add `*.xls` and `*.xlsx`)

**Interfaces — Consumes:** `buildHdfcWorkbook`, `parseHdfcXls`, `checkStatement` (Task 1). **Produces:**
```ts
export type KeyableRow = { date: string; amountPaise: number; direction: "credit" | "debit"; bankRef: string | null };
export function assignRowKeys(rows: KeyableRow[]): string[]; // same order as the input
```
Format: `v2|2026-11-18|12050|credit|577001|1`. A null reference is `-`. The last part counts identical rows within the file, from 1.

- [ ] **Step 1: Write the failing tests**

```ts
it("ignores the bank text", …)          // same row with "Q111122223@YBL" and "***2223@YBL" → same key
it("keeps two identical rows apart", …) // same date, amount, direction, null ref → keys end in |1 and |2
it("gives a charge and its refund different keys", …) // same ref and amount, opposite direction
it("adds each row once for any first part of a month, then the full month", () => {
  for (let cut = 0; cut <= rows.length; cut++) {
    const seen = new Set([...assignRowKeys(rows.slice(0, cut)), ...assignRowKeys(rows)]);
    expect(seen.size).toBe(rows.length);
  }
});
```
The month fixture has at least 12 rows: two ₹20 payments to one shop on one day with different references, two identical rows with no reference, and a charge with its refund.

`tests/local/real-statements.test.ts` reads colon-separated paths from `PAISA_STATEMENTS` and uses `describe.skipIf(!process.env.PAISA_STATEMENTS)`. For each file: `checkStatement` is `ok`, and the cut-point loop passes. Failure messages show only counts, never row contents.

- [ ] **Step 2: Run** `npx vitest run lib/domain/statementRowKey.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `assignRowKeys`.
- [ ] **Step 4: Run** it again, then once against the owner's files:
  `PAISA_STATEMENTS="<file 1>:<file 2>" npx vitest run tests/local`. They are the two newest `Acct Statement_*.xls` files in the owner's Downloads folder. Never write their names into the repo: they contain part of the account number.
  Expected: PASS for both files. Without the variable the tests are skipped.
- [ ] **Step 5: Commit** `feat: identify statement rows by bank reference`

### Task 3: Test against a real Postgres

**Files:**
- Create: `tests/db/supabase-stub.sql`, `tests/db/global-setup.ts`, `tests/db/harness.ts`, `tests/db/migrations.dbtest.ts`, `vitest.db.config.ts`
- Modify: `package.json` (script `"test:db": "vitest run --config vitest.db.config.ts"`)

**Interfaces — Produces:**
```ts
export interface TestDb {
  createUser(): Promise<string>;                                   // inserts auth.users; the trigger creates the profile
  select<T>(userId: string, sql: string): Promise<T[]>;            // as role authenticated, with that user's id
  exec(userId: string, sql: string): Promise<void>;                // same, for writes; rejects with the Postgres message
  admin<T>(sql: string): Promise<T[]>;                             // as superuser
  drop(): Promise<void>;
}
export async function createTestDb(): Promise<TestDb>; // a fresh database with every migration applied, in filename order
export const json = (v: unknown): string => …;        // a safely quoted ::jsonb literal
```

- DB tests are named `*.dbtest.ts` so the normal run ignores them. The DB config includes only those and keeps the `@` alias.
- `global-setup.ts` creates a temporary cluster with `initdb` and `pg_ctl`, listening only on a Unix socket inside a fresh temporary folder. It stops the cluster and removes the folder afterwards. Keep the folder path short: macOS limits socket paths to about 100 characters. It must never connect to any other server.
- Call `psql` through `execFile` with `ON_ERROR_STOP=1`, so no Postgres package is needed. Wrap selects in `json_agg`.

`supabase-stub.sql`, applied before the migrations:
```sql
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb not null default '{}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to authenticated, service_role;
```
Roles belong to the whole cluster, so create them once in the global setup.

- [ ] **Step 1: Write the tests** in `migrations.dbtest.ts`: every migration applies; a new user gets a profile and 8 categories; a user cannot read another user's `expense_entries`.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL, no harness.
- [ ] **Step 3: Implement** the harness.
- [ ] **Step 4: Run** `npm run test:db`. Expected: PASS. Then `npx vitest run`: the count is unchanged by this task. If Postgres is older than 15 or an existing migration does not apply, stop and report it. Do not edit the migration.
- [ ] **Step 5: Commit** `test: run migrations and functions on a local Postgres`

### Task 4: Protect closed months

**Files:**
- Create: `supabase/migrations/20261216100000_closed_months.sql`, `tests/db/closed-months.dbtest.ts`, `lib/domain/monthLock.ts`, `lib/domain/monthLock.test.ts`
- Modify: `lib/domain/month.ts`, `lib/month.ts`, `app/actions/ledger.ts`, `app/actions/ledger.test.ts`, `types/database.ts`

**Interfaces — Produces:**
```ts
// SQL
public.assert_month_open()                      -- trigger function; raises 'month_closed:YYYY-MM'
public.reopen_months_from(p_month date) returns date[] -- the months reopened, oldest first; empty if p_month is not closed

// lib/month.ts
export function formatMonthLabel(month: string): string; // "2026-10" → "October 2026"
// lib/domain/monthLock.ts
export function closedMonthFromError(e: { message: string } | null): string | null; // "month_closed:2026-10" → "2026-10"
export function closedMonthMessage(month: string): string; // "October 2026 is closed. Reopen it to make changes."
export async function loadClosedMonths(supabase: DbClient, userId: string): Promise<string[]>;
// lib/domain/month.ts
export async function previewReopenImpact(supabase, { userId, month }): Promise<{ months: string[] }>;
export async function reopenMonth(supabase, { month }): Promise<string[]>;
```

Trigger rules, on insert, update and delete:
- Tables: `monthly_salary`, `additional_credit_entries`, `expense_entries`, `investment_entries` (by `month`) and `carry_forward_entries` (by `destination_month`). An update checks both the old and the new month.
- These updates are always allowed: only `updated_at` or `imported_transaction_id` changed; on `investment_entries`, also `current_value_paise`. Compare `to_jsonb(old)` and `to_jsonb(new)` with those keys removed.
- If the user's `profiles` row no longer exists, allow it, so an account can still be deleted.

`reopen_months_from` removes the locks of that month and every later closed month first, then the carry-forward that started in each, and writes one `month_reopened` audit event per month.

- [ ] **Step 1: Write the failing DB tests**
  - Insert, update and delete are refused with `month_closed:2026-10` on each of the four ledger tables when October is closed, and allowed in November.
  - Moving an expense from open November into closed October is refused.
  - Updating `current_value_paise` in a closed month works.
  - October and November closed, `reopen_months_from('2026-10-01')` returns both, removes both locks and both carry-forwards, and writes two audit events.
  - Closing October while November is already closed is refused with `month_closed:2026-11`.
  - Deleting the `auth.users` row of a user with a closed month works.
  - One user's closed month does not block another user.
- [ ] **Step 2: Write the failing unit tests:** `closedMonthFromError` (match, other message, null), `formatMonthLabel`, and in `ledger.test.ts`: each of the four write actions rejects with "October 2026 is closed. Reopen it to make changes." when the insert or upsert returns `{ error: { message: "month_closed:2026-10" } }`, and with the database message for any other error.
- [ ] **Step 3: Run** `npm run test:db` and `npx vitest run`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement.** The ledger actions ignore database errors today. Each must check `error` and throw.
- [ ] **Step 5: Run both again.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: block changes to closed months`

### Task 5: Show closed months and preview a reopen

**Files:**
- Create: `components/month/ReopenMonthPanel.tsx`
- Modify: `app/(app)/monthly/page.tsx`, `app/(app)/settings/page.tsx`, `app/api/months/[month]/reopen/route.ts`, `lib/domain/monthLock.ts` and its test
- Delete: `app/actions/monthLifecycle.ts`

**Interfaces — Consumes:** `loadClosedMonths`, `formatMonthLabel`, `previewReopenImpact`, `reopenMonth` (Task 4). **Produces:** `reopenPreviewText(months: string[]): string` in `monthLock.ts`; `<ReopenMonthPanel closedMonths={string[]} initialMonth={string | undefined} />`.

- [ ] **Step 1: Write the failing test**

```ts
expect(reopenPreviewText(["2026-10"])).toBe(
  "This reopens October 2026. Its carry-forward is worked out again when you close it.");
expect(reopenPreviewText(["2026-10", "2026-11", "2026-12"])).toBe(
  "This reopens October 2026, November 2026 and December 2026. Their carry-forward is worked out again when you close them.");
```
- [ ] **Step 2: Run** `npx vitest run lib/domain/monthLock.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The panel picks a closed month, loads the preview (`GET …/reopen?preview=1`), shows `reopenPreviewText`, then a "Reopen" button posts `{ confirm: true }` and refreshes. Errors show through `InlineAlert`.
  - The POST route calls `revalidatePath` for `/dashboard`, `/monthly` and `/settings`, and returns `{ months }`.
  - Monthly Entry for a closed month shows "October 2026 is closed." and the panel, and hides the four entry forms and the close button. Tables and totals stay.
  - Settings uses the panel in place of the typed-month form. With no closed months it says "No closed months."
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: preview which months reopen`

### Task 6: Store each bank row once

**Files:**
- Create: `supabase/migrations/20261216110000_stage_statement.sql`, `tests/db/stage-statement.dbtest.ts`
- Modify: `types/database.ts`

**Interfaces — Produces:**
```sql
alter table imported_transactions add column bank_ref text;
alter table import_batches add column statement_check jsonb not null default '{"status":"unknown"}';
public.stage_statement_import(p_batch jsonb, p_rows jsonb) returns jsonb
```
- `p_batch`: `source_filename, statement_from, statement_to, opening_balance_paise, closing_balance_paise, statement_check`.
- `p_rows`: an array, in file order, of `txn_date, amount_paise, direction, bank_ref, dedup_key, narration_raw, normalized_merchant, detected_type, confidence_score, resolution_type, resolved_category_name, suggested_category_id, closing_balance_paise, staging_meta`.
- Returns `{ "batch_id", "total", "new", "repeats", "waiting": [{ "batch_id", "rows" }] }`. `waiting` counts repeats that are still `pending` in an earlier upload.

Rules:
1. Take `pg_advisory_xact_lock` for the user first, so two uploads at once run one after the other.
2. Same `dedup_key` already stored for the user: a repeat. Store nothing and change nothing.
3. Otherwise, a row from before this change (its key does not start with `v2|`) with the same date, amount, direction and `closing_balance_paise`: a repeat. Give that old row the new key and reference, so it can match only once. Prefer one whose status is not `duplicate`.
4. Otherwise insert it as `pending`. Use the key as `upstream_txn_id`, and fill `merchant_raw` and `description_raw` as the upload route does today.
5. `import_batches.month` stays null for new uploads. `raw_count` is the total and `duplicate_count` the repeats. Status is `committed` if nothing is new, otherwise `reviewing`.

- [ ] **Step 1: Write the failing DB tests.** Build rows with `assignRowKeys`.
  - Rows 1 to 16 December, then 1 to 31 December: the second call reports the first part as repeats, and the table holds each row once. Repeat for a cut in the middle of a day.
  - Same, with the payee text masked in the second call: same result.
  - First part still `pending`: `waiting` names the first upload and the right count. First part `imported`: `waiting` is empty.
  - The same file twice: `new` is 0, status `committed`, no error.
  - Two identical rows without a reference in one file: both stored.
  - An old row (key `2026-11-05|2000|debit|UPI-SHOP`, balance 98000) is recognised and upgraded. Two old look-alikes match two new rows, one each.
  - Two calls started together with `Promise.all`: each row stored once.
  - Two users uploading the same rows do not affect each other.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL, function does not exist.
- [ ] **Step 3: Implement** the migration and the types.
- [ ] **Step 4: Run** it again. Expected: PASS.
- [ ] **Step 5: Commit** `feat: store each statement row once across uploads`

### Task 7: Upload without choosing a month

**Files:**
- Create: `lib/domain/statementStaging.ts`, `lib/domain/importMessages.ts`, a test beside each, `app/api/import/upload/route.test.ts`
- Modify: `app/api/import/upload/route.ts`, `components/import/StatementUpload.tsx`, `components/import/ImportsBankPanel.tsx`, `components/import/MonthlyBankImportButton.tsx`, `app/(app)/imports/page.tsx`, `app/(app)/monthly/page.tsx`
- Delete: `lib/import/normalizeMonth.ts` and its test; `buildImportDedupKey`, `upstreamTxnId`, `salaryUsesMonthlySalarySlot` and their tests in `statementImportCommit`

**Interfaces — Consumes:** Tasks 1, 2 and 6. **Produces:**
```ts
// statementStaging.ts
export type SalaryContext = { salaryPaiseByMonth: Record<string, number>; defaultSalaryPaise: number | null }; // keys "YYYY-MM"
export function looksLikeSalary(t: ParsedTransaction, ctx: SalaryContext): boolean;
export function buildStagingRows(p: ParsedStatement, ctx: SalaryContext & { categoryIdByName: Map<string, string> }): StagingRow[];
// importMessages.ts
export type UploadResult = { batchId: string; from: string; to: string; total: number; new: number; repeats: number;
  waiting: { batchId: string; rows: number }[]; check: StatementCheck };
export function uploadSummaryText(r: UploadResult): string;
export function statementCheckText(c: StatementCheck): string | null; // null when ok
```
`looksLikeSalary`: a credit that the parser already marked as salary (employer name), or whose text has the whole word "salary", or whose amount equals that month's salary. The default salary is used only when the month has none.

- [ ] **Step 1: Write the failing tests**

```ts
uploadSummaryText({ from: "2026-12-01", to: "2026-12-31", total: 57, new: 41, repeats: 16, … })
  // "1 Dec to 31 Dec 2026: 57 rows. 41 new, 16 already in Paisa."
uploadSummaryText({ …, total: 57, new: 0, repeats: 57 })
  // "1 Dec to 31 Dec 2026: nothing new. All 57 rows are already in Paisa."
statementCheckText({ status: "mismatch", differencePaise: 12050, rowsRead: 56, rowsListed: 57 })
  // "Some rows may be missing. The bank lists 57 rows and Paisa read 56. The balances differ by ₹120.50."
statementCheckText({ status: "mismatch", differencePaise: -12050, rowsRead: 56, rowsListed: null })
  // "Some rows may be missing. The balances differ by ₹120.50."
statementCheckText({ status: "unknown" })
  // "Paisa could not check this file for missing rows, because it has no summary."
statementCheckText({ status: "mismatch", differencePaise: 0, rowsRead: 55, rowsListed: 57 })
  // "Some rows may be missing. The bank lists 57 rows and Paisa read 55."
```
The rows sentence appears only when the two counts differ, and the balances sentence only when the difference is not zero.

  - `looksLikeSalary`: true for an equal amount with no employer set, and for "SALARY NOV"; false for a debit of the same amount, and for "SALARYMAN CAFE".
  - Route: an HDFC file with no transactions returns 400 `no_transactions`, and a file without `HDFC BANK` returns 400 `unsupported_bank`. Neither calls the stage function. A good file calls it once and returns `UploadResult`.
- [ ] **Step 2: Run** `npx vitest run`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - The route drops the `month` field, the pre-check and its separate inserts, and calls only `stage_statement_import`. The message for `no_transactions` is "No transactions found in this file."
  - The upload card drops the month field and the `defaultMonth` prop everywhere. After upload it shows the summary and check text. The review sheet opens only if `new > 0`. For each `waiting` entry show "12 rows from an earlier upload still need review." with a "Review them" button that opens that upload.
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: upload part or full statements without picking a month`

### Task 8: Save rows by their own date

**Files:**
- Create: `supabase/migrations/20261216120000_save_import.sql`, `tests/db/save-import.dbtest.ts`, `app/api/import/batches/[batchId]/commit/route.test.ts`
- Modify: `lib/domain/statementImportCommit.ts`, `app/api/import/batches/[batchId]/commit/route.ts`, `types/database.ts`

**Interfaces — Produces:**
```ts
// SQL: drop commit_statement_import_batch(uuid, uuid, date, uuid[]) and create
// commit_statement_import_batch(p_batch_id uuid, p_ids uuid[], p_salary_choices jsonb default '{}') returns jsonb
export type SalaryOutcome = "set" | "confirmed" | "kept" | "updated" | "extra_credit";
export type CommitOutcome =
  | { status: "saved"; saved: number; leftOut: number; waiting: number; salary: { month: string; outcome: SalaryOutcome }[] }
  | { status: "salary_choice_needed"; rows: { id: string; month: string; currentPaise: number; statementPaise: number }[] }
  | { status: "fund_name_needed"; ids: string[] }
  | { status: "month_closed"; months: string[] }
  | { status: "rows_not_found"; ids: string[] };
export async function commitStatementImportBatch(supabase: DbClient, p: {
  batchId: string; transactionIds: string[]; salaryChoices?: Record<string, "keep" | "use_statement"> }): Promise<CommitOutcome>;
```

Rules:
1. Lock the batch row. Check everything first and write nothing unless all checks pass. Order: `rows_not_found`, `month_closed`, `fund_name_needed`, `salary_choice_needed`. Closed months are checked only for rows that would write an entry.
2. Every entry's month is the first day of the row's own `txn_date` month.
3. Rows already `imported`, `skipped` or `duplicate` are ignored. Rows typed `pending` stay waiting. `ignore` and `own_transfer` become `skipped` and count as `leftOut`.
4. Expense, investment and credit entries are written as the current function does.
5. Salary rows, per month. Take the row that equals the set salary first, then the largest.
   - The month already has a saved statement salary row, or one was handled earlier in this save: `extra_credit`.
   - No salary set: `set`. Create `monthly_salary` and link it.
   - Same amount: `confirmed`. Write no entry.
   - Different amount: needs a choice. `keep` writes no entry. `use_statement` updates the salary, links it, and stores the old amount in `staging_meta.previous_salary_paise` (outcome `updated`).
   - Every handled salary row becomes `imported`. `staging_meta.salary_outcome` holds the outcome.
6. In the same transaction: batch status `committed` if no row is `pending`, otherwise `reviewing`; `committed_at = now()`; `imported_count` and `skipped_count` recounted; one `statement_import_commit` audit event.

- [ ] **Step 1: Write the failing DB tests**
  - One upload with rows on 31 Oct and 1 Nov creates entries in October and November.
  - Save 3 of 5 rows: the batch stays `reviewing` with `waiting: 2`. Saving the rest makes it `committed`.
  - **Part month then full month:** stage and save 1 to 16 December, then stage and save 1 to 31 December. Each entry exists once, and the December totals equal staging and saving the full file alone.
  - The same save twice: the second returns `saved: 0` and the entry count does not change.
  - Salary ₹85,000 set and the row is ₹85,000: `confirmed`, no extra credit, salary unchanged.
  - Salary ₹82,000 set and the row is ₹85,000: `salary_choice_needed` and nothing written, including the other ticked rows. Then `keep` leaves ₹82,000, and `use_statement` gives ₹85,000.
  - No salary set, employer credits of ₹4,500 on the 1st and ₹85,000 on the 4th: salary is ₹85,000 and ₹4,500 is an extra credit.
  - A salary-type row in a later upload, when the month already has one: `extra_credit`.
  - Rows in closed October and open November ticked together: `month_closed` with `["2026-10"]`, nothing written. November alone saves.
  - An investment without its fund name: `fund_name_needed`, nothing written.
  - Another user's batch id: `rows_not_found`, nothing written.
- [ ] **Step 2: Write the failing route tests.** `saved` → 200 and revalidates `/dashboard`, `/monthly`, `/imports`, `/portfolio`. The rest use the error envelope with the status as `code` and the payload in `details`: `salary_choice_needed` 409, `month_closed` 409, `fund_name_needed` 400, `rows_not_found` 404.
- [ ] **Step 3: Run** both suites. Expected: the new tests FAIL.
- [ ] **Step 4: Implement.** The route parses the body, calls the wrapper and maps the result. Remove its own salary and fund checks, batch update and audit insert.
- [ ] **Step 5: Run both.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: save statement rows by date, in parts, without double salary`

### Task 9: Undo and delete completely

**Files:**
- Modify: `lib/domain/statementImportUndo.ts`, `lib/domain/statementImportDelete.ts`, their tests, the undo route, `app/api/import/batches/[batchId]/route.ts` (DELETE), `types/database.ts`
- Create: `supabase/migrations/20261216130000_undo_delete_import.sql`, `tests/db/undo-import.dbtest.ts`

**Interfaces — Produces:**
```ts
// SQL: undo_statement_import_batch(p_batch_id uuid), delete_statement_import_batch(p_batch_id uuid), both returning jsonb
export type UndoOutcome =
  | { status: "done"; removed: number }
  | { status: "nothing_to_undo" }
  | { status: "too_late" }
  | { status: "month_closed"; months: string[] };
export async function undoStatementImportBatch(supabase: DbClient, batchId: string): Promise<UndoOutcome>;
export async function deleteStatementImportBatch(supabase: DbClient, batchId: string): Promise<UndoOutcome>;
```

Rules:
1. Undo works whenever `committed_at` is set, whatever the batch status. It is `too_late` 7 days after `committed_at`.
2. It removes every linked ledger row, then sets `imported` and `skipped` rows back to `pending`, clears their links and the two salary keys in `staging_meta`, and sets the batch to `reviewing` with `committed_at` null and counts 0. Old `duplicate` rows stay `duplicate`.
3. Salary: outcome `updated` goes back to the previous amount, and `set` (or an old linked salary row) is deleted, but only if the salary still equals the row's amount. Otherwise leave it.
4. Delete does the same removal and then deletes the batch. With nothing saved, it deletes at any age.
5. Audit actions keep their names, `statement_import_undo` and `statement_import_delete`, with the removed table and id pairs.

- [ ] **Step 1: Write the failing DB tests**
  - Undo a part-saved upload: its entries go, all its rows are `pending`, and month totals are as before the save.
  - Delete a part-saved upload, then upload the file again: every row is new, and saving gives the same totals once.
  - Undo after `updated` restores ₹82,000; after `set` removes the salary; after `confirmed` or `keep` leaves it.
  - Salary changed by hand to ₹87,000 after the save, then undo: ₹87,000 stays.
  - `committed_at` 8 days ago: `too_late` for undo and delete, nothing removed.
  - An affected month is closed: `month_closed`, nothing removed.
  - Deleting the first of two overlapping uploads leaves the second one's rows and entries untouched.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL.
- [ ] **Step 3: Implement.** Routes map `too_late` to 400 `undo_window_expired` with "Undo is only available within 7 days of saving.", and `month_closed` to 409 using `closedMonthMessage`. Both revalidate the same four paths as Task 8. Rewrite the two mocked unit tests to check the wrappers' mapping.
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `fix: undo and delete everything an upload saved`

### Task 10: Review part-saved uploads

**Files:**
- Create: `lib/domain/importReview.ts`, `lib/domain/importReview.test.ts`
- Modify: `components/import/ImportReviewDrawer.tsx`, `components/import/ImportsHistoryClient.tsx`, `app/api/import/batches/[batchId]/route.ts` (GET, PATCH), `app/(app)/imports/page.tsx`, `lib/domain/importMessages.ts` and its test

**Interfaces — Consumes:** `CommitOutcome` (Task 8), `loadClosedMonths`, `formatMonthLabel` (Task 4), `statementCheckText` (Task 7). **Produces:**
```ts
export type RowAccess = "editable" | "saved" | "left_out" | "repeat" | "month_closed";
export function rowAccess(row: { review_status: string; txn_date: string }, closedMonths: string[]): RowAccess;
export function canUndo(b: { committed_at: string | null }, now: Date): boolean;
export function canDelete(b: { committed_at: string | null; imported_count: number }, now: Date): boolean;
export function saveResultText(o: Extract<CommitOutcome, { status: "saved" }>): string; // importMessages.ts
```

- [ ] **Step 1: Write the failing tests:** `rowAccess` for each status, with a saved row in a closed month giving `saved`; `canUndo` at 6 and 8 days and when null; `canDelete` true at any age when nothing was saved; and:

```ts
saveResultText({ status: "saved", saved: 41, leftOut: 3, waiting: 12, salary: [{ month: "2026-11", outcome: "confirmed" }] })
  // "41 rows saved, 3 left out. 12 still waiting. Salary for November 2026 matches the statement."
saveResultText({ status: "saved", saved: 1, leftOut: 0, waiting: 0, salary: [{ month: "2026-11", outcome: "extra_credit" }] })
  // "1 row saved. November 2026 already has a salary, so the second one was added as extra credit."
```
- [ ] **Step 2: Run** `npx vitest run`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - GET also returns `closedMonths`. PATCH changes only `pending` rows, and returns 409 `row_not_editable` if any id was not updated, instead of skipping it silently.
  - Sheet title: "1 Nov to 30 Nov 2026 · 57 rows". Show `statementCheckText` at the top when not null.
  - Only `editable` rows can be ticked or changed. The others show "Saved", "Left out", "Already imported" or "October 2026 is closed". The save button shows while any row is editable.
  - On `salary_choice_needed`, show on that row "Your salary for November 2026 is ₹82,000. The statement shows ₹85,000." with "Keep ₹82,000" and "Use ₹85,000", then save again with the choice. This replaces the `confirm()` prompt.
  - The history table shows the date range in place of Month (the old month if there is no range), and "Part saved" when `reviewing` with `imported_count > 0`. Undo and Delete use `canUndo` and `canDelete`.
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: review and save uploads in parts`

### Task 11: Record the rules and prepare go-live

**Files:**
- Create: `supabase/checks/stage1-preflight.sql`
- Modify: `notes/decision-log.md`, `notes/bug-registry.md`, `notes/test-matrix.md`, `CLAUDE.md`

- [ ] **Step 1: Decision log**, one row each: rows are filed by their own date; a salary row confirms salary already set, and counts for the month it lands; row identity uses the bank reference and not the text; closed months are enforced in the database, and reopening reopens later months.
- [ ] **Step 2: Bug registry**, one row per fault fixed, naming its test.
- [ ] **Step 3: `CLAUDE.md`:** update the dedup invariant, the commit RPC signature, and the test commands (`npm run test:db`, `PAISA_STATEMENTS`). Leave the balance formula alone, because it does not change in this stage.
- [ ] **Step 4: Write the preflight script.** Select statements only. It reports: whether `imported_transactions_user_dedup_key_uniq` exists and which commit function signature is live; row counts of the four ledger tables and both import tables; imported entries whose month differs from their bank row's date, listed with date, month and amount; closed months. Test it in `migrations.dbtest.ts` by running it on a fresh database without errors.
- [ ] **Step 5: Run the gate and the `PAISA_STATEMENTS` run from Task 2.** Expected: PASS.
- [ ] **Step 6: Commit** `docs: record stage 1 rules and go-live check`
- [ ] **Step 7: Hand over to the owner, and stop.** The owner runs the preflight script in Supabase and shares the result. If old entries sit in the wrong month, list them and let the owner decide. Nothing is moved automatically. Only after the owner agrees: back up, apply the four migrations, deploy, then together check in the browser that the November file uploads as 57 rows, that a second upload says nothing is new, and that salary is not doubled. This is the first browser check, because the repo has no local Supabase settings.
