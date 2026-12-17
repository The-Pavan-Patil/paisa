# AI Sorting and Corrections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New payees are sorted by a decision model without being asked, any saved payment can be corrected, and a payee who is paid for different things asks each time.

**Architecture:** Part 1 adds one all-or-nothing database function that corrects saved payments, and a list on Monthly Entry that uses it. Part 2 stores the model's answer per payee, apart from the owner's choices. `sortRows` stays pure and reads stored answers. The open review sheet drives the asking in small rounds, and only a filter's output is ever sent.

**Tech Stack:** Next.js 15.3 App Router, TypeScript, Supabase Postgres, Zod 3, Vitest 3, OpenRouter's decisions API over `fetch`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-17-ai-sorting-design.md`. "Section n" below means that document.

**Two parts, shipped one after the other.** Part 1 is Tasks 1 to 4, on branch `feat/correct-saved-payments` from `feat/sorting-and-holdings`. Part 2 is Tasks 5 to 11, on branch `feat/ai-sorting` from Part 1. Stage 2A goes live before Part 1.

## Global Constraints

- End every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never commit a real statement, or any name, account number, UPI ID, mandate, reference or file name copied from one. The GitHub repo is public. Fixtures are invented.
- Tests never call the real AI service. Stub `fetch`. The only exception is the replay in Task 11, run by hand with the owner's agreement.
- Do not apply anything to the live database. Do not push unless the owner asks.
- Money is whole paise in `BIGINT`.
- Every user-owned table has RLS. Functions are `security invoker`, use `auth.uid()`, take no user id, are revoked from `public, anon` and granted to `authenticated`. References between user tables use `(user_id, id)`.
- Every destructive action writes an `audit_events` row in the same transaction.
- API errors use the envelope in `lib/http/error.ts`. No `any` without `// reason:`.
- Never edit an existing migration. New ones sort after `20261217110000`. Keep `types/database.ts` in step, by hand, in the same commit.
- `OPENROUTER_API_KEY` and `OPENROUTER_MODEL` are read on the server only. Never log a request or an answer.
- The sender's note never sorts a row and never leaves the app.
- Gate before every commit: `npx tsc --noEmit --incremental false && npx eslint . && npx vitest run && npm run test:db`.

## Review Focus

Each has a test in the task named.

1. An old payment counted in another month than its date, or whose category was renamed since: the list shows it in the month it counts in, under today's category name, and a correction keeps that month (Tasks 2 and 3).
2. More than 1,000 saved payments: "Also change" still finds all of them, although Supabase returns at most 1,000 rows at a time (Task 3).
3. The owner's name written as one word in a payee, such as "TESTUSER": it is not sent (Task 7).
4. A category of the owner's own with a phone number or their name in it, such as "Mum 9876543210": it is not offered to the model (Task 7).
5. The owner saves or closes the sheet while a question is on its way: no error, no further question, and nothing on the next screen changes (Task 8).

## File Map

| File | Responsibility |
|------|----------------|
| `supabase/migrations/20261218100000_correct_saved_payments.sql` (new) | The correction function |
| `lib/domain/savedPayments.ts`, `lib/queries/savedPayments.ts` (new) | A saved payment as the owner sees it, and loading them |
| `app/api/saved-payments/[id]/route.ts` (new) | Preview and save one correction |
| `components/month/StatementPayments.tsx`, `ChangePayment.tsx` (new) | The list on Monthly Entry, and the form in it |
| `components/import/SortFields.tsx`, `ModeChoices.tsx` (new) | Type, category and holding selects, and the three choices, shared by review and correction |
| `supabase/migrations/20261219100000_payee_modes_and_answers.sql` (new) | Modes, answers, the switch, the account holder's name |
| `supabase/migrations/20261219110000_save_payee_modes.sql` (new) | Save and correction with modes |
| `lib/sorting/payeeMode.ts` (new) | "Always" or "Ask each time" for a payee |
| `lib/ai/outgoing.ts` (new) | The only code that builds what leaves the app |
| `lib/ai/payeesToAsk.ts` (new) | Which payees the model is asked about |
| `lib/integrations/openrouter.ts` (new) | One question, one answer |
| `app/api/import/batches/[batchId]/ask/route.ts` (new) | One round of questions |
| `lib/domain/askLoop.ts` (new) | Rounds, waiting and stopping, run by the sheet |
| `lib/queries/payees.ts`, `app/api/payees/route.ts`, `components/settings/Payees.tsx` | Payees in Settings. They replace `payeeChoices.ts`, `app/api/payee-choices` and `RememberedPayees.tsx` |

---

## Part 1: Correct a saved payment

### Task 1: Keep which rule sorted a row

A correction may only offer "From now on" when a remembered payee would win next time (section 4). Saved rows do not record which rule sorted them, so this comes first.

**Files:**
- Modify: `lib/sorting/sortRows.ts`, `lib/domain/stagingMeta.ts`, `app/api/import/batches/[batchId]/route.ts`, `components/import/ImportReviewDrawer.tsx`, and their tests

**Interfaces — Produces:**
```ts
// lib/sorting/sortRows.ts
export type SortedBy = "owner" | "own_transfer" | "reversal" | "salary" | "sip" | "payee" | "known_name";
export type Sorted = { /* as today */ by: SortedBy | null };   // null: no rule applied
export function beatsPayee(by: SortedBy | null): boolean;       // own_transfer, reversal, salary, sip
export function currentType(type: ImportResolutionType): Sorted["type"]; // now exported
// lib/domain/stagingMeta.ts
export function stagingSortedBy(meta: unknown): SortedBy | null;
export function mergeChoice(existing: unknown, c: { chosen: boolean; remember: boolean; sortedBy: SortedBy | null }): Json;
// PATCH item gains: sorted_by: SortedBy | null
```

Rules:
1. `staging_meta.sorted_by` holds the rule under the owner's choice. When `sortedBy` is `"owner"`, `mergeChoice` keeps the stored value, because a reversal the owner changed is still a reversal.
2. `stagingSortedBy` falls back to `"own_transfer"` for a row without `sorted_by` whose `own_account` is true, otherwise to null.

- [ ] **Step 1: Write the failing tests**
```ts
// sortRows.test.ts, one row per rule, reusing the file's helpers
it("says which rule sorted a row", () => {
  const by = (rows: SortableRow[], ctx: Partial<SortContext> = {}) => sort(rows, ctx).map((s) => s.by);
  expect(by([debit(SWIGGY, 500, { chosen: { type: "expense", category: "Food", holdingId: null } })])).toEqual(["owner"]);
  expect(by([debit(SWIGGY, 500, { ownAccount: true })])).toEqual(["own_transfer"]);
  expect(by([debit(MANDATE, 5000)], { sips: [fund()] })).toEqual(["sip"]);
  expect(by([debit(SWIGGY)])).toEqual(["known_name"]);
  expect(by([debit("UPI-A FRIEND-F@EXAMPLE-EXMP0000001-400005-X")])).toEqual([null]);
});
// stagingMeta.test.ts
it("keeps the rule under the owner's choice", () => {
  const stored = { sorted_by: "reversal" };
  expect(mergeChoice(stored, { chosen: true, remember: false, sortedBy: "owner" })).toMatchObject({ sorted_by: "reversal" });
  expect(mergeChoice(stored, { chosen: false, remember: false, sortedBy: "sip" })).toMatchObject({ sorted_by: "sip" });
});
it("reads an own transfer from before rules were stored", () => {
  expect(stagingSortedBy({ own_account: true })).toBe("own_transfer");
  expect(stagingSortedBy({ own_account: false })).toBeNull();
});
```
  Also: reversal, salary and remembered payee give `"reversal"`, `"salary"` and `"payee"`; PATCH with `sorted_by: "sip"` stores it, and with an unknown value answers 400 `invalid_body`.
- [ ] **Step 2: Run** `npx vitest run lib/sorting lib/domain app/api/import`. Expected: FAIL, `by` is undefined.
- [ ] **Step 3: Implement.** The sheet sends `sorted_by: r.sorted.by`. Existing `toEqual` checks on `Sorted` gain `by`.
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: keep which rule sorted a statement row`

### Task 2: The correction function

**Files:**
- Create: `supabase/migrations/20261218100000_correct_saved_payments.sql`, `tests/db/correct-saved.dbtest.ts`
- Modify: `types/database.ts`

**Interfaces — Produces:** SQL
```sql
correct_saved_payments(
  p_id uuid, p_other_ids uuid[], p_type public.import_resolution_type,   -- expense | investment_debit | own_transfer | ignore
  p_category_id uuid, p_holding_id uuid, p_payee_key text, p_remember boolean
) returns jsonb
-- {status:'corrected', changed: int, closed_others: int} | {status:'not_found'} | {status:'month_closed', months: ['YYYY-MM']}
-- | {status:'category_needed'} | {status:'holding_needed'}
```

Rules:
1. It takes the lock `statement_import:<uid>` first, as save and undo do. Every check runs before any write.
2. `p_id` must be the user's own money-out row with status `imported` or `skipped`, otherwise `not_found`. Other ids that are not are passed over.
3. A row's month is the month of its linked entry. A row without an entry uses its own date. The month never changes.
4. If `p_id` is in a closed month, the answer is `month_closed` and nothing changes. Others in closed months are left alone and counted in `closed_others`.
5. An expense needs a category of this user with `is_expense`. An investment needs a holding of this user. Any other `p_type` raises `unsupported_type`.
6. Same kind of entry: update it in place. Another kind: delete the old entry and insert the new one, with the same columns `commit_statement_import_batch` writes. Own transfer and left out have no entry.
7. The statement row gets the new type, category name, holding, status (`imported` with an entry, `skipped` without), all five link columns and `payee_key`. Its `staging_meta` gets `chosen: true` and `remember: p_remember`, and keeps the rest. So an undo brings it back with the corrected choice, and a new save repeats it.
8. With `p_remember` and a payee key, the payee's `payee_choices` row is written as the save does. Without, it is left alone.
9. A row that already has this type, category and holding and is `chosen` counts as unchanged. If nothing changed at all, no audit event is written.
10. `imported_count` and `skipped_count` are counted again for every upload touched. `committed_at` stays, so a correction does not restart the 7 days for undo. No SIP payee is learned.
11. One audit event: `saved_payment_corrected`, entity `imported_transactions`, `p_id`. Old and new values list `id, month, amount_paise, type, category_id, holding_id, entry_table, entry_id` for each changed row.

- [ ] **Step 1: Write the failing DB tests**, using `stage`, `save`, `rowIds`, `ledger` and `addFund` from `tests/db/statements.ts`
```ts
// correct(user, id, { type, category?, holding?, others?, key?, remember? }) selects the function. remember is false unless given.

it("moves an expense to another category and keeps the entry", async () => {
  const before = await entries(user); // id, month, category, merchant_name, amount_paise
  expect(await correct(user, id, { type: "expense", category: travel })).toEqual({ status: "corrected", changed: 1, closed_others: 0 });
  expect(await entries(user)).toEqual([{ ...before[0], category: "Travel" }]);
});
it("changes nothing the second time", async () => {
  await correct(user, id, { type: "expense", category: travel });
  expect(await correct(user, id, { type: "expense", category: travel })).toEqual({ status: "corrected", changed: 0, closed_others: 0 });
  expect(await audits(user, "saved_payment_corrected")).toHaveLength(1);
});
it.each(["expense", "investment_debit", "own_transfer", "ignore"])("survives an undo as %s", async (type) => {
  await correct(user, id, { type, ...needs(type) }); // its category or holding
  const corrected = await ledger(db, user);
  await db.exec(user, `select public.undo_statement_import_batch('${batch}')`);
  expect(await ledger(db, user)).toEqual(EMPTY);
  expect(await rowOf(user, id)).toMatchObject({ review_status: "pending", resolution_type: type, staging_meta: { chosen: true } });
  await save(db, user, batch);
  expect(await ledger(db, user)).toEqual(corrected);
});
it("keeps the month an old entry counts in", async () => {
  await db.admin(`update public.expense_entries set month = '2026-11-01' where user_id = '${user}'`); // the row is dated 02/12/26
  await correct(user, id, { type: "investment_debit", holding: fund });
  expect((await ledger(db, user)).investments).toMatchObject([{ month: "2026-11" }]);
  await close(user, "2026-11-01");
  expect(await correct(user, id, { type: "ignore" })).toEqual({ status: "month_closed", months: ["2026-11"] });
});
```
  Also, one test each: every pair of the four kinds in both directions, with the ledger and the five link columns checked; three payments at once with one in a closed month → `changed: 2, closed_others: 1`; a closed month for `p_id` → ledger, choices and audit unchanged; another user's row → `not_found`; another user's category or holding → `category_needed`, `holding_needed`; a waiting row → `not_found`; `p_remember` writes one choice and without it an existing choice stays; upload counts follow a row from saved to left out and back, with `committed_at` unchanged; a corrected SIP-sized payment leaves `sip_payee_key` alone; a payment saved 8 days ago can be corrected.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL, function `correct_saved_payments` does not exist.
- [ ] **Step 3: Write the migration** and the types.
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: correct saved payments in the database`

### Task 3: Load and correct saved payments

**Files:**
- Create: `lib/domain/savedPayments.ts`, `lib/queries/savedPayments.ts`, `app/api/saved-payments/[id]/route.ts`, and a test for each
- Modify: `lib/http/revalidate.ts` (add `/analytics`), `tests/support/fake-postgrest.ts`

**Interfaces — Consumes:** `correct_saved_payments` (Task 2); `stagingSortedBy`, `beatsPayee` (Task 1); `readPayee`. **Produces:**
```ts
// lib/domain/savedPayments.ts
export type SavedType = "expense" | "investment_debit" | "own_transfer" | "ignore";
export type SavedPayment = {
  id: string; date: string; month: string; name: string; amountPaise: number;
  type: SavedType; categoryId: string | null; holdingId: string | null;
  payeeKey: string | null;
  canRemember: boolean; // it has a payee key, and no stronger rule sorted it
};
export function sortedTheSameWay(a: SavedPayment, b: SavedPayment): boolean; // payee key, type, category, holding
export const correctionSchema: z.ZodType<{ type: SavedType; categoryId: string | null; holdingId: string | null; remember: boolean; otherIds: string[] }>;
// lib/queries/savedPayments.ts
export async function loadMonthPayments(supabase: DbClient, userId: string, month: string): Promise<SavedPayment[]>; // oldest first
export async function loadSavedPayment(supabase: DbClient, userId: string, id: string): Promise<SavedPayment | null>;
export async function loadSameWay(supabase: DbClient, userId: string, payment: SavedPayment): Promise<{ ids: string[]; closed: number }>;
// GET  /api/saved-payments/[id] → { others: { ids: string[]; closed: number } }
// POST /api/saved-payments/[id], body correctionSchema → { changed: number; closedOthers: number }
```

Rules:
1. Only money-out rows with status `imported` or `skipped`. The type, category, holding and month come from the linked entry, not from the row's stored text, which can hold an old category name. Without an entry the type is `own_transfer` or `ignore`, and the month is the date's.
2. `loadMonthPayments` reads rows dated from one month before to one month after, then keeps those whose `month` matches.
3. `loadSameWay` works out every payee key from the bank text, because older rows have none stored. It reads in pages of 1,000 and looks entries up in groups of 100 ids. `ids` are in open months, `closed` counts the rest.
4. POST works `remember` down to false when `canRemember` is false. It passes on only those `otherIds` that `loadSameWay` still returns.
5. Answers: `not_found` → 404 "This payment is no longer saved. Reload the page."; `month_closed` → 409 with `closedMonthMessage`; `category_needed` → 400 "Choose a category."; `holding_needed` → 400 "Choose a holding.". A month closed between check and write (`closedMonthFromError`) is also 409. Success calls `revalidateImportPages()`.

- [ ] **Step 1: Write the failing tests**
```ts
it("shows an old payment in the month it counts in, under its category's name now", async () => {
  // row dated 2026-12-01, resolved_category_name "Transport"; its entry: month 2026-11-01, category c1, now called "Travel"
  expect(await loadMonthPayments(client, "u1", "2026-11")).toMatchObject([{ id: ROW, month: "2026-11", categoryId: "c1" }]);
  expect(await loadMonthPayments(client, "u1", "2026-12")).toEqual([]);
});
it("finds every payment of a payee among more than 1,000", async () => {
  // 1,201 saved rows: 1,200 of other payees, the matching one last, with payee_key null
  expect((await loadSameWay(client, "u1", payment)).ids).toEqual([LAST]);
});
it("leaves out payments sorted another way, waiting, or of another payee", async () => { /* ids: [] */ });
it("does not remember a payment that a SIP sorted", async () => {
  // staging_meta.sorted_by "sip", body remember: true → the function gets p_remember: false
});
```
  Also: a closed month's payment is counted and not listed; each answer in rule 5; a stale `otherIds` entry is not passed on; an id of another user → 404; signed out → 401.
- [ ] **Step 2: Run** `npx vitest run lib app/api/saved-payments`. Expected: FAIL, the modules do not exist.
- [ ] **Step 3: Implement.** The fake client gains `range`, `rpc` and Supabase's limit of 1,000 rows for a query without a range.
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: load and correct saved payments`

### Task 4: The list on Monthly Entry, and the notes for Part 1

**Files:**
- Create: `components/month/StatementPayments.tsx`, `components/month/ChangePayment.tsx`, `components/import/SortFields.tsx`, `components/import/ModeChoices.tsx`
- Modify: `app/(app)/monthly/page.tsx`, `components/import/ImportReviewRow.tsx`, `lib/domain/importMessages.ts` and test, `CLAUDE.md`, `notes/decision-log.md`, `notes/feature-registry.md`, `notes/test-matrix.md`

**Interfaces — Consumes:** Task 3. **Produces:**
```ts
// SortFields: the selects now inside ImportReviewRow, moved out unchanged
export function SortFields(p: { name: string; direction: "credit" | "debit"; value: { type: Sorted["type"]; category: string | null; holdingId: string | null };
  categories: CategoryRow[]; holdings: HoldingRow[]; disabled: boolean;
  onChange: (c: Partial<{ type: Sorted["type"]; category: string | null; holdingId: string | null }>) => void; onAddHolding?: () => void }): ReactNode;
// ModeChoices: one radio group
export function ModeChoices(p: { name: string; options: ModeChoice[]; value: ModeChoice; disabled: boolean; onChange: (m: ModeChoice) => void }): ReactNode;
// lib/domain/importMessages.ts
export type ModeChoice = "always" | "once" | "ask";
export const MODE_LABELS: Record<ModeChoice, string>; // "From now on", "Just this time", "Ask each time"
export function alsoChangeText(o: { open: number; closed: number }): string | null;
export function correctionResultText(r: { changed: number; closedOthers: number }): string;
```

Rules:
1. A third tab, "From statement", lists the month's payments: date, name, amount, how it is sorted, and "Change". In a closed month there is no "Change". The card above already offers to reopen it.
2. "Change" opens the form in the row. Below the selects it shows "From now on" (selected) and "Just this time". When `canRemember` is false, only the line "Only this payment changes." shows.
3. Opening the form loads the others. The tick "Also change 3 other payments" starts off. Part 2 changes that for AI answers.
4. Without its category or holding the form cannot be saved. An error keeps what was chosen. After a save the page refreshes and focus returns to that row's "Change".

- [ ] **Step 1: Write the failing tests**
```ts
it.each([
  [{ open: 3, closed: 0 }, "Also change 3 other payments"],
  [{ open: 1, closed: 0 }, "Also change 1 other payment"],
  [{ open: 3, closed: 2 }, "Also change 3 other payments. 2 more are in closed months and stay as they are."],
  [{ open: 0, closed: 1 }, "1 other payment is in a closed month and stays as it is."],
  [{ open: 0, closed: 0 }, null],
])("offers the other payments: %j", (others, text) => expect(alsoChangeText(others)).toBe(text));
it.each([
  [{ changed: 0, closedOthers: 0 }, "Nothing to change."],
  [{ changed: 1, closedOthers: 0 }, "1 payment changed."],
  [{ changed: 4, closedOthers: 2 }, "4 payments changed. 2 in closed months were not."],
])("says what a correction did: %j", (result, text) => expect(correctionResultText(result)).toBe(text));
```
- [ ] **Step 2: Run** `npx vitest run lib/domain`. Expected: FAIL, `alsoChangeText` is not defined.
- [ ] **Step 3: Implement.** With `open: 0` the text shows without a tick.
- [ ] **Step 4: Check in a browser** with a stubbed server: change Food to Travel; change an expense to an investment; undo a correction by correcting it again; a refused save; a closed month; keyboard only, and at 375 px wide. Check the review sheet once, because its selects moved.
- [ ] **Step 5: Update the notes.** `CLAUDE.md`: "through the commit RPC" becomes "through the commit RPC or `correct_saved_payments`", in both places. Decision log: saved payments can be corrected on Monthly Entry while their month is open, and why not only by undo. Feature registry and test matrix: one line each.
- [ ] **Step 6: Run the gate** and `npx next build`. Expected: PASS.
- [ ] **Step 7: Commit** `feat: correct saved payments on Monthly Entry`
- [ ] **Step 8: Hand over to the owner, and stop.** Part 1 can go live once stage 2A is: back up, apply the one migration, deploy, then correct one real payment together and check the month's totals.

---

## Part 2: AI sorting and "Ask each time"

Part 2 ships as a whole. From Task 5 until Task 10 the app does not work end to end.

### Task 5: Modes, answers and the functions that write them

**Files:**
- Create: `supabase/migrations/20261219100000_payee_modes_and_answers.sql`, `supabase/migrations/20261219110000_save_payee_modes.sql`, `tests/db/payee-modes.dbtest.ts`
- Modify: `types/database.ts`, `tests/db/holdings.dbtest.ts` (its `delete_payee_choice` tests move to `forget_payee`)

**Interfaces — Produces:**
- `profiles.ai_sorting boolean not null default false`; `import_batches.account_holder text`.
- `payee_choices.mode text check (mode in ('always', 'ask'))`. Null means the owner has not picked one. The migration sets `'always'` on every row that exists.
- `payee_answers`: `id, user_id, payee_key, label, kind ('category'|'investment'|'own_transfer'|'cannot_tell'|'removed'), category_id, confidence numeric(5,4), model, created_at`; unique `(user_id, payee_key)`. Money out only, so it has no direction. `category_id` is set exactly when `kind` is `category`, and deleting the category deletes the answer.
- `stage_statement_import(p_batch, p_rows)`: same signature, also stores `p_batch ->> 'account_holder'`.
- `commit_statement_import_batch`: same signature. A remembered row also stores `staging_meta ->> 'mode'`.
- `correct_saved_payments(…, p_remember boolean, p_mode text default null)`: the Task 2 function dropped and created again with one more argument. `staging_meta` gets `mode` as well.
- `set_payee_mode(p_direction text, p_payee_key text, p_mode text) returns jsonb`: `{status:'saved'}` or `{status:'not_found'}`.
- `forget_payee(p_direction text, p_payee_key text) returns jsonb`: `{status:'forgotten'}` or `{status:'not_found'}`. It replaces `delete_payee_choice`, which is dropped. Its entry in `types/database.ts` stays until Task 10 removes the route that calls it.

Rules:
1. When a choice is stored with no mode, the mode it already has stays. A mode the owner picked is only replaced by another the owner picked.
2. `set_payee_mode` on a payee that only the model sorted creates the owner's choice from that answer.
3. `forget_payee` deletes the choice. For money out it also leaves an answer of kind `removed`, so the model is never asked again. It writes one `payee_forgotten` audit event with the old choice and answer.

- [ ] **Step 1: Write the failing DB tests**
```ts
it("keeps the picked mode when a later save has none", async () => {
  // save with { chosen: true, remember: true, mode: "ask" }, Travel; then the same payee with mode null, Food
  expect(await choices(user)).toMatchObject([{ category: "Food", mode: "ask" }]);
});
it("never asks about a removed payee again", async () => {
  expect(await call(user, "forget_payee('debit', 'SHOP@EXAMPLE')")).toEqual({ status: "forgotten" });
  expect(await answers(user)).toMatchObject([{ payee_key: "SHOP@EXAMPLE", kind: "removed", category_id: null }]);
});
```
  Also: payees remembered before the migration (`createTestDb({ migrationsBefore: "20261219" })`) become `always`; a payee removed without any answer still gets `removed`, and one for money in gets none; deleting a category deletes its answers and leaves `removed` ones; `set_payee_mode` on an AI answer creates an expense choice with that category; another user can neither read nor change an answer, nor point one at another user's category; a new profile has `ai_sorting` false; the account holder is stored; a correction with `p_mode 'ask'` stores it, and without `p_mode` leaves the stored one.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL, relation "payee_answers" does not exist.
- [ ] **Step 3: Write the migrations.** Start each replaced function from its latest version and change only what is listed above: `stage_statement_import` from `20261216110000`, `commit_statement_import_batch` from `20261217110000`, `correct_saved_payments` from Task 2.
- [ ] **Step 4: Run the gate.** Expected: PASS, including every earlier save, undo and correction test.
- [ ] **Step 5: Commit** `feat: store payee modes and AI answers`

### Task 6: The new order of rules

**Files:**
- Create: `lib/sorting/payeeMode.ts` and test
- Modify: `lib/sorting/sortRows.ts` and test, `lib/queries/sortContext.ts` and test, `tests/db/statements.ts` (`CONTEXT` gains `ai`)

**Interfaces — Consumes:** the tables of Task 5. **Produces:**
```ts
// lib/sorting/payeeMode.ts
export type PayeeMode = "always" | "ask";
export type AnswerKind = "category" | "investment" | "own_transfer" | "cannot_tell" | "removed";
export type AiContext = { on: boolean; answers: { payeeKey: string; kind: AnswerKind; category: string | null }[] };
export function payeeMode(p: { direction: "credit" | "debit"; payeeKey: string; picked: PayeeMode | null }, ai: AiContext): PayeeMode;
// lib/sorting/sortRows.ts
export type SortedBy = /* as Task 1 */ | "ai";
export type SortContext = { /* as today */ ai: AiContext; choices: { /* as today */ mode: PayeeMode | null }[] };
```

Rules:
1. `payeeMode`, first that applies: the picked mode; money in → always; AI off → always; `wellKnown(payeeKey)` finds a name → always; the answer is `category`, `investment` or `own_transfer` → always; otherwise ask.
2. `sortRows` follows the table in section 1. Step 6 gives the stored type, category and holding with `sure: false`, `by: "payee"` and the reason "Last time: Travel". Without a category the reason uses `ROW_TYPE_LABELS`: "Last time: Investment".
3. Step 8 applies to money out with an answer of kind `category`: an expense, `sure: true`, `by: "ai"`, reason "Sorted by AI". Every other kind is no guess.
4. `loadSortContext` reads each choice's `mode`. It reads answers only while `profiles.ai_sorting` is true. With it off, `ai` is `{ on: false, answers: [] }`, so stored answers sort nothing. A failed lookup throws, as for the others.

- [ ] **Step 1: Write the failing tests**
```ts
const FRIEND = "UPI-A FRIEND-F@EXAMPLE-EXMP0000001-400005-X";
const answer = (kind: AnswerKind, category: string | null = null): AiContext => ({ on: true, answers: [{ payeeKey: "A FRIEND", kind, category }] });
const friend = (mode: PayeeMode | null) => ({ direction: "debit" as const, payeeKey: "A FRIEND", type: "expense" as const, category: "Travel", holdingId: null, mode });

it("never applies an Ask each time payee by itself", () => {
  const last = { ...PENDING, type: "expense", category: "Travel", sure: false, by: "payee", reason: "Last time: Travel" };
  expect(sort([debit(FRIEND)], { choices: [friend("ask")], ai: answer("category", "Food") })).toEqual([last]);
  expect(sort([debit(FRIEND)], { choices: [friend(null)], ai: answer("cannot_tell") })).toEqual([last]);
});
it("puts the owner's choice before the model's answer", () => {
  expect(sort([debit(FRIEND)], { choices: [friend("always")], ai: answer("category", "Food") })[0]).toMatchObject({ category: "Travel", by: "payee", sure: true });
});
it("applies the model's category, and nothing else it says", () => {
  expect(sort([debit(FRIEND)], { ai: answer("category", "Food") })).toEqual([
    { ...PENDING, type: "expense", category: "Food", sure: true, by: "ai", reason: "Sorted by AI" },
  ]);
  for (const kind of ["investment", "own_transfer", "cannot_tell", "removed"] as const)
    expect(sort([debit(FRIEND)], { ai: answer(kind) })).toEqual([PENDING]);
  expect(sort([credit(FRIEND)], { ai: answer("category", "Food") })).toEqual([PENDING]);
});
// payeeMode.test.ts
it.each([
  ["picked ask beats a well-known name", { direction: "debit", payeeKey: "SWIGGY LIMITED", picked: "ask" }, ON, "ask"],
  ["money in", { direction: "credit", payeeKey: "A FRIEND", picked: null }, ON, "always"],
  ["AI off", { direction: "debit", payeeKey: "A FRIEND", picked: null }, OFF, "always"],
  ["a well-known name", { direction: "debit", payeeKey: "SWIGGY LIMITED", picked: null }, ON, "always"],
  ["nothing known", { direction: "debit", payeeKey: "A FRIEND", picked: null }, ON, "ask"],
])("%s", (_name, payee, ai, mode) => expect(payeeMode(payee, ai)).toBe(mode));
```
  Also: the five answer kinds with nothing picked (three always, two ask); a SIP and an own transfer still win over a stored answer; `loadSortContext` with the switch off returns no answers although the table has some.
- [ ] **Step 2: Run** `npx vitest run lib/sorting lib/queries`. Expected: FAIL, `payeeMode` does not exist.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: sort by stored AI answers and Ask each time`

### Task 7: What leaves the app, and one question

**Files:**
- Create: `lib/ai/outgoing.ts`, `lib/ai/payeesToAsk.ts`, `lib/integrations/openrouter.ts`, and a test for each
- Modify: `.env.example` (`OPENROUTER_API_KEY=`, `OPENROUTER_MODEL=perplexity/pplx-decider-v1.3:free`, both under server-only)

**Interfaces — Consumes:** `sortRows`, `payeeMode`, `readPayee`, `wellKnown`. **Produces:**
```ts
// lib/ai/outgoing.ts
export type OutgoingFacts = {
  money: "out"; how: "UPI" | "IMPS" | "NEFT" | "card at a shop" | "automatic debit mandate";
  amount_rupees_about: number; day_of_month: number; other_party: string; paid_by_shop_qr: boolean; payments_like_this_in_statement: number;
};
export function outgoingFacts(rows: SortableRow[], ownNames: string[]): OutgoingFacts | null; // rows of one payee; null: do not send
export type Option = { label: string; description: string; kind: AnswerKind; categoryId: string | null };
export function answerOptions(categories: { id: string; name: string }[], ownNames: string[]): Option[];
// lib/ai/payeesToAsk.ts
export type PayeeToAsk = { payeeKey: string; label: string; facts: OutgoingFacts };
export function payeesToAsk(waiting: SortableRow[], sorted: Map<string, Sorted>, ctx: SortContext, ownNames: string[]): PayeeToAsk[];
// lib/integrations/openrouter.ts
export type Decision = { status: "answered"; choice: string; confidence: number } | { status: "bad_answer" | "busy" | "unavailable" };
export function aiReady(): boolean; // a key is set
export function aiModel(): string;  // OPENROUTER_MODEL, or the default above when it is empty
export async function decide(p: { facts: OutgoingFacts; criteria: Record<string, string> }): Promise<Decision>;
```

Rules for `outgoingFacts`:
1. Only UPI, IMPS, NEFT, POS and ACH texts are recognised. Any other text gives null, because the bank can put a note or a name anywhere in it.
2. The name comes from `readPayee`: its `name`, or for POS and ACH its `key` without the first word. Words with a digit, masked parts and words of the owner's name are dropped. A word also counts as the owner's when it contains a word of their name of four or more letters, or is their whole name written together.
3. Null when no word is left, when `ownNames` has no letters in it, or when the name still holds an `@` or four digits in a row.
4. Amount and day come from the latest row. The amount is rounded to two digits: 1,794 → 1,800; 45 → 45; 1,23,456 → 1,20,000. The count is the number of rows given.
5. `paid_by_shop_qr` is read from the start of the UPI ID, which itself never leaves: `paytmqr`, `paytm-`, `paytm.`, `bharatpe`, `q` and six digits, `gpay-` and a digit, `phonepemerchant`, `mab.`, `vyapar`, `getepay`, `razorpay`, `rzp`, `payu`, `cashfree`, `ezetap`, `pinelabs`, `billdesk`.

Rules for the rest:
6. `answerOptions`: the owner's expense categories, then "Investment", "Own transfer" and "Cannot tell". Left out: "Other" in any case, a category named like one of those three, and one whose name has an `@`, four digits in a row or a word of the owner's name. The owner's own categories get the description "Spending the owner calls this". The others, as tested:

| Label | Description |
|---|---|
| Food | Eating out, food delivery, groceries, tea stalls |
| Travel | Cabs, fuel, trains, flights, hotels, tolls, parking |
| Rent | Monthly house rent |
| Utilities | Electricity, water, gas, phone, internet, building maintenance |
| Shopping | Clothes, electronics, household goods, online shopping |
| Health | Doctors, medicines, hospitals, gym |
| Entertainment | Films, events, games |
| Subscriptions | Recurring digital services |
| Insurance | Insurance premiums |
| Loan EMI | Loan instalments |
| Credit card | Paying a credit card bill |
| Cash | Cash withdrawn |
| Bank charges | Fees the bank takes |
| Investment | Mutual funds, SIPs, shares, gold, fixed deposits |
| Own transfer | Moved to the owner's own other account |
| Cannot tell | The facts do not show what it was for, for example an unnamed person |

7. `payeesToAsk`: waiting money-out rows, grouped by payee key, when the payee has no stored answer of any kind, no picked mode, no well-known name, and `outgoingFacts` is not null. Rows count when `by` is null, `"payee"` or `"owner"`, and not when they are between the owner's accounts. Payees with a row that still has no guess come first.
8. `decide` posts to `https://openrouter.ai/api/v1/decisions` with `cache: "no-store"` and a 25-second timeout. The body is exactly `{ model, state: facts, provider: { zdr: true, data_collection: "deny" }, questions: { kind: { type: "choice", instructions, criteria } } }`. The only headers are content type and authorization.
9. `instructions`: "One payee in a salaried person's Indian bank statement. Pick what the payment was for. Use only the facts given. If they do not show it, pick 'Cannot tell' instead of guessing."
10. 429, 5xx, a timeout or no connection → `busy`. No key or any other error → `unavailable`, and without a key nothing is sent. A reply whose `answers.kind` is not a `choice` from `criteria` → `bad_answer`. A missing `confidence` is taken from `probabilities[choice]`, or is 0.

- [ ] **Step 1: Write the failing tests**
```ts
const OWN = ["MR TEST USER"];
it.each([
  ["UPI", "UPI-CORNER SHOP-PAYTMQR281005@EXAMPLE-EXMP0000001-400005123456-LUNCH WITH RAVI", { how: "UPI", other_party: "CORNER SHOP", paid_by_shop_qr: true }],
  ["masked UPI", "UPI-CORNER SHOP-XXXXXX4321@EXAMPLE-EXMP0000001-400005123456-LUNCH", { how: "UPI", other_party: "CORNER SHOP", paid_by_shop_qr: false }],
  ["IMPS", "IMPS-400005123456-A FRIEND-EXMP-XXXXXXX1234-TRIP", { how: "IMPS", other_party: "A FRIEND" }],
  ["NEFT", "NEFT DR-EXMP0000001-EXAMPLE LANDLORD-RENT DEC-EXMPN12345678", { how: "NEFT", other_party: "EXAMPLE LANDLORD" }],
  ["card", "POS 400000XXXXXX1234 12345678 05NOV26 10:15:30 PUNE CORNER BAKERY", { how: "card at a shop", other_party: "PUNE CORNER BAKERY" }],
  ["ACH", "ACH D- EXAMPLE AMC-ABC1234567", { how: "automatic debit mandate", other_party: "EXAMPLE AMC" }],
])("sends only safe facts for %s", (_name, text, expected) => {
  const facts = outgoingFacts([debit(text, 1794)], OWN)!;
  expect(facts).toMatchObject({ ...expected, money: "out", amount_rupees_about: 1800, day_of_month: 5 });
  const sent = JSON.stringify({ ...facts, amount_rupees_about: 0 });
  expect(sent).not.toMatch(/@|\d{3,}|X{2,}|EXMP|1794|2026|LUNCH|RAVI|TRIP|RENT|USER/);
});
it.each([
  ["the owner's own name", "UPI-TEST USER-T@EXAMPLE-EXMP0000001-400005-X"],
  ["it written as one word", "UPI-TESTUSER-T@EXAMPLE-EXMP0000001-400005-X"],
  ["a hidden name", "UPI-XXXXXXXX-T@EXAMPLE-EXMP0000001-400005-X"],
  ["a phone number as the name", "UPI-9876543210-T@EXAMPLE-EXMP0000001-400005-X"],
  ["a layout it does not know", "50100012345678-TPT-DINNER WITH RAVI-A FRIEND"],
])("sends nothing for %s", (_name, text) => expect(outgoingFacts([debit(text)], OWN)).toBeNull());
it("sends nothing when the owner's name is not known", () => expect(outgoingFacts([debit(SWIGGY)], ["", " "])).toBeNull());
it("offers only safe categories", () => {
  const names = ["Food", "other", "Pets", "Mum 9876543210", "User's trips", "Investment"];
  const labels = answerOptions(names.map((name, i) => ({ id: `c${i}`, name })), OWN).map((o) => o.label);
  expect(labels).toEqual(["Food", "Pets", "Investment", "Own transfer", "Cannot tell"]);
});
```
  For `payeesToAsk`: two rows of one payee → asked once with a count of 2; a stored `cannot_tell` or `removed`, a picked mode, money in, a SIP and an own transfer → not asked; a payee the owner sorted with no mode → asked, after those still without a guess. For `decide`, with `fetch` stubbed: the exact body and headers; 429, 503 and a timeout → busy; 401, 402 and 404 → unavailable; `type: "refusal"` and a choice not offered → bad_answer; no key → unavailable and `fetch` not called.
- [ ] **Step 2: Run** `npx vitest run lib/ai lib/integrations`. Expected: FAIL, the modules do not exist.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: ask a decision model about one payee`

### Task 8: Rounds of questions, the switch and the account holder

**Files:**
- Create: `app/api/import/batches/[batchId]/ask/route.ts`, `lib/domain/askLoop.ts`, `lib/queries/importRows.ts` (`toSortable` and `loadCategories`, moved out of the review route), and tests for the first two
- Modify: `app/api/import/batches/[batchId]/route.ts`, `app/api/import/upload/route.ts`, `app/actions/profile.ts`, `lib/domain/stagingMeta.ts`, and tests, `tests/support/fake-postgrest.ts` (`upsert`)

**Interfaces — Consumes:** Tasks 5 to 7. **Produces:**
```ts
// POST /api/import/batches/[batchId]/ask, body { skip: string[] } → AskRound
export type AskRound = { status: "ok" | "busy" | "unavailable" | "no_name" | "off"; answered: number; skip: string[]; left: number };
// lib/domain/askLoop.ts
export type AskProgress = { state: "working" | "done" | "stopped" | "no_name"; left: number };
export async function runAskLoop(p: {
  ask: (skip: string[]) => Promise<AskRound>; onAnswers: () => Promise<void>; onProgress: (p: AskProgress) => void;
  wait: (ms: number) => Promise<void>; signal: AbortSignal;
}): Promise<void>;
// GET review gains
//   ai: { on: boolean; ready: boolean; newPayees: number }, and per row mode: PayeeMode | null
// PATCH item gains mode: PayeeMode | null
export async function setAiSorting(on: boolean): Promise<{ ok: boolean }>;        // app/actions/profile.ts
// lib/domain/stagingMeta.ts
export function isSortedByAi(meta: unknown): boolean;                             // sorted_by is "ai" and not chosen
export function mergeChoice(existing: unknown, c: { chosen: boolean; remember: boolean; mode: PayeeMode | null; sortedBy: SortedBy | null }): Json;
```

Rules:
1. A round answers, in this order: 404 for another user's upload; `off` when `ai_sorting` is false; `unavailable` without a key; `no_name` when neither the upload's `account_holder` nor `profiles.full_name` is known. In none of these is anything sent.
2. Otherwise it works out `payeesToAsk` afresh, leaves out `skip`, and asks about the first 3 at once. Each answer is stored as it arrives, with its confidence and the model's name, and `on conflict do nothing`, so a payee removed meanwhile stays removed. `maxDuration` is 60.
3. A `bad_answer`, or an answer that cannot be stored because its category is gone, adds the payee to `skip`. `busy` and `unavailable` do not. The round's status is `unavailable` or `busy` if any question ended so, else `ok`. `left` counts payees without an answer, including `skip`.
4. The loop runs rounds until `left` equals the number skipped: `done` when both are 0, else `stopped`. It calls `onAnswers` after a round with answers. After a busy round or a lost connection it waits 15 seconds, then 30, and stops at the third in a row without an answer. `unavailable`, `off` and `no_name` stop at once. After `signal` aborts it calls nothing again, not even when a question is on its way.
5. `newPayees` is 0 when there is nothing to ask about. A row's `mode` is `payeeMode` for its payee, or null when `payeeKey` is null or `beatsPayee` is true of its rule. The rule under a chosen row is `stagingSortedBy`.
6. The upload passes `account_holder: parsed.accountHolder || null`.

- [ ] **Step 1: Write the failing tests**
```ts
const round = (over: Partial<AskRound> = {}): AskRound => ({ status: "ok", answered: 0, skip: [], left: 0, ...over });
it("goes on after a busy round, and stops after three in a row", async () => {
  // rounds: busy, ok with 3 answers and 2 left, busy, busy, busy
  expect(waits).toEqual([15_000, 15_000, 30_000]);
  expect(progress.at(-1)).toEqual({ state: "stopped", left: 2 });
});
it("does nothing more once the sheet is closed", async () => {
  // abort while ask() is pending, then resolve it with 3 answers
  expect(onAnswers).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledTimes(1);
});
it("does not ask again about a payee with a bad answer, and still finishes the others", async () => {
  // 4 payees, the first always bad_answer → second round: body skip [first]; last progress { state: "stopped", left: 1 }
});
```
  For the route, with `decide` stubbed: each case of rule 1 sends nothing; 5 new payees → 3 asked, `left: 2`; one `busy` among three → the other two are stored; "Cannot tell" is stored as `cannot_tell`; a category deleted meanwhile → skipped, not stored; a payee with an answer is never asked again. For GET: `ai` and `mode` as in rule 5. For PATCH: `mode` is stored, `sorted_by: "ai"` is kept with `chosen: false`, and `isSortedByAi` is false once the row is chosen. For the upload: the holder's name is passed on.
- [ ] **Step 2: Run** `npx vitest run lib app`. Expected: FAIL, the route does not exist.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: sort new payees with AI after an upload`

### Task 9: The review sheet

**Files:**
- Modify: `lib/domain/reviewEdits.ts`, `lib/domain/stagingMeta.ts`, `lib/domain/importMessages.ts`, and tests, `components/import/ImportReviewDrawer.tsx`, `components/import/ImportReviewRow.tsx`

**Interfaces — Consumes:** Task 8, `ModeChoices` (Task 4). **Produces:**
```ts
export type RowState = { checked; type; category; holdingId; chosen; filled; /* as today */ mode: ModeChoice | null }; // null: not picked. Replaces `remember`
export type ReviewRow = { /* as today */ mode: PayeeMode | null }; // how the payee is treated now
export function modeOptions(row: Pick<ReviewRow, "mode" | "state">): ModeChoice[]; // ["always", "once", "ask"], or ["once"]
export function modeOf(row: Pick<ReviewRow, "mode" | "state">): ModeChoice;        // picked, else the payee's, else "once"
/** After answers arrived: rows the owner touched keep their place and what they were sorted as. */
export function keepTouched<T extends { id: string; group: ReviewGroup; sorted: Sorted | null }>(prev: T[], next: T[], edits: Record<string, RowState>): T[];
// lib/domain/stagingMeta.ts: chosen and not remembered → "once"; remembered → the stored mode, or null
export function stagingChoice(meta: unknown): { chosen: boolean; mode: ModeChoice | null };
// lib/domain/importMessages.ts
export function aiProgressText(p: AskProgress): string | null;
```

Rules:
1. The three choices replace the Remember tick, on rows the owner decided. Only "Just this time" applies to a salary, and when the row's `mode` is null. Then the line "Only this payment changes." shows instead.
2. `applyChoice` fills other rows of the same payee and direction that are untouched, in any group, when their rule is null, `payee`, `known_name` or `ai`. "From now on" ticks them, except investments. "Ask each time" fills them and leaves them unticked. "Just this time" fills nothing and puts filled rows back.
3. A filled row that is unticked counts as "needs you" in `reviewCounts`, in any group. Ticking it makes it `chosen`.
4. A waiting "Ask each time" row shows "Last time: Travel". Ticking it keeps that.
5. PATCH sends `remember: chosen && modeOf(r) !== "once"`, and `mode` only when the owner picked "always" or "ask".
6. The badge "AI" shows on a row sorted by the model that the owner has not changed, and on a saved row with `isSortedByAi`.
7. With AI on, the loop starts when the sheet opens, which it does by itself after an upload, and stops when it closes. Save stays enabled. The line above the groups uses `aiProgressText`. With AI off, a key set and `newPayees` above 0, it offers: "Let AI sort new payees? Paisa sends each payee's name, the rounded amount, the day of the month, how it was paid, how many payments there were, and your category names. Never UPI IDs, account numbers, notes or your own name." with "Turn on". With AI on and no key, it says what `stopped` says.

- [ ] **Step 1: Write the failing tests**
```ts
const AI: Sorted = { ...FOOD, by: "ai", reason: "Sorted by AI" };
it("corrects every AI row of a payee at once, with From now on", () => {
  const rows = [row("a", AI, { mode: "always" }), row("b", AI, { mode: "always" })];
  expect(after(rows, ["a", { category: "Travel" }]).b).toMatchObject({ category: "Travel", checked: true, chosen: true });
});
it("fills but does not tick the others with Ask each time", () => {
  const friend = [row("a", PENDING, { mode: "ask" }), row("b", PENDING, { mode: "ask" })];
  expect(after(friend, ["a", asFood]).b).toMatchObject({ category: "Food", checked: false, chosen: false, filled: true });
  const shop = [row("a", AI, { mode: "always" }), row("b", AI, { mode: "always" })];
  expect(after(shop, ["a", { mode: "ask" }], ["a", { category: "Travel" }]).b).toMatchObject({ category: "Travel", checked: false });
});
it("leaves the others alone with Just this time", () => {
  const rows = [row("a", AI, { mode: "always" }), row("b", AI, { mode: "always" })];
  expect(after(rows, ["a", { mode: "once" }], ["a", { category: "Travel" }]).b).toEqual(rows[1]!.state);
});
it("follows the payee until the owner picks", () => {
  const state = { ...row("a").state, chosen: true, type: "expense" as const };
  expect(modeOf({ mode: "ask", state })).toBe("ask");
  expect(modeOf({ mode: "always", state })).toBe("always");              // the model answered later
  expect(modeOf({ mode: "always", state: { ...state, mode: "ask" } })).toBe("ask");
  expect(modeOptions({ mode: null, state })).toEqual(["once"]);
});
it.each([
  [{ state: "working", left: 12 }, "Sorting 12 new payees…"],
  [{ state: "working", left: 1 }, "Sorting 1 new payee…"],
  [{ state: "stopped", left: 12 }, "12 payees could not be sorted by AI."],
  [{ state: "no_name", left: 3 }, "3 payees could not be sorted by AI, because Paisa does not know your name. Add it in Settings."],
  [{ state: "done", left: 0 }, null],
])("says how the sorting goes: %j", (p, text) => expect(aiProgressText(p as AskProgress)).toBe(text));
```
  Also: `keepTouched` keeps the group and `sorted` of a row in `edits` while its `mode` is updated, and takes the new ones for the rest; a row of rule `sip` or `reversal` is never filled; rule 3; "Last time" ticked → chosen. Today's test that a row outside Needs you is left alone changes: a `known_name` row is now filled in.
- [ ] **Step 2: Run** `npx vitest run lib/domain`. Expected: FAIL, `modeOf` is not defined.
- [ ] **Step 3: Implement.** `keepTouched` is used only for reloads from the loop. A reload after adding a holding or updating a SIP takes everything new, as today.
- [ ] **Step 4: Check in a browser** with a stubbed server: rows move to Ready as answers arrive; correct an AI row for each of the three choices; tick a "Last time" row; save while it is still sorting; a busy service; turn it on from the offer; keyboard only, and at 375 px wide.
- [ ] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: review AI answers and choose how a payee is remembered`

### Task 10: Corrections and Settings

**Files:**
- Create: `lib/queries/payees.ts`, `app/api/payees/route.ts`, `components/settings/Payees.tsx`, `components/settings/AiSortingSwitch.tsx`, and tests for the first two
- Delete: `lib/queries/payeeChoices.ts`, `app/api/payee-choices/`, `components/settings/RememberedPayees.tsx`, and their tests
- Modify: `lib/domain/savedPayments.ts`, `lib/queries/savedPayments.ts`, `lib/queries/sortContext.ts`, `app/api/saved-payments/[id]/route.ts`, and tests, `types/database.ts`, `components/month/*`, `app/(app)/monthly/page.tsx`, `app/(app)/settings/page.tsx`

**Interfaces — Consumes:** `set_payee_mode`, `forget_payee`, `p_mode` (Task 5), `payeeMode`, `AiContext` (Task 6), `isSortedByAi`, `setAiSorting` (Task 8). **Produces:**
```ts
export type SavedPayment = { /* as Task 3, without canRemember */ byAi: boolean; mode: PayeeMode | null }; // null: only "Just this time"
export async function loadAiContext(supabase: DbClient, userId: string): Promise<AiContext>; // lib/queries/sortContext.ts, moved out of loadSortContext
// GET  /api/saved-payments/[id] → { others: { ids: string[]; closed: number; allByAi: boolean } }
// POST body gains mode: PayeeMode | null
export type Payee = { direction: "credit" | "debit"; payeeKey: string; label: string; sortedAs: string; mode: PayeeMode; byAi: boolean };
export async function loadPayees(supabase: DbClient, userId: string): Promise<Payee[]>; // by label
// PATCH  /api/payees, body { direction, payeeKey, mode } · DELETE /api/payees, body { direction, payeeKey }
```

Rules:
1. The correction form offers the three choices, with the payee's mode selected. `mode` is sent only when the owner picked one.
2. "Also change 3 other payments" starts ticked when there are others and the model sorted every one of them, otherwise off.
3. The "From statement" list shows the "AI" badge and a filter, "Sorted by AI", with its count. With nothing sorted by AI the filter is not shown.
4. Settings lists every payee the owner sorted, and those the model gave a category while AI is on. "AI" shows only when there is no choice of the owner's. A payee with both appears once, as the owner sorted it. Each can be switched between "Always" and "Ask each time", or removed. Investment, own transfer, cannot tell and removed answers are not listed by themselves.
5. The switch "Sort new payees with AI" has the sentence of Task 9, rule 7, under it. Without a key it is disabled and says "Not set up on this server."

- [ ] **Step 1: Write the failing tests**
```ts
it("lists the owner's payees and the model's, each once", async () => {
  expect(await loadPayees(client, "u1")).toEqual([
    { direction: "debit", payeeKey: "A FRIEND", label: "A Friend", sortedAs: "Expense · Travel", mode: "ask", byAi: false },
    { direction: "debit", payeeKey: "CORNER SHOP", label: "Corner Shop", sortedAs: "Expense · Food", mode: "always", byAi: true },
  ]); // A FRIEND also has a stored cannot_tell answer. EXAMPLE AMC has only an investment answer, so it is not listed
});
```
  Also: with AI off the model's payees are not listed; PATCH and DELETE call their function and answer 404 for `not_found`; GET of a correction gives `allByAi` true only when every other was; POST passes `p_mode`, and null when none was picked; a corrected AI payment has `byAi` false.
- [ ] **Step 2: Run** `npx vitest run lib app`. Expected: FAIL, `lib/queries/payees` does not exist.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Check in a browser** with a stubbed server: filter by AI, correct one with its others, switch a payee to "Ask each time", remove one, turn the switch off and on; keyboard only, and at 375 px wide.
- [ ] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: correct AI answers and manage payees in Settings`

### Task 11: The whole flow, the notes and go-live

**Files:**
- Create: `tests/local/ai-sorting.test.ts`
- Modify: `tests/db/sort-and-save.dbtest.ts`, `CLAUDE.md`, `notes/decision-log.md`, `notes/feature-registry.md`, `notes/test-matrix.md`, `notes/known-gaps.md`

- [ ] **Step 1: Write the flow tests** on a real Postgres. Extend `upload` in `sort-and-save.dbtest.ts` so a row can be saved with a choice and a mode, and store answers directly instead of asking.
```ts
it("asks about a friend each time, and leaves last month alone", async () => {
  // AI on, answer cannot_tell. October: FRIEND ₹300 saved as Travel, no mode picked
  expect(november.of(FRIEND)).toMatchObject({ category: "Travel", sure: false, reason: "Last time: Travel" });
  // saved as Food
  expect(await spent(user)).toEqual([{ month: "2026-10", category: "Travel" }, { month: "2026-11", category: "Food" }]);
});
it("does not bring a corrected AI answer back", async () => {
  // answer Food. October saved as sorted, then corrected to Travel with p_remember true
  expect(await spent(user)).toEqual([{ month: "2026-10", category: "Travel" }]);
  expect(november.of(SHOP)).toMatchObject({ category: "Travel", by: "payee", sure: true });
});
it("turns a shop into Always when the model answers later, and leaves a picked mode alone", async () => { /* null → always after the answer; "ask" stays "ask" */ });
```
- [ ] **Step 2: Run** `npm run test:db`. Expected: PASS, because Tasks 5 to 10 built this. A failure here is a fault in one of them: fix it there, with a test.
- [ ] **Step 3: Write the replay.** It is skipped unless `PAISA_ASK_AI=1` and `PAISA_STATEMENTS` names two files, the older first. It uses no database. Older file: ask about its new payees, then count every row that waits as sorted by the owner, with no mode. Newer file: ask about its new payees, then sort. It prints counts only, never a name, and expects at most 12 rows of the newer file to wait. Give it 20 minutes.
- [ ] **Step 4: Update the notes.** `CLAUDE.md`: "A guess is never saved as a fact" gains "An AI answer may be saved, only as one of the owner's spending categories, always marked as AI, and always correctable."; `delete_payee_choice` becomes `forget_payee`; add `lib/ai/outgoing.ts` as the only place that builds what leaves the app; "remembered payees" in the distinct concepts gains "AI answers". Decision log: one entry for each of the six rule changes in the spec. Known gaps: every account shares one key and its daily limit.
- [ ] **Step 5: Run the gate** and `npx next build`. Expected: PASS.
- [ ] **Step 6: Commit** `docs: record the AI sorting rules and go-live check`
- [ ] **Step 7: Hand over to the owner, and stop.** In this order, each only after the owner agrees:
  1. The replay, which sends real payee names to the service and uses most of the free 50 requests of that day: `PAISA_ASK_AI=1 PAISA_STATEMENTS="<older>:<newer>" node --env-file=.env node_modules/vitest/vitest.mjs run tests/local/ai-sorting.test.ts`.
  2. In OpenRouter's privacy settings, turn off training on the account's data, and turn on zero retention if it is offered.
  3. Back up, apply the two migrations, set `OPENROUTER_API_KEY` on the server, deploy.
  4. Turn the switch on for the owner's account only, then review a real statement together.
