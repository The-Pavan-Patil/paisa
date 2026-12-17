# Statement-driven tracking and live portfolio

Date: 2026-12-16. Status: approved by the owner on 2026-12-16. Amended the same day after reading two real
HDFC statements (October and November 2026). Amended parts are marked **[Statements]**.

Each choice below is marked by where it came from:

- **[Owner]** said by the owner.
- **[Shown]** proposed in conversation and not corrected.
- **[Call]** made while writing this document. Not yet seen by the owner.

## Intent

The owner is a salaried person in India who banks with HDFC. At month end they upload the bank
statement. From that one upload they want to:

1. see what share of the month's salary went to investments and to expenses;
2. see a live portfolio of what they hold: SIPs, liquid funds, gold and FDs;
3. see spending by category (food, travel and so on) next to last month, and judge for themselves
   whether it is too much.

The upload, review, save and undo steps exist. The sorting and tracking do not work yet.

## Goals

- **[Owner]** The statement is the source of truth. An investment is recorded only when a statement
  shows the money leaving.
- **[Owner]** Rows are sorted by fixed rules now. A decision model comes later.
- **[Owner]** Investments are tracked by fund code ("SIP code") and valued live.
- **[Owner]** The month shows expenses and investments as a percent of salary.
- **[Owner]** Expenses are an overview by category, compared with last month.
- **[Owner]** A credit card bill is one expense line, "Credit card".

## Non-goals

- Budgets, limits, or "you are overspending" warnings. **[Owner]** The owner judges that.
- Reading credit card statements. **[Owner]**
- The decision model itself.
- Banks other than HDFC, and PDF statements. Both are existing limits.
- Live prices for individual stocks, sovereign gold bonds, PPF or NPS. **[Call]** They can be listed
  as holdings and are shown at the amount invested.
- Adding SIPs automatically on their debit day. This could be added on top later.

## Anti-goals

The project has failed, even if it runs, when:

- a number on screen is a quiet guess, for example an unknown payment filed as "Other Expense";
- the same money is counted twice (salary, a SIP, a re-uploaded row, a hand-typed entry);
- month end takes longer because the owner must repeat the same choices every month.

## What is wrong today

Confirmed by running the parser on made-up HDFC rows:

- Every ACH debit becomes an investment, including loan EMIs and insurance premiums.
- UPI payments to Zerodha and Groww become expenses.
- `includes("POS")` matches "DEPOSIT", so a fixed deposit becomes "Shopping" (`lib/parsers/hdfc-xls.ts:199`).
- A transfer to the owner's own name counts as an expense or a credit. The rule needs the name twice.
- The first transaction is dropped if the file has no separator row under the header (`hdfc-xls.ts:373`).

Confirmed on the real statements **[Statements]**:

- The bank hides part of the payee text in some rows and not in others, even for the same payee in one file.
  The duplicate check uses that text, so a second export can make an old row look new.
- A refund can be printed as a negative withdrawal. The app drops it. In November this lost 1 of 57 rows.
- The statement's own summary (balances and row counts) and its date range are not read, because the labels
  and layout differ from what the parser expects.

Confirmed by reading the code, not by running it against a database:

- There is no SIP or holding record. Imported investments are saved as kind `other` with the fund name
  as free text.
- A salary row is added as an extra credit when salary is already set (PRD: it should be skipped).
- Re-uploading an overlapping statement fails. The unique index on `(user_id, dedup_key)` rejects the
  repeated rows that `app/api/import/upload/route.ts:185` still inserts.
- Saving some rows marks the batch `committed`, so the rest can never be saved.
- Every row is filed under the month picked at upload, whatever its own date.
- Nothing checks `month_locks`, so a closed month can still be changed.
- Saved expenses and investments cannot be corrected. The only fix is undoing the batch within 7 days.
- Price refresh records a fund's price but never updates the value of a fund holding. No units are stored.
- The dashboard only shows the current calendar month.
- The ledger rows of a save are all-or-nothing, but the upload's status and the audit record are separate
  writes (`commit/route.ts:153-169`). Undo deletes rows one at a time and ignores errors
  (`lib/domain/statementImportUndo.ts:41-63`).

## Constraints

- `CLAUDE.md` and the PRD apply: staging before ledger, one all-or-nothing save, access rules on every
  user-owned table, an audit record for every destructive action, money in whole paise.
- Formula and product changes need a `notes/decision-log.md` entry. The ones here are under
  "Rule changes to log".
- Fund prices come from mfapi.in, which is free and needs no key. Checked on 2026-12-16:
  - `/mf/search?q=` finds funds by name. `/mf/{code}/latest` gives the latest price.
  - `/mf/{code}?startDate=&endDate=` gives a range, newest first, with `DD-MM-YYYY` dates.
  - An unknown code returns HTTP 200, `"SUCCESS"` and an empty list. A market holiday also gives an empty list.
  - Search lists dead funds. Code 118610 last had a price in 2018, code 118857 in 2013.
  - Prices have five decimals. `price_snapshots.price_paise` is whole paise, which is too coarse here.
  - Its site says both "no rate limiting" and that rate limiting applies, so responses must be cached.
- Grams-based gold uses GoldAPI and needs `GOLDAPI_KEY`.
- The existing tests all pass while the faults above exist. Database behaviour is only mocked today.
- The owner supplied two real HDFC exports in a row. They stay outside the repo and are never committed.

## Approaches

1. **The statement drives everything. Picked by the owner: "statement should be source of truth".** A list
   of holdings is used to recognise rows. Investments are recorded only from the statement. New units
   appear only after an upload.
2. **The SIP schedule drives and the statement confirms.** The portfolio is current all month, but a paused
   or bounced SIP counts until corrected, and it needs a daily job and a way to reverse entries.
3. **No SIP list, choose the fund at import.** Least to build, but the choice repeats every month, missed
   SIPs go unnoticed, and FDs and gold have nowhere to keep their details.

## Design

### 1. Holdings (the SIP section)

A holding is one thing the owner has invested in. It is reference data, not a ledger: money still lives in
`investment_entries`. Holdings are added and edited on the Portfolio page, or while reviewing a row.

| Type | What the owner enters | How it is valued |
|------|-----------------------|------------------|
| Fund (SIP, liquid, gold fund) | fund picked by name search; SIP amount and day if it is a SIP | units × latest price |
| FD | principal, yearly rate, start date, maturity date | calculated from the rate |
| Gold by weight | grams, purity | grams × gold price × purity |
| Other (stocks, PPF, NPS, broker) | name | amount invested |

- **Units already owned [Shown].** A fund or gold holding can start with units (or grams), the amount
  invested, and an "as of" date. **[Call]** Purchases and withdrawals dated on or before that date count in
  their month but do not change units, so importing an older statement cannot count them twice.
- **Dead funds [Call].** A fund with no price in the last 30 days cannot be added. The app says it looks closed.
- **FD value [Call].** Compounded quarterly, and stops growing at maturity. An "interest is paid out" option
  keeps the value at the principal. Tax deducted is ignored. The value comes from the FD's own terms, so a
  linked debit row does not add to it.
- **No typing in investments by hand.** The statement is the only source **[Owner]**, so the "Add investment"
  form leaves Monthly Entry **[Call]**. What the owner held before is entered as units already owned. Expenses
  and credits can still be typed in, for cash.

### 2. Reading the statement

- **Rows are filed by their own date [Call].** The month picker at upload goes away. The app shows what it
  found, for example "1 Nov to 30 Nov 2026, 84 rows". A statement may span months.
- **Part-month uploads [Owner].** The owner may upload an unfinished month and later the full month. Rows
  from the first upload are recognised, whether already saved or still waiting. Only the new days are added.
- **Negative withdrawals [Statements]** are money coming back, and are read as credits.
- **Completeness check [Call].** Opening balance plus credits minus debits should equal the closing balance,
  and the number of rows should equal the bank's own count. If not, the app says rows may be missing. This warns and does not block. If the file has no summary
  balances, the app says it could not check. It must not derive them from the rows, as the parser does now
  (`hdfc-xls.ts:416-427`), because then the check always passes.
- **Repeats [Call].** Rows already seen are not stored again. The app reports how many, and links to the
  earlier upload if any are still waiting there. Two genuinely separate payments that look the same (same
  day, payee and amount) must both be kept. **[Statements]** A row is identified by its date, amount, direction,
  bank reference number, and position among identical rows in the file. The bank text is not used, because the
  bank masks it. On both real statements, uploading any first part and then the full month gave no duplicates
  and no losses, at all 139 possible cut points. Rows saved before this change have no reference number, so
  they are recognised by date, amount, direction and running balance.
- **Closed months.** Nothing in a closed month can be added, changed or removed until it is reopened, as the
  PRD says. This covers imports, hand entry and corrections. **[Call]** One exception: linking an investment
  to a holding and filling in its units, because neither changes anything the month shows.
- **Reopening [Call].** Reopening a month also reopens any later closed months, because their carry-forward
  depends on it. The preview lists them first.

### 3. Sorting

Parsing and sorting become separate steps. Sorting takes one row plus the owner's holdings and past choices,
and returns what the row is, its category or holding, whether the app is **sure** or **unsure**, and a short
reason such as "Matches your Parag Parikh SIP". The first rule that applies wins **[Shown]**:

1. **SIPs.** A debit matches an active SIP when the amount is equal and the date is from 1 day before to
   5 days after the SIP day **[Call]**.
   - First time: the SIP is filled in, but the row is unsure. The owner confirms it once **[Shown]**.
   - After that, the same mandate, amount and date range is sure. **[Statements]** In `ACH D- <mandate>-<code>`
     the mandate number stays the same each month and the last code changes, so only the mandate is compared.
   - Same bank text, different amount: unsure, with an offer to update the SIP amount.
   - Several SIPs with the same amount: if there are as many rows as SIPs, give one to each. Otherwise unsure.
2. **Past choices.** A payee the owner has sorted before gets the same answer, and is sure. The most recent
   choice wins. **[Call]** For investments, only "this is an investment" is remembered as sure. The holding is
   filled in but unsure, because one broker or clearing house can stand for many funds. Each row has a
   "Remember this" tick, on by default **[Call]**. Remembered payees are listed in Settings and can be
   removed **[Call]**.
3. **Well-known names.** A built-in list, matched on whole words. Sure, except where noted.
   - Food, travel, shopping, subscriptions, utilities, health.
   - Card bill payments go to "Credit card".
   - Lenders go to "Loan EMI" and insurers to "Insurance", both expenses **[Call]**.
   - Fund platforms, brokers, clearing corporations and FD bookings are investments, but unsure, because the
     bank text does not say which holding.
4. **Anything else** is unsure and has no guess **[Shown]**. The decision model later slots in here.

Special rows:

- **Salary [Shown].** Recognised by the employer name, the word "salary", or an amount equal to the salary
  set for that month.
  - Salary already set, same amount: confirms it. Nothing is added.
  - Salary already set, different amount: unsure. The owner keeps their figure or uses the statement's **[Call]**.
  - Salary not set: the row sets it.
  - A salary counts for the month it lands in the bank, whichever month it was earned in **[Owner]**. The
    owner is paid in arrears, and spends and invests that money in the month it arrives.
  - A second salary row in the same month is an extra credit, as today, so it is not in the percentage base.
- **Own transfers [Shown].** Left out of both totals. Recognised when the other party has the account
  holder's full name, or by a past choice.
- **Split rows [Call].** One investment debit can be split across several holdings. The parts must add up to the
  debit. A split the owner has confirmed is filled in again, and is sure, when the same bank text and amount
  come back.
- **Withdrawals [Shown].** A credit from a fund or a matured FD reduces that holding and is not extra income.
  Always unsure the first time, because the owner must say which holding.
- **Reversed debits [Call].** A returned debit and its matching credit are both suggested as "left out".
- **Already typed in by hand [Call].** If a row has the same month, type and amount as a hand entry, the app
  asks if it is the same one. If yes, the two are linked and nothing is added.

**Categories [Call].** The set becomes: Food, Travel, Rent, Utilities, Shopping, Health, Entertainment,
Subscriptions, Insurance, Loan EMI, Credit card, Cash, Bank charges, Other. The existing "Transport" is
renamed "Travel" and keeps its history. Categories the owner made are untouched.

### 4. Review and save

The review sheet has three groups instead of the Credits and Expenses tabs:

```
Needs you (6)
  05 Nov  ACH D- T00001...MANDATE    ₹5,000   [Investment ▾] [Parag Parikh Flexi ▾]  [x] Remember
  07 Nov  UPI to R Kumar            ₹18,000   [Choose ▾]
Ready (71)                                    all ticked, can be changed
  02 Nov  Swiggy                       ₹450   Expense · Food      You chose this before
Left out (7)                                  salary confirmed, own transfers
```

- Nothing is saved until the owner presses Save **[Shown]**. One save is all-or-nothing, including the
  upload's status and the audit record. Undo and delete work the same way.
- Rows not saved stay waiting, and the upload stays open until every row is saved or left out.
- Undo removes everything saved from that upload, within 7 days of the last save **[Call]**. Undo and delete
  must both work on a part-saved upload. Today both would leave its saved entries behind.
- A saved row can be corrected later **[Call]**: change its category or holding, or change what it is
  (expense, investment, left out). The change is all-or-nothing and audited.
- Saving never waits on a price service. Units are filled in afterwards.

### 5. Units and live value

- **Units [Call]** = amount ÷ the first price published on or after the debit date, kept to 3 decimals. If no
  price is out yet, the holding shows "units pending" and the next refresh fills them in. Filling in is safe
  to repeat.
- The result can differ slightly from the fund house's figure, because the allotment day may differ and
  stamp duty (0.005%) is ignored. The owner can correct the units on any purchase **[Call]**.
- **Withdrawals** remove units the same way, or the number the owner types.
- **Gold by weight** needs the grams typed at review, because the statement only shows rupees.
- **Prices** refresh when the Portfolio is opened and the stored price is over 12 hours old **[Call]**, or with
  the existing button. Every price shows its date. If a service is down, the last known price stays with its
  date. Without a gold key, weight-based gold shows the amount invested and says why.
- Portfolio shows each holding's invested amount, current value, gain or loss, and total.
- **After a withdrawal [Call]**, "invested" falls by the average cost of what was sold. If ₹1,00,000 grew to
  ₹1,20,000 and ₹60,000 is withdrawn, invested becomes ₹50,000, worth ₹60,000. The ₹10,000 made on the part
  sold is shown separately as gain already taken out. A matured FD closes, and its interest is shown the same
  way. For "Other" holdings, invested never goes below zero and any extra is gain.
- **Old entries [Call].** Investments saved before this work appear as "Not linked to a holding", at the
  amount invested, and can be linked.
- **Missed SIPs [Shown].** If uploaded statements cover a SIP's day plus 5 days and no row matched, the month
  and the holding say "No debit found in November".

### 6. Month overview

At the top of the Dashboard, with a month switcher that opens on the latest month with saved statement rows **[Call]**:

```
November              Amount     % of salary    vs October
Investments          ₹25,000        29%          same
Expenses             ₹42,500        50%          +₹2,000
  Rent               ₹18,000        21%          same
  Food                ₹9,350        11%          +₹2,250
  Travel              ₹6,800         8%          −₹1,200
```

- Percentages use the fixed salary only. Extra credits are not in the base **[Shown]**.
- No salary set: amounts show, and the percent column asks for the salary. No data last month: "—".
- Clicking a category lists its payments **[Shown]**.
- Investments shows money put in. Money taken out is a separate line, shown only when there is some **[Call]**.
- Monthly Entry stays for hand entry and closing. Its salary box is prefilled from the default salary in
  Settings, which is stored today but unused **[Call]**.

## Rule changes to log

1. Withdrawals are their own ledger concept and a new term in the balance **[Call]**:
   `remaining = salary + credits + carry-forward in + withdrawals − investments − expenses`.
   Counting them as credits would inflate income. Leaving them out would make the balance disagree with the
   bank. They stay out of "Total available", so the savings rate does not change. The PRD's "Remaining = Total
   available − Total outflow" and the formula in `CLAUDE.md` need updating to match. The undo code and the
   `linked_table` check must both learn the new table.
2. Imported rows are filed by their own date, not a chosen month.
3. A salary row confirms salary already set, instead of becoming an extra credit.
4. Investments are no longer typed in by hand.
5. Linking a holding and filling in units is allowed in a closed month.

## Assumptions the owner has not confirmed

1. **There may be real data in the app.** Stage 1 starts by checking what is saved and which migrations are
   applied. Nothing already saved is deleted or moved automatically. If old entries sit in the wrong month,
   the owner sees the list and decides.
2. **One debit may cover several SIPs.** Splitting a row across holdings is included, because adding it later
   would mean reworking save, undo and correction. If every SIP is its own debit, it can be dropped.

## Build order

Each stage is usable on its own.

1. **Trustworthy import:** repeats, part-saved uploads, rows filed by date, salary, closed months, the
   dropped first row, the completeness check.
2. **Holdings, sorting and review.**
3. **Month overview.**
4. **Units and live portfolio.**

## Testing

- Sorting, SIP matching, units and FD value are pure functions with direct tests, including every fault
  listed above.
- Save, part-save, undo, correction, re-upload and closed months need tests against a real Postgres. Mocks
  would not catch the re-upload failure.
- A full pass with a real statement before this is called done.

## Left to the builder

Table and column names, how closed months are enforced, where prices are stored (with at least five decimals),
how bank text is reduced to a stable payee key, the contents of the well-known names list, and visual details
within the current look.

## Noticed, not included

- A negative carry-forward is treated as zero (`lib/calculations/monthSummary.ts`), though the PRD supports
  negative months. It affects the balance, not these percentages.
