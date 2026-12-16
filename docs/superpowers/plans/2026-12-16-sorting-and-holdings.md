# Sorting and Holdings (Stage 2A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After an upload, the owner only decides the rows Paisa is not sure about. Everything else is already sorted, with the reason shown, and every investment belongs to a holding.

**Architecture:** Uploading stores only facts. Sorting is a pure function that runs each time an upload is opened, so a new holding or a remembered choice applies at once to every row still waiting. Holdings and remembered payees are new tables of reference data. Money still lives only in the ledger tables and is written only by the save function.

**Tech Stack:** Next.js 15.3 App Router, TypeScript, Supabase Postgres, Zod, Vitest 3, mfapi.in (free, no key). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-16-statement-driven-tracking-design.md`, sections "1. Holdings", "3. Sorting" and "4. Review and save".

**Left for Stage 2B, do not build here:** withdrawals as a ledger concept and the balance formula, split rows, matching hand-typed entries, correcting saved rows. Until then, money coming back from a fund stays waiting, or the owner saves it as an extra credit. **Left for Stage 4:** units, live value, FD value, missed SIPs, linking old entries.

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
- The branch ships as a whole. From Task 4 until Task 8 the review sheet does not work end to end.
- Gate before every commit: `npx tsc --noEmit --incremental false && npx eslint . && npx vitest run && npm run test:db`.

## Review Focus

Each has a test in the task named.

1. A friend's UPI payment whose note says "Uber" or "Swiggy": the note does not sort it (Task 2).
2. A refund from Swiggy, or money back from Zerodha: it is never sorted as an expense or an investment (Task 4).
3. The SIP was saved from a part-month upload, and another debit of the same amount follows within the window: it is not taken for the same SIP (Task 3).
4. The price service is down: a SIP amount can still be changed, and a new fund gets a clear message with nothing stored (Task 5).
5. A save is refused and the sheet is closed: the owner's choices are still there when it opens again, and rows Paisa sorted are still sorted afresh (Task 7).

## File Map

| File | Responsibility |
|------|----------------|
| `supabase/migrations/20261217100000_holdings_and_choices.sql` (new) | Tables, categories, columns, `delete_holding` |
| `supabase/migrations/20261217110000_save_sorted_rows.sql` (new) | Save function: category and holding required, remembers choices; `sip_fits` |
| `lib/sorting/payee.ts` (new) | Bank text → who was paid, and a stable key for them |
| `lib/sorting/wellKnown.ts` (new) | Built-in names → type and category |
| `lib/sorting/sip.ts` (new) | Which debit belongs to which SIP |
| `lib/sorting/sortRows.ts` (new) | All rules in order, one result per row |
| `lib/queries/sortContext.ts` (new) | Salary, SIPs and remembered payees that sorting needs |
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
- `investment_entries.holding_id`, `imported_transactions.holding_id`, `imported_transactions.payee_key`. The key is written by the review route (Task 7), so `stage_statement_import` does not change.
- SQL `delete_holding(p_id uuid) returns jsonb`: `{status:'deleted'}`, `{status:'in_use', entries}` or `{status:'not_found'}`.
- SQL `delete_payee_choice(p_id uuid) returns jsonb`: `{status:'deleted'}` or `{status:'not_found'}`. It writes one `payee_choice_deleted` audit event.

Rules:
1. Checks on `holdings`: a fund has a `scheme_code`; an FD has principal, rate, start and maturity, with maturity after start; `sip_amount_paise` and `sip_day` are both set or both null, and only on a fund; an opening amount has an `opening_as_of`. Stopping a SIP means clearing its amount and day.
2. A remembered payee has a type other than `pending` and `salary_credit`. An expense has a category, and only an investment has a holding. Deleting a category removes its remembered payees.
3. `delete_holding` refuses when an investment entry uses the holding. Otherwise it clears it from every statement row, waiting or left out, removes its remembered payees and the holding, and writes one `holding_deleted` audit event.
4. Categories for every existing and new user: Food, Travel, Rent, Utilities, Shopping, Health, Entertainment, Subscriptions, Insurance, Loan EMI, Credit card, Cash, Bank charges, Other. "Transport" is renamed "Travel" unless the user already has a Travel. Missing ones are added, compared without case. Nothing is deleted.

- [ ] **Step 1: Write the failing DB tests**
  - Each check refuses its bad row, and a valid row of each type is accepted.
  - Another user cannot read, change or delete a holding, and cannot link an entry to it.
  - `delete_holding`: unused, but chosen on one waiting and one left-out row → gone, both rows kept without it, its remembered payee gone, one audit event; used by an entry → `in_use` with `entries: 1` and nothing changed.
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

`key` and `searchText` are upper case, letters and digits only, single spaces (`APPLE.COM/BILL` → `APPLE COM BILL`). For UPI, IMPS and NEFT, `searchText` is the party's name; otherwise it is the whole text.

Rules for `key`: UPI, IMPS and NEFT use the party's name, without the channel, so the same person has one key. In UPI the name is everything before the part that holds `@`, because a name can contain a hyphen. `ACH D- <mandate>-<code>` uses `ACH <mandate>`. A text that starts with `POS` drops card digits and masks. Anything else drops digit runs.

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
| Investment, `sure: false`, category null | ZERODHA, GROWW, KUVERA, UPSTOX, INDMONEY, ANGEL ONE, PAYTM MONEY, PARAG PARIKH, PPFAS, MUTUAL FUND, INDIAN CLEARING CORP, NSE CLEARING, BSE LTD, ICICI PRUDENTIAL, FD BOOKED, FD THROUGH |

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
it("keeps a hyphen in a payee's name", () => {
  expect(readPayee("UPI-A-ONE STORES-SHOP@EXAMPLE-EXMP0000001-400009-PAY").key).toBe("A ONE STORES");
});
it("does not sort by the sender's note", () => {
  expect(wellKnown(readPayee("UPI-A FRIEND-FRIEND@EXAMPLE-EXMP0000001-400004-UBER AND SWIGGY").searchText)).toBeNull();
});
it.each([
  ["FD THROUGH NET BANKING DEPOSIT", "investment_debit", null, false],
  ["UPI-SWIGGY LIMITED-SWIGGY@EXAMPLE-EXMP0000001-400005-PAY", "expense", "Food", true],
  ["ACH D- ICICI PRUDENTIAL LIFE-400006", "expense", "Insurance", true],
  ["ACH D- BAJAJ FINANCE LTD-400007", "expense", "Loan EMI", true],
  ["POS 400099XXXXXX1234 APPLE.COM/BILL", "expense", "Subscriptions", true],
  ["UPI-GROWW-GROWW@EXAMPLE-EXMP0000001-400008-PAY", "investment_debit", null, false],
])("%s", (text, type, category, sure) => {
  expect(wellKnown(readPayee(text).searchText)).toMatchObject({ type, category, sure });
});
it("matches whole words only", () => {
  expect(wellKnown("CREDENCE STORES")).toBeNull();   // not CRED
  expect(wellKnown("KOLAM CRAFTS")).toBeNull();      // not OLA
  expect(readPayee("TERM DEPOSIT 400010").key).toBe("TERM DEPOSIT"); // not a POS payment
});
```
- [ ] **Step 2: Run** `npx vitest run lib/sorting`. Expected: FAIL.
- [ ] **Step 3: Implement** both files.
- [ ] **Step 4: Extend the local real-file test.** For each file, every UPI ID that is not masked has exactly one key. Print only two counts: rows, and keys shared by more than one unmasked UPI ID. Never print text.
- [ ] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: recognise payees and well-known names`

### Task 3: Match debits to SIPs

**Files:** Create `lib/sorting/sip.ts`, `lib/sorting/sip.test.ts`, `lib/sorting/sip-date-cases.ts`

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
/** The date table below. Task 6 runs the SQL rule against the same cases. */
export const SIP_DATE_CASES: { day: number; date: string; fits: boolean }[];
```

Rules, in this order:
1. A SIP date is its day in each month, or the month's last day if shorter. A debit is in range from 1 day before to 5 days after a SIP date. One SIP date takes one debit, and `saved` debits count.
2. A debit fits a SIP when it is in range, the amount is equal, and the SIP has no payee key yet or the same one.
3. A debit that fits only one SIP takes that SIP date. If several debits want one date, the closest to it wins, then the earlier one. Repeat until nothing changes.
4. Debits left over that still fit several SIPs: as many debits as SIPs → one each, in order of SIP day then name. Otherwise all of them are `several`.
5. A match is `sure` when the SIP already has that payee key, otherwise `first_time`.
6. Only then, a debit with no match whose payee key belongs to exactly one SIP that is in range and has no debit yet: `amount_changed`.

- [ ] **Step 1: Write the failing tests.** The date table, with a ₹5,000 SIP:

| SIP day | Debit | In range |
|---------|-------|----------|
| 5 | 4 Dec, 10 Dec | yes |
| 5 | 3 Dec, 11 Dec | no |
| 1 | 30 Nov | yes (1 Dec) |
| 31 | 2 Dec | yes (30 Nov) |
| 31 | 28 Feb 2027, 5 Mar 2027 | yes (28 Feb) |

  And these, all in December:

| SIPs | Debits | Result |
|------|--------|--------|
| A ₹5,000 on the 5th, saved on 5 Dec | ₹5,000 on 7 Dec | no match |
| A ₹5,000 on the 5th, key K1 | ₹5,000 on 5 Dec, key K2 | no match |
| A and B ₹5,000 on the 5th, no keys | two of ₹5,000 | one each, `first_time` |
| A and B ₹5,000 on the 5th, both key K1 | two of ₹5,000, key K1 | one each, `sure` |
| A and B ₹5,000 on the 5th | three of ₹5,000 | all `several` |
| A ₹5,000 on the 5th, B ₹5,000 on the 8th | 5 Dec, 9 Dec | A, B |
| A ₹5,000 and B ₹3,000 on the 5th, both key K1 | ₹5,000 and ₹3,000, key K1 | A, B, both `sure` |
| A ₹5,000 on the 5th, key K1 | ₹6,000, key K1 | `amount_changed` |
- [ ] **Step 2: Run** `npx vitest run lib/sorting/sip.test.ts`. Expected: FAIL, `matchSips` is not defined.
- [ ] **Step 3: Implement `matchSips`.**
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: match statement debits to SIPs`

### Task 4: Sort every row

**Files:**
- Create: `lib/sorting/sortRows.ts`, `lib/sorting/sortRows.test.ts`
- Modify: `lib/parsers/hdfc-xls.ts` and its test (remove `classifyTransaction`, `suggestedType`, `suggestedCategory`, `confidence`, `requiresFundName`, `fundNameHint`; keep `cleanMerchantName`), `lib/domain/statementStaging.ts` and its test, `app/api/import/upload/route.ts` and its test, `tests/db/statements.ts`, `tests/db/stage-statement.dbtest.ts`, `tests/local/real-statements.test.ts`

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
  flag: "confirms_salary" | "sip_amount_changed" | null;
};
export function sortRows(rows: SortableRow[], ctx: SortContext): Map<string, Sorted>;
export function buildStagingRows(p: ParsedStatement, ownNames: string[]): StagingRow[]; // statementStaging.ts
```

The first rule that applies wins:

| # | Row | Result | Reason text |
|---|-----|--------|-------------|
| 1 | `ownAccount` | `own_transfer`, sure | Between your own accounts |
| 2 | One debit and one credit with the same reference (not blank) and amount, at most 5 days apart, both in `rows` | both `ignore`, sure | Reversed on 12 Dec |
| 3 | Looks like salary, but another such row that month comes first: one equal to the set salary, then the largest | `salary_credit`, sure | Extra credit. Another payment is your December 2026 salary. |
| 3 | Looks like salary, equal to the set salary | `salary_credit`, sure, `confirms_salary` | Matches your salary |
| 3 | Looks like salary, none set | `salary_credit`, sure | Sets your salary for December 2026 |
| 3 | Looks like salary, another amount set | `salary_credit`, unsure | Your salary is ₹82,000. This is ₹85,000. |
| 4 | SIP `sure` | `investment_debit`, sure | Matches your *name* SIP |
| 4 | SIP `first_time` | `investment_debit`, unsure | Looks like your *name* SIP. Confirm it once. |
| 4 | SIP `amount_changed` | `investment_debit`, unsure, `sip_amount_changed` | Your *name* SIP is ₹5,000. This is ₹6,000. |
| 4 | SIP `several` | `investment_debit`, no holding, unsure | Could be any of 2 SIPs of ₹5,000 |
| 5 | A remembered payee | as remembered; sure, except investments | You chose this before |
| 6 | Debit to a well-known name | as listed | Known name: Swiggy |
| 7 | Anything else | `pending`, no category, unsure | none |

Salary rows keep the type `salary_credit` in every case, because the save function decides which one is the salary. A row looks like salary when it is a credit with the employer's name as whole words, the word "salary", or exactly the amount set for that month (the default salary when none is set).

`buildStagingRows` now stores facts only: `resolution_type: "pending"`, no type, category or confidence, and `staging_meta: { own_account }`. The upload route no longer reads salaries or categories.

`own_account` is true when the payee's name has every word of one of the owner's names, or the text says SELF TO SELF. `ownNames` are the name in the file and `profiles.full_name`, without titles. A name of one word is ignored, because it would match strangers. HDFC prints the holder's name without a label, so the parser also takes the first cell above the header row that starts with MR, MRS, MS or DR. If no name is found, nothing is guessed: the owner sorts the transfer once and it is remembered.

- [ ] **Step 1: Write the failing tests:** one per table row; rule order (a remembered Swiggy beats the well-known one, a SIP beats a remembered payee); a refund whose debit is not in `rows` is `pending`; a debit and a credit of ₹500 without references are not a pair; a credit from Swiggy and one from Zerodha are `pending`; a remembered choice for a debit does not apply to a credit; an account holder "A B EXAMPLE" matches payee "MR A B EXAMPLE" once in the text, and "A EXAMPLE" does not; an owner called only "EXAMPLE" matches nobody; a file with "MR. A B EXAMPLE" alone in a cell gives that name. The local real-file test checks that a name is found, and prints only yes or no.
- [ ] **Step 2: Run** `npx vitest run lib app/api/import/upload`. Expected: FAIL, `sortRows` is not defined.
- [ ] **Step 3: Implement.** In `tests/db/statements.ts`, `stage` runs `sortRows` on the staged rows, stores the result, and fills in what the owner would choose for rows still `pending`: Other for a debit, extra credit for a credit, investment for the invented ACH row. From Task 6 it also links that row to a fund it creates. The reversed pair in `DECEMBER` is now left out, so expected totals change by exactly that pair.
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: sort statement rows by fixed rules`

### Task 5: Holdings and fund search

**Files:**
- Create: `lib/domain/holdings.ts` and test, `app/api/holdings/route.ts` (GET, POST), `app/api/holdings/[id]/route.ts` (PATCH, DELETE), `app/api/holdings/route.test.ts`, `app/api/funds/search/route.ts`, `components/portfolio/HoldingForm.tsx`, `components/portfolio/HoldingsCard.tsx`
- Modify: `lib/integrations/mfapi.ts`, `lib/integrations/pricing.test.ts`, `app/(app)/portfolio/page.tsx`, `app/(app)/monthly/page.tsx`, `app/actions/ledger.ts` and `lib/validation/schemas.ts` with their tests. The "Add investment" form goes, with `addInvestment`, `submitInvestmentForm`, `addInvestmentInputSchema` and `investmentKindSchema`. The month's investments stay listed, with a link to Imports

**Interfaces — Produces:**
```ts
export const holdingInputSchema: z.ZodType<HoldingInput>; // discriminated on `type`, amounts in rupees
export function investedPaise(h: HoldingRow, entries: { amountPaise: number; date: string }[]): number;
export async function searchFunds(q: string): Promise<{ schemeCode: string; name: string }[]>;
export async function latestPrice(schemeCode: string): Promise<{ price: number; date: string } | null>; // date YYYY-MM-DD
```

Rules:
1. `searchFunds` calls `/mf/search?q=`; `latestPrice` calls `/mf/{code}/latest`. Both are cached for an hour and give up after 8 seconds. An unknown code answers 200 with an empty list: return null.
2. Adding a fund, or changing which fund a holding is, checks its price first. Other edits never call the price service. None in the last 30 days: 400 `fund_closed`, "*Name* looks closed. Its last price was on 3 Mar 2018." Service down: 502 `price_service_down`, "Fund prices are not available right now. Try again in a few minutes." Nothing is stored in either case.
3. PATCH takes a full `HoldingInput`. A holding's type cannot change: 400 `type_fixed`.
4. `investedPaise`: an FD is its principal. Others are the opening amount plus entries dated after `opening_as_of`. The callers load the entries from saved statement rows (`imported_transactions` with that `holding_id`, status `imported`), because those carry the date.
5. DELETE maps `in_use` to 409, "This holding has 3 saved payments, so it cannot be deleted."
6. The Portfolio page lists holdings with name, type, SIP ("₹5,000 on the 5th") and amount invested, with Add, Edit and Delete. Entries without a holding are listed as "Not linked to a holding". Principal includes opening amounts, and every rupee once.

- [ ] **Step 1: Write the failing tests** for rules 1 to 5, with `fetch` stubbed: search results, a price dated `15-12-2026` read as `2026-12-15`, an empty list, HTTP 500, and a fund last priced 31 days ago (refused) and 30 (accepted). With the service down, POST of a fund answers 502 and inserts nothing, and PATCH of a SIP amount succeeds. `investedPaise`: opening ₹1,00,000 as of 30 Nov with entries of ₹5,000 on 30 Nov and 5 Dec gives ₹1,05,000; an FD with a linked ₹50,000 debit stays at its principal.
- [ ] **Step 2: Run** `npx vitest run lib app/api/holdings`. Expected: FAIL, `holdingInputSchema` is not defined.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Check the form in a browser** with a stubbed server: each type shows only its own fields, the fund search works by keyboard, and an error keeps what was typed.
- [ ] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: add holdings to the portfolio`

### Task 6: Save with a category or a holding, and remember it

**Files:**
- Create: `supabase/migrations/20261217110000_save_sorted_rows.sql`, `tests/db/save-sorted.dbtest.ts`
- Modify: `lib/domain/statementImportCommit.ts`, the commit route and test, `tests/db/save-import.dbtest.ts`, `tests/db/statements.ts`, `types/database.ts`

**Interfaces — Produces:** `commit_statement_import_batch` keeps its signature. Its outcomes change: `fund_name_needed` is replaced by `{ status: "category_needed"; ids }` and `{ status: "holding_needed"; ids }`, both HTTP 400. Check order: `rows_not_found`, `month_closed`, `category_needed`, `holding_needed`, `salary_choice_needed`. Also SQL `sip_fits(p_day int, p_date date) returns boolean`, the date rule of Task 3.

Rules:
1. An expense needs a category the user already has. The function no longer creates categories, and "Other Expense" is never chosen for the owner.
2. An investment needs a holding. The entry stores `holding_id`, the holding's `name` in `account_source`, its `scheme_code`, and `kind`: fund → `mutual_fund`, fd → `fd`, gold → `gold`, other → `other`.
3. Saving a row into a fund with a SIP stores the row's `payee_key` as the holding's `sip_payee_key`, when the amount is equal, `sip_fits` is true and the key is not null. It replaces an older key, so a SIP moved to a new mandate is learned again.
4. A row with `staging_meta.remember = true` and a payee key writes its type, category and holding to `payee_choices`. The latest choice wins. Salary rows are never remembered.
5. Undo leaves remembered payees and SIP keys alone, and the row keeps its choice.

- [ ] **Step 1: Write the failing DB tests:** one per rule; `sip_fits` gives the expected answer for every one of `SIP_DATE_CASES`; a SIP with key K1 saved from a row with key K2 now has K2; a one-off purchase of another amount leaves the key alone; another user's holding id → `holding_needed`; a refused save remembers nothing; the same save twice writes one choice; choosing Food and later Travel for one payee leaves Travel.
- [ ] **Step 2: Run** `npm run test:db`. Expected: FAIL.
- [ ] **Step 3: Write the migration** as a new version of the whole function, starting from stage 1's. Salary, locking and part saves stay as they are.
- [ ] **Step 4: Run the gate.** Expected: PASS, including every stage 1 test.
- [ ] **Step 5: Commit** `feat: require a category or holding on save, and remember choices`

### Task 7: Serve sorted rows and keep the owner's choices

**Files:**
- Create: `lib/queries/sortContext.ts` and test
- Modify: `lib/domain/importReview.ts` and test, `lib/domain/stagingMeta.ts` and test, `app/api/import/batches/[batchId]/route.ts` and test

**Interfaces — Consumes:** `sortRows`, `readPayee`, `holdings`. **Produces:**
```ts
export type ReviewGroup = "needs_you" | "ready" | "left_out";
export function reviewGroup(row: { review_status: string; sorted: Sorted | null }): ReviewGroup;
export async function loadSortContext(supabase: DbClient, userId: string, months: string[]): Promise<SortContext>;
export function mergeChoice(existing: unknown, c: { chosen: boolean; remember: boolean }): Json; // replaces the fund name helpers
// GET: { batch, transactions: (Row & { sorted: Sorted | null; payeeKey: string | null; group: ReviewGroup })[],
//        categories, holdings, closedMonths }
// PATCH item: { id; resolved_type; resolved_category: string | null; holding_id: string | null; chosen: boolean; remember: boolean }
```

Rules:
1. GET sorts the upload's waiting rows together. `sorted` is null for the others. The stored type is ignored, unless `staging_meta.chosen` is true: then the stored choice is returned, sure, with the reason "Your choice".
2. Rows uploaded under stage 1 have no `own_account`. For them, `detected_type = 'own_transfer'` counts as true.
3. PATCH stores the type, category and holding of every row being saved, and works out `payee_key` from the bank text. `chosen` is true only for rows the owner decided. `remember` is stored only together with `chosen`, and never for salary. So rows Paisa sorted are neither frozen nor remembered.
4. PATCH clears the category unless the row is an expense, and the holding unless it is an investment. A category or holding the user does not have: 400 `unknown_category` or `unknown_holding`, and nothing is changed.
5. Groups: **needs_you** is not sure, or an expense without a category, or an investment without a holding. **left_out** is `own_transfer`, `ignore` or `confirms_salary`. Everything else is **ready**. Without `sorted`, a saved row is ready, and a skipped or repeated one is left out.
6. `savedSips` are saved statement rows with a holding, from one month before to one month after the upload. A failed lookup answers 500 `lookup_failed`. It must not lead to a guess.

- [ ] **Step 1: Write the failing tests:** `reviewGroup` for each case in rule 5; a stage 1 row typed `investment_debit` by the old parser, for an EMI, comes back as Loan EMI; a `chosen` row keeps its choice although a rule says otherwise; a patched row that was not chosen is sorted again on the next GET; PATCH for each case in rules 3 and 4; a failed salary lookup answers 500.
- [ ] **Step 2: Run** `npx vitest run lib app/api/import`. Expected: FAIL, `reviewGroup` is not defined.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the gate.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: serve sorted rows and keep the owner's choices`

### Task 8: Review sheet in three groups

**Files:**
- Create: `lib/domain/reviewEdits.ts` and test
- Modify: `components/import/ImportReviewDrawer.tsx`, `components/import/ImportReviewRow.tsx`, `lib/domain/importMessages.ts` and test

**Interfaces — Consumes:** the GET and PATCH shapes of Task 7, `HoldingForm` and `PATCH /api/holdings/[id]` (Task 5), the outcomes of Task 6. **Produces:**
```ts
export type RowState = { checked: boolean; type: string; category: string | null; holdingId: string | null; remember: boolean; chosen: boolean };
export type ReviewRow = { id: string; direction: "credit" | "debit"; payeeKey: string | null; group: ReviewGroup; sorted: Sorted; state: RowState };
/** What changes when the owner edits one row, including other rows of the same payee. */
export function applyChoice(rows: ReviewRow[], id: string, change: Partial<RowState>): Record<string, RowState>;
```

Rules:
1. The groups look like the spec's drawing. Each title shows its count. Saved rows and rows in closed months sit at the bottom of their group and cannot be changed.
2. Ready and Left out rows start ticked, and both go with the save. Otherwise an upload could never be finished. Needs you rows start unticked.
3. A row in Needs you is ticked and `chosen` as soon as it has everything it needs. Ticking a filled-in guess does the same. Without its category or holding it cannot be ticked. It stays in place until the next load, so the list does not jump.
4. "Remember" is on by default. It shows only on `chosen` rows that are not salary and have a payee key.
5. A choice with Remember on also fills in the other rows of the same payee and direction in Needs you that the owner has not touched. They are ticked, except investments: one broker can stand for many funds, so those are filled in but stay unticked.
6. Credits have no category any more. Their types are salary, extra credit, own transfer and left out, shown in plain words.
7. The holding list ends with "Add a holding…", which opens `HoldingForm`. A row with `sip_amount_changed` offers "Update SIP to ₹6,000". After either, the sheet loads again and keeps unsaved edits.
8. The button says "Save". The line above it counts ticked rows: "71 to save, 7 to leave out. 6 still need you." The salary question from stage 1 stays.

- [ ] **Step 1: Write the failing tests** for `applyChoice`: rules 3 and 5, a payee without a key fills in nothing, a credit is not filled in by a debit, a row the owner already changed is left alone. And for the counting line, including 0 in each place.
- [ ] **Step 2: Run** `npx vitest run lib/domain`. Expected: FAIL, `applyChoice` is not defined.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Check in a browser** with a stubbed server: pick a category for one payee and see its other rows fill in; add a holding from a row; update a SIP amount; save with one row left in Needs you; keyboard only, and at 375 px wide.
- [ ] **Step 5: Run the gate.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: review statements in three groups`

### Task 9: Remembered payees, notes and go-live check

**Files:**
- Create: `components/settings/RememberedPayees.tsx`, `app/api/payee-choices/[id]/route.ts` and test, `supabase/checks/stage2a-preflight.sql`
- Modify: `app/(app)/settings/page.tsx`, `notes/decision-log.md`, `notes/bug-registry.md`, `notes/test-matrix.md`, `notes/feature-registry.md`, `CLAUDE.md`, `tests/db/migrations.dbtest.ts`

- [ ] **Step 1: Write the failing tests.** The route calls `delete_payee_choice` (Task 1) and answers 404 for `not_found`. The preflight runs read-only on the stage 1 schema and on the new one.
- [ ] **Step 2: Run** `npx vitest run app/api/payee-choices && npm run test:db`. Expected: FAIL, the route and the check file do not exist.
- [ ] **Step 3: Implement.** Settings lists each payee with what it is sorted as, and Remove. The preflight reports: whether stage 1 is applied, users with both Transport and Travel, waiting rows by stored type, and investments without a holding.
- [ ] **Step 4: Update the notes.** Decision log: investments are no longer typed in by hand; nothing is saved without a category or holding; sorting runs when an upload is opened. Bug registry: the sorting faults from the spec, each with its test.
- [ ] **Step 5: Run the gate** and `npx next build`. Expected: PASS.
- [ ] **Step 6: Commit** `docs: record stage 2A rules and go-live check`
- [ ] **Step 7: Hand over to the owner, and stop.** The owner runs the `PAISA_STATEMENTS` test, then the preflight. Only after the owner agrees: back up, apply the two migrations, deploy, then review a real statement together and count the rows in "Needs you".
