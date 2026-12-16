# Sorting and Holdings (Stage 2A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After an upload, the owner only decides the rows Paisa is not sure about. Everything else is already sorted, with the reason shown, and every investment belongs to a holding.

**Architecture:** Uploading stores only facts. Sorting is a pure function that runs each time an upload is opened, so a new holding or a remembered choice applies at once to every row still waiting. Holdings and remembered payees are new tables of reference data. Money still lives only in the ledger tables and is written only by the save function.

**Tech Stack:** Next.js 15.3 App Router, TypeScript, Supabase Postgres, Zod, Vitest 3, mfapi.in (free, no key). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-16-statement-driven-tracking-design.md`, sections "1. Holdings", "3. Sorting" and "4. Review and save".

**Left for Stage 2B, do not build here:** withdrawals as a ledger concept and the balance formula, split rows, matching hand-typed entries, correcting saved rows. **Left for Stage 4:** units, live value, FD value, missed SIPs, linking old entries.

## Global Constraints

- Work on branch `feat/sorting-and-holdings`, which starts from `feat/trustworthy-import`. Ship it only after stage 1 is live.
- End every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never commit a real statement, or any name, account number, UPI ID, mandate or reference copied from one. The GitHub repo is public. Fixtures are invented.
- Do not apply anything to the live database.
- Money is whole paise in `BIGINT`. Use `rupeesToPaise`.
- Every user-owned table keeps RLS. Functions are `security invoker`, use `auth.uid()`, take no user id, are revoked from `public, anon` and granted to `authenticated`. References between user tables use `(user_id, id)`, so a row can never point at another user's row.
- Every destructive action writes an `audit_events` row in the same transaction.
- API errors use the envelope in `lib/http/error.ts`. No `any` without `// reason:`.
- Never edit a migration from `main` or stage 1. Keep `types/database.ts` in step, by hand, in the same commit.
- A guess is never saved as if it were a fact: no row is saved as an expense without a category, or as an investment without a holding.
- The branch ships as a whole. From Task 4 until Task 7 the review sheet does not work end to end.
- Gate before every commit: `npx tsc --noEmit --incremental false && npx eslint . && npx vitest run && npm run test:db`.

## Review Focus

Each has a test in the task named.

1. A friend's UPI payment whose note says "Uber" or "Swiggy": the note does not sort it (Task 2).
2. A SIP day of 1 or 31, with the debit in the next or previous month, or in February: it still matches (Task 3).
3. The SIP was saved from a part-month upload, and another debit of the same amount follows within the window: it is not taken for the same SIP (Task 3).
4. A save is refused and the sheet is closed: the owner's choices are still there when it opens again (Task 7).
5. The price service is down while a fund is being added: a clear message, and nothing is stored (Task 5).

## File Map

| File | Responsibility |
|------|----------------|
| `supabase/migrations/20261217100000_holdings_and_choices.sql` (new) | Tables, categories, columns, `delete_holding` |
| `supabase/migrations/20261217110000_save_sorted_rows.sql` (new) | Save function: category and holding required, remembers choices |
| `lib/sorting/payee.ts` (new) | Bank text → who was paid, and a stable key for them |
| `lib/sorting/wellKnown.ts` (new) | Built-in names → type and category |
| `lib/sorting/sip.ts` (new) | Which debit belongs to which SIP |
| `lib/sorting/sortRows.ts` (new) | All rules in order, one result per row |
| `lib/domain/holdings.ts` (new) | Input schema, amount invested |
| `lib/integrations/mfapi.ts` | Fund search, latest price |
| `app/api/holdings/*`, `app/api/funds/search` (new) | Holdings and fund search |
| `components/portfolio/*` (new) | Holding form and list |
| `components/import/*` | Review sheet in three groups |

---

### Task 1: Tables and categories

**Files:**
- Create: `supabase/migrations/20261217100000_holdings_and_choices.sql`, `tests/db/holdings.dbtest.ts`
- Modify: `types/database.ts`

**Interfaces — Produces:**
- `holdings`: `id, user_id, type ('fund'|'fd'|'gold'|'other'), name, scheme_code, sip_amount_paise, sip_day (1–31), sip_payee_key, principal_paise, rate_bps, start_date, maturity_date, interest_paid_out, purity ('24K'|'22K'|'18K'), opening_units numeric(18,3), opening_grams numeric(12,4), opening_invested_paise, opening_as_of, created_at, updated_at`; unique `(user_id, id)`.
- `payee_choices`: `id, user_id, direction, payee_key, label, resolution_type, category_id, holding_id, updated_at`; unique `(user_id, direction, payee_key)`.
- `investment_entries.holding_id`, `imported_transactions.holding_id`, `imported_transactions.payee_key`.
- SQL `delete_holding(p_id uuid) returns jsonb`: `{status:'deleted'}`, `{status:'in_use', entries}` or `{status:'not_found'}`.
- SQL `delete_payee_choice(p_id uuid) returns jsonb`: `{status:'deleted'}` or `{status:'not_found'}`. It writes one `payee_choice_deleted` audit event.

Rules:
1. Checks on `holdings`: a fund has a `scheme_code`; an FD has principal, rate, start and maturity, with maturity after start; `sip_amount_paise` and `sip_day` are both set or both null, and only on a fund; an opening amount has an `opening_as_of`. Stopping a SIP means clearing its amount and day.
2. `delete_holding` refuses when an investment entry uses the holding. Otherwise it clears it from waiting rows, removes its remembered payees and the holding, and writes one `holding_deleted` audit event.
3. Categories for every existing and new user: Food, Travel, Rent, Utilities, Shopping, Health, Entertainment, Subscriptions, Insurance, Loan EMI, Credit card, Cash, Bank charges, Other. "Transport" is renamed "Travel" unless the user already has a Travel. Missing ones are added, compared without case. Nothing is deleted.

- [ ] **Step 1: Write the failing DB tests**
  - Each check refuses its bad row, and a valid row of each type is accepted.
  - Another user cannot read, change or delete a holding, and cannot link an entry to it.
  - `delete_holding`: unused → gone, its remembered payee gone, one audit event; used by an entry → `in_use` with `entries: 1` and nothing changed.
  - `delete_payee_choice`: removes it with one audit event; another user's id → `not_found` and nothing changed.
  - A new user has exactly the 14 categories.
  - With `createTestDb({ migrationsBefore: "20261217" })`: a user with a Transport expense in a **closed** month and an own category "Pets" migrates to Travel with that expense still linked, "Pets" kept, 14 + 1 categories. A user with both Transport and Travel keeps both.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL, relation "holdings" does not exist.
- [ ] **Step 3: Write the migration** and the types. Base `handle_new_user` on its latest version in `20260519120000_profile_user_name.sql`.
- [ ] **Step 4: Run the gate.** Expected: PASS. The "8 categories" test in `migrations.dbtest.ts` becomes 14.
- [ ] **Step 5: Commit** `feat: add holdings, remembered payees and the new categories`

### Task 2: Who was paid, and well-known names

**Files:**
- Create: `lib/sorting/payee.ts`, `lib/sorting/wellKnown.ts`, and a test beside each
- Modify: `tests/local/real-statements.test.ts`

**Interfaces — Produces:**
```ts
export type Payee = {
  name: string | null;    // "SWIGGY LIMITED", without titles such as MR or MRS
  key: string | null;     // same payee, same key, in every export; null when nothing stable is left
  searchText: string;     // what well-known names are looked up in: never the sender's note
};
export function readPayee(narration: string): Payee;

export type KnownName = { name: string; type: "expense" | "investment_debit"; category: string | null; sure: boolean };
export function wellKnown(searchText: string): KnownName | null;
```

Rules for `key`: upper case, letters and digits only, single spaces. UPI, IMPS and NEFT use the party's name, without the channel, so the same person has one key. `ACH D- <mandate>-<code>` uses `ACH <mandate>`. POS drops card digits and masks. Anything else drops digit runs.

Well-known names match whole words, the longest name first:

| Result | Names |
|--------|-------|
| Food | SWIGGY, INSTAMART, ZOMATO, BLINKIT, ZEPTO, BIGBASKET, DOMINOS, MCDONALDS, KFC, STARBUCKS |
| Travel | UBER, OLA, RAPIDO, IRCTC, MAKEMYTRIP, GOIBIBO, REDBUS, INDIGO, IXIGO, FASTAG |
| Shopping | AMAZON, FLIPKART, MYNTRA, AJIO, NYKAA, MEESHO, DECATHLON, IKEA |
| Subscriptions | NETFLIX, SPOTIFY, HOTSTAR, JIOHOTSTAR, YOUTUBE, PRIME VIDEO, APPLE COM BILL, GOOGLE ONE, OPENAI, CURSOR |
| Utilities | AIRTEL, JIO, VODAFONE, BSNL, BESCOM, MSEDCL, TATA POWER, ADANI ELECTRICITY, BSES, INDANE, BHARAT GAS |
| Health | APOLLO PHARMACY, PHARMEASY, TATA 1MG, PRACTO, NETMEDS |
| Entertainment | BOOKMYSHOW, PVR, INOX |
| Credit card | CRED, CREDIT CARD, CC PAYMENT |
| Loan EMI | EMI, HOME LOAN, BAJAJ FINANCE, HDFC LTD |
| Insurance | LIC, HDFC LIFE, SBI LIFE, MAX LIFE, ICICI PRUDENTIAL LIFE, STAR HEALTH, ACKO, GO DIGIT, NIVA BUPA, POLICYBAZAAR |
| Cash | ATM, ATW, NWD, EAW |
| Bank charges | SMS CHARGES, ANNUAL FEE, DEBIT CARD FEE |
| Investment, `sure: false`, category null | ZERODHA, GROWW, KUVERA, UPSTOX, INDMONEY, ANGEL ONE, PAYTM MONEY, INDIAN CLEARING CORP, NSE CLEARING, BSE LTD, ICICI PRUDENTIAL, FD BOOKED, FD THROUGH |

- [ ] **Step 1: Write the failing tests**

```ts
it("gives one key to a payee, masked or not, over UPI or IMPS", () => {
  const keys = [
    "UPI-CORNER SHOP-SHOP@EXAMPLE-EXMP0000001-400001-THINGS",
    "UPI-CORNER SHOP-XXXX@EXAMPLE-EXMP0000001-400002-OTHER THINGS",
    "IMPS-400003-CORNER SHOP-EXMP-XXXX1234-THINGS",
  ].map((t) => readPayee(t).key);
  expect(keys).toEqual(["CORNER SHOP", "CORNER SHOP", "CORNER SHOP"]);
});
it("keeps only the mandate of an ACH debit", () => {
  expect(readPayee("ACH D- T0001-ABC123").key).toBe(readPayee("ACH D- T0001-XYZ789").key);
  expect(readPayee("ACH D- T0001-ABC123").key).not.toBe(readPayee("ACH D- T0002-ABC123").key);
});
it("does not sort by the sender's note", () => {
  expect(wellKnown(readPayee("UPI-A FRIEND-FRIEND@EXAMPLE-EXMP0000001-400004-UBER AND SWIGGY").searchText)).toBeNull();
});
it.each([
  ["FD THROUGH NET BANKING DEPOSIT", "investment_debit", null, false],
  ["UPI-SWIGGY LIMITED-SWIGGY@EXAMPLE-EXMP0000001-400005-PAY", "expense", "Food", true],
  ["ACH D- ICICI PRUDENTIAL LIFE-400006", "expense", "Insurance", true],
  ["ACH D- BAJAJ FINANCE LTD-400007", "expense", "Loan EMI", true],
  ["UPI-GROWW-GROWW@EXAMPLE-EXMP0000001-400008-PAY", "investment_debit", null, false],
])("%s", (text, type, category, sure) => {
  expect(wellKnown(readPayee(text).searchText)).toMatchObject({ type, category, sure });
});
it("matches whole words only", () => {
  expect(wellKnown("CREDENCE STORES")).toBeNull();   // not CRED
  expect(wellKnown("KOLAM CRAFTS")).toBeNull();      // not OLA
  expect(wellKnown("TERM DEPOSIT")).toBeNull();      // not POS
});
```
- [ ] **Step 2: Run** `npx vitest run lib/sorting`. Expected: FAIL.
- [ ] **Step 3: Implement** both files.
- [ ] **Step 4: Extend the local real-file test.** For each file, every UPI ID that is not masked has exactly one key. Print only two counts: rows, and keys shared by more than one unmasked UPI ID. Never print text.
- [ ] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: recognise payees and well-known names`

### Task 3: Match debits to SIPs

**Files:** Create `lib/sorting/sip.ts`, `lib/sorting/sip.test.ts`

**Interfaces — Produces:**
```ts
export type Sip = { holdingId: string; name: string; amountPaise: number; day: number; payeeKey: string | null };
export type SipDebit = { id: string; date: string; amountPaise: number; payeeKey: string | null };
export type SipMatch =
  | { kind: "sure"; holdingId: string }
  | { kind: "first_time"; holdingId: string }
  | { kind: "amount_changed"; holdingId: string }
  | { kind: "several"; holdingIds: string[] };
/** `saved`: debits already saved to a holding. They use up that SIP's date. */
export function matchSips(debits: SipDebit[], sips: Sip[], saved: { holdingId: string; date: string }[]): Map<string, SipMatch>;
```

Rules:
1. A SIP date is its day in each month, or the month's last day if shorter. A debit fits when the amount is equal and its date is from 1 day before to 5 days after a SIP date.
2. Same payee key as the SIP, and it fits: `sure`. SIP without a key yet, and it fits: `first_time`. SIP with another key: no match.
3. Same payee key, in the date range, other amount: `amount_changed`.
4. Several SIPs fit the same debits: as many debits as SIPs → give one to each, in order of SIP day then name, as `first_time`. Otherwise `several`.
5. One SIP date takes one debit, counting `saved`.

- [ ] **Step 1: Write the failing tests** for each rule, and these dates with a ₹5,000 SIP:

| SIP day | Debit | Result |
|---------|-------|--------|
| 5 | 4 Dec, 10 Dec | fits |
| 5 | 3 Dec, 11 Dec | no match |
| 1 | 30 Nov | fits (1 Dec) |
| 31 | 2 Dec | fits (30 Nov) |
| 31 | 28 Feb 2027, 5 Mar 2027 | fits (28 Feb) |

  Also: `saved` holds 5 Dec for the SIP, and a second ₹5,000 debit on 7 Dec has no match. Three debits for two SIPs of ₹5,000 are all `several`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `matchSips`.**
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: match statement debits to SIPs`

### Task 4: Sort every row

**Files:**
- Create: `lib/sorting/sortRows.ts`, `lib/sorting/sortRows.test.ts`
- Modify: `lib/parsers/hdfc-xls.ts` and its test (remove `classifyTransaction`, `suggestedType`, `suggestedCategory`, `confidence`, `requiresFundName`, `fundNameHint`; keep `cleanMerchantName`), `lib/domain/statementStaging.ts` and its test, `app/api/import/upload/route.ts` and its test, `tests/db/statements.ts`

**Interfaces — Consumes:** `readPayee`, `wellKnown`, `matchSips`, `looksLikeSalary` (moves here). **Produces:**
```ts
export type SortableRow = { id: string; date: string; direction: "credit" | "debit"; amountPaise: number;
  narration: string; bankRef: string | null; ownAccount: boolean };
export type SortContext = {
  employerName: string | null;
  salaryPaiseByMonth: Record<string, number>; defaultSalaryPaise: number | null;
  sips: Sip[]; savedSips: { holdingId: string; date: string }[];
  choices: { direction: "credit" | "debit"; payeeKey: string; type: ImportResolutionType; category: string | null; holdingId: string | null }[];
};
export type Sorted = {
  type: "salary_credit" | "additional_credit" | "expense" | "investment_debit" | "own_transfer" | "ignore" | "pending";
  category: string | null; holdingId: string | null; sure: boolean; reason: string | null;
  sipAmountChanged: boolean;
};
export function sortRows(rows: SortableRow[], ctx: SortContext): Map<string, Sorted>;
```

The first rule that applies wins:

| # | Row | Result | Reason text |
|---|-----|--------|-------------|
| 1 | `ownAccount` | `own_transfer`, sure | Between your own accounts |
| 2 | Debit and credit with the same reference and amount, at most 5 days apart, both in `rows` | both `ignore`, sure | Reversed on 12 Dec |
| 3 | Looks like salary, equal to the set salary | `salary_credit`, sure | Matches your salary |
| 3 | Looks like salary, none set | `salary_credit`, sure | Sets your salary for December 2026 |
| 3 | Looks like salary, another amount set | `salary_credit`, unsure | Your salary is ₹82,000. This is ₹85,000. |
| 4 | SIP `sure` | `investment_debit`, sure | Matches your *name* SIP |
| 4 | SIP `first_time` | `investment_debit`, unsure | Looks like your *name* SIP. Confirm it once. |
| 4 | SIP `amount_changed` | `investment_debit`, unsure, `sipAmountChanged` | Your *name* SIP is ₹5,000. This is ₹6,000. |
| 4 | SIP `several` | `investment_debit`, no holding, unsure | Could be any of 2 SIPs of ₹5,000 |
| 5 | A remembered payee | as remembered; sure, except investments | You chose this before |
| 6 | Well-known name | as listed | Known name: Swiggy |
| 7 | Anything else | `pending`, no category, unsure | none |

`buildStagingRows` now stores facts only: `resolution_type: "pending"`, no category, `payee_key`, and `staging_meta: { own_account }`. `own_account` is true when the payee's name has every word of the account holder's name, or the text says SELF TO SELF.

- [ ] **Step 1: Write the failing tests:** one per table row; rule order (a remembered Swiggy beats the well-known one, a SIP beats a remembered payee); a refund whose debit is not in `rows` is `pending`; a remembered choice for a debit does not apply to a credit; an account holder "A B EXAMPLE" matches payee "MR A B EXAMPLE" once in the text, and "A EXAMPLE" does not.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** In `tests/db/statements.ts`, `stage` runs `sortRows` on the staged rows, stores the result, and fills in what the owner would choose for rows still `pending`: Other for a debit, extra credit for a credit, investment for the invented ACH row. From Task 6 it also links that row to a fund it creates. The reversed pair in `DECEMBER` is now left out, so expected totals change by exactly that pair.
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: sort statement rows by fixed rules`

### Task 5: Holdings and fund search

**Files:**
- Create: `lib/domain/holdings.ts` and test, `app/api/holdings/route.ts` (GET, POST), `app/api/holdings/[id]/route.ts` (PATCH, DELETE), `app/api/holdings/route.test.ts`, `app/api/funds/search/route.ts`, `components/portfolio/HoldingForm.tsx`, `components/portfolio/HoldingsCard.tsx`
- Modify: `lib/integrations/mfapi.ts`, `lib/integrations/pricing.test.ts`, `app/(app)/portfolio/page.tsx`, `app/(app)/monthly/page.tsx`, `app/actions/ledger.ts` and test (remove the "Add investment" form and its action)

**Interfaces — Produces:**
```ts
export const holdingInputSchema: z.ZodType<HoldingInput>; // discriminated on `type`, amounts in rupees
export function investedPaise(h: HoldingRow, entries: { amountPaise: number; date: string }[]): number;
export async function searchFunds(q: string): Promise<{ schemeCode: string; name: string }[]>;
export async function latestPrice(schemeCode: string): Promise<{ price: number; date: string } | null>; // date YYYY-MM-DD
```

Rules:
1. `searchFunds` calls `/mf/search?q=`; `latestPrice` calls `/mf/{code}/latest`. Both are cached for an hour. An unknown code answers 200 with an empty list: return null.
2. Adding a fund checks its price first. None in the last 30 days: 400 `fund_closed`, "*Name* looks closed. Its last price was on 3 Mar 2018." Service down: 502 `price_service_down`, "Fund prices are not available right now. Try again in a few minutes." Nothing is stored in either case.
3. `investedPaise`: an FD is its principal. Others are the opening amount plus entries dated after `opening_as_of`.
4. DELETE maps `in_use` to 409, "This holding has 3 saved payments, so it cannot be deleted."
5. The Portfolio page lists holdings with name, type, SIP ("₹5,000 on the 5th") and amount invested, with Add, Edit and Delete. Entries without a holding are listed as "Not linked to a holding". Principal includes opening amounts, and every rupee once.

- [ ] **Step 1: Write the failing tests** for rules 1 to 4, with `fetch` stubbed: search results, a price dated `15-12-2026` read as `2026-12-15`, an empty list, HTTP 500, and a fund last priced 31 days ago against 30. `investedPaise`: opening ₹1,00,000 as of 30 Nov with entries of ₹5,000 on 30 Nov and 5 Dec gives ₹1,05,000; an FD with a linked ₹50,000 debit stays at its principal.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Check the form in a browser** with a stubbed server: each type shows only its own fields, the fund search works by keyboard, and an error keeps what was typed.
- [ ] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: add holdings to the portfolio`

### Task 6: Save with a category or a holding, and remember it

**Files:**
- Create: `supabase/migrations/20261217110000_save_sorted_rows.sql`, `tests/db/save-sorted.dbtest.ts`
- Modify: `lib/domain/statementImportCommit.ts`, the commit route and test, `types/database.ts`

**Interfaces — Produces:** `commit_statement_import_batch` keeps its signature. Its outcomes change: `fund_name_needed` is replaced by `{ status: "category_needed"; ids }` and `{ status: "holding_needed"; ids }`, both HTTP 400. Check order: `rows_not_found`, `month_closed`, `category_needed`, `holding_needed`, `salary_choice_needed`.

Rules:
1. An expense needs a category the user already has. The function no longer creates categories, and "Other Expense" is never chosen for the owner.
2. An investment needs a holding. The entry stores `holding_id`, the holding's `name` in `account_source`, its `scheme_code`, and `kind`: fund → `mutual_fund`, fd → `fd`, gold → `gold`, other → `other`.
3. Saving a row into a fund with a SIP, when the row fits that SIP's amount and dates, stores the row's payee key as the holding's `sip_payee_key`.
4. A row with `staging_meta.remember = true` writes its type, category and holding to `payee_choices`. The latest choice wins. Salary rows are never remembered.
5. Undo leaves remembered payees and SIP keys alone, and the row keeps its choice.

- [ ] **Step 1: Write the failing DB tests:** one per rule; another user's holding id → `holding_needed`; a refused save remembers nothing; the same save twice writes one choice; choosing Food and later Travel for one payee leaves Travel.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL.
- [ ] **Step 3: Write the migration** as a new version of the whole function, starting from stage 1's. Salary, locking and part saves stay as they are.
- [ ] **Step 4: Run the gate.** Expected: PASS, including every stage 1 test.
- [ ] **Step 5: Commit** `feat: require a category or holding on save, and remember choices`

### Task 7: Review sheet in three groups

**Files:**
- Modify: `lib/domain/importReview.ts` and test, `app/api/import/batches/[batchId]/route.ts` and test, `components/import/ImportReviewDrawer.tsx`, `components/import/ImportReviewRow.tsx`, `lib/domain/stagingMeta.ts` and test
- Create: `lib/queries/sortContext.ts`

**Interfaces — Consumes:** `sortRows`, `HoldingForm`, the Task 6 outcomes. **Produces:**
```ts
export type ReviewGroup = "needs_you" | "ready" | "left_out";
export function reviewGroup(row: { access: RowAccess; sorted: Sorted; state: RowState }): ReviewGroup;
export async function loadSortContext(supabase: DbClient, userId: string, months: string[]): Promise<SortContext>;
```

Rules:
1. GET sorts every waiting row and returns `sorted` on each, plus `holdings`. Rows uploaded before this stage have no `payee_key`, so it is worked out from their text, and their old stored type is ignored. A row with `staging_meta.chosen` returns the stored choice instead, sure, with the reason "Your choice".
2. PATCH accepts `resolved_type`, `resolved_category`, `holding_id` and `remember`, and sets `chosen` and `payee_key`. The fund name fields go away.
3. Groups, as in the spec's drawing: **Needs you** (not sure, or still missing its category or holding), **Ready** (sure, all ticked), **Left out** (own transfers, reversed, a salary that only confirms). Saved rows and rows in closed months sit at the bottom of their own group and cannot be changed. Each title shows its count.
4. A row in Needs you starts unticked. Choosing everything it needs, or ticking a filled-in guess, confirms it. It stays in place until the next load, so the list does not jump.
5. "Remember" is on by default, and hidden for salary rows. Choosing with Remember on fills in every other unticked row of the same payee and direction in this upload.
6. The holding list ends with "Add a holding…", which opens `HoldingForm`. When `sipAmountChanged`, the row offers "Update SIP to ₹6,000".
7. The save button counts: "Save 71 rows". The salary question from stage 1 stays.

- [ ] **Step 1: Write the failing tests:** `reviewGroup` for each case in rule 3; GET returns suggestions, and returns the stored choice for a `chosen` row even when a rule says otherwise; PATCH stores `holding_id`, `remember` and `chosen`, and refuses a holding or category the user does not have with 400; after a refused save, GET still returns the choices.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Check in a browser** with a stubbed server: pick a category for one payee and see its other rows fill in; add a holding from a row; update a SIP amount; save with one row left in Needs you; keyboard only, and at 375 px wide.
- [ ] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: review statements in three groups`

### Task 8: Remembered payees, notes and go-live check

**Files:**
- Create: `components/settings/RememberedPayees.tsx`, `app/api/payee-choices/[id]/route.ts` and test, `supabase/checks/stage2a-preflight.sql`
- Modify: `app/(app)/settings/page.tsx`, `notes/decision-log.md`, `notes/bug-registry.md`, `notes/test-matrix.md`, `notes/feature-registry.md`, `CLAUDE.md`, `tests/db/migrations.dbtest.ts`

- [ ] **Step 1: Write the failing tests.** The route calls `delete_payee_choice` (Task 1) and answers 404 for `not_found`. The preflight runs read-only on the stage 1 schema and on the new one.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Settings lists each payee with what it is sorted as, and Remove. The preflight reports: whether stage 1 is applied, users with both Transport and Travel, waiting rows by stored type, and investments without a holding.
- [ ] **Step 4: Update the notes.** Decision log: investments are no longer typed in by hand; nothing is saved without a category or holding; sorting runs when an upload is opened. Bug registry: the sorting faults from the spec, each with its test.
- [ ] **Step 5: Run the gate** and `npx next build`. Expected: PASS.
- [ ] **Step 6: Commit** `docs: record stage 2A rules and go-live check`
- [ ] **Step 7: Hand over to the owner, and stop.** The owner runs the `PAISA_STATEMENTS` test, then the preflight. Only after the owner agrees: back up, apply the two migrations, deploy, then review a real statement together and count the rows in "Needs you".
