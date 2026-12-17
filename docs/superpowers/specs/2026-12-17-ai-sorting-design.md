# AI sorting, with corrections and "Ask each time"

Date: 2026-12-17. Status: approved by the owner on 2026-12-17.

This fills the slot left open in `2026-12-16-statement-driven-tracking-design.md`, section 3, rule 4. It builds
on stage 2A (branch `feat/sorting-and-holdings`), which is finished but not live.

Each choice is marked by where it came from:

- **[Owner]** said by the owner.
- **[Shown]** proposed in conversation and accepted, or not corrected.
- **[Call]** made while writing this document. Not yet seen by the owner.

## Intent

After an upload, the owner wants rows sorted without having to pick a category for each one. Fixed rules and
remembered payees do most of it. A decision model sorts the new payees that are left. It can be wrong, so a
mistake must be easy to correct, and the correction must last. Some payees, such as a friend, are paid for
something else each time, so one remembered answer is wrong for them.

## Goals

- **[Owner]** The model sorts new payees automatically. Its answers are applied, not offered as suggestions.
- **[Owner]** If it is wrong, the owner corrects it later, also after saving.
- **[Owner]** A correction is remembered. Next month the same payee gets the corrected answer.
- **[Owner]** A payee who is paid for different things is handled by a rule: "Always" or "Ask each time".
- **[Owner]** One Save press. Nothing reaches the month's totals before it.
- **[Owner]** Payee names may be sent to the model. Sensitive data may not.

## Non-goals

- The model deciding salary, credits, investments or transfers between the owner's accounts **[Shown]**.
- Correcting saved credits and salaries. That stays in stage 2B.
- Using the sender's note. The project rule stays: the note never sorts a row **[Shown]**.
- Training a model, or an agent with several steps. One question per payee is enough **[Shown]**.

## Anti-goals

The project has failed, even if it runs, when:

- an AI answer cannot be told apart from the owner's own choice;
- a UPI ID, phone, account, card, mandate or reference number, or the owner's own name leaves the app;
- the model being slow, busy or gone stops the owner from reviewing or saving;
- the owner corrects a payee and the old answer comes back.

## What we know

From a throwaway test on two real statements (141 rows, October and November 2026), with
`perplexity/pplx-decider-v1.3:free` on OpenRouter:

- It was asked about 41 payees, one row each. It gave an answer for 22 and said "Cannot tell" for 19. Twelve of
  those 19 were people. No answer looked wrong, but the owner has not confirmed each one.
- Confidence is not a good filter. Some answers that looked right scored under 50%.
- Once October's payees are remembered, November has 9 rows from unknown payees out of 57. The model answered 4.
- The free service is slow and sometimes refuses. The 41 payees took 9 minutes.
- The free limit is 50 requests a day, or 1,000 after buying $10 of credit. The free offer can end at any time.
- Every test request demanded a provider that keeps no data and does not collect it, and the free model accepted
  it. OpenRouter lists that model's endpoint as zero-retention. Its documentation does not say outright that the
  demand is enforced on this API.
- The request was `POST https://openrouter.ai/api/v1/decisions` with `model`, `state` (the facts in section 3),
  `provider: { zdr: true, data_collection: "deny" }`, and one question of type `choice`, whose `criteria` map each
  answer to a short description. The reply has `answers.<question>.choice` and `.confidence`. A busy service
  answers 429.
- None of the 30 rows from payees it could not tell had a note saying what the payment was for.

In the code today:

- A row can be corrected until it is saved. After that, the only way back is undoing the whole upload within
  7 days. "Correct it later" does not exist yet.
- A remembered payee is always applied. There is only a "Remember" tick, on by default.

## Approaches

**Using the model**

1. **Rules and memory only.** Free and private. About 9 rows a month wait for the owner.
2. **A "Suggest" button.** Names are sent only when pressed, and the owner confirms each answer.
3. **Automatic suggestions.** Ready when the upload is opened, but each still needs confirming.
4. **Automatic and applied. Picked by the owner:** "this should be happening automatically, not as suggestion. If
   it took it wrong we can eventually correct it". The trade-off is that a wrong answer can be saved and count
   until it is noticed. The AI mark and corrections after saving are there for that.

**A payee paid for different things**

1. **"Always" or "Ask each time" for each payee. Picked by the owner.** Costs a few taps a month.
2. **Read the note.** The bank text has no useful notes today, so it would not help.
3. **The latest choice always applies**, as today. Files this month's dinner under last month's travel.

## Design

### 1. Order of rules

The first one that applies wins. Steps 6 and 8 are new.

| # | Rule | Result |
|---|------|--------|
| 1 | The owner's choice for this row | sorted |
| 2 | Own transfers, then reversed payments | left out |
| 3 | Salary | as today |
| 4 | SIPs | as today |
| 5 | Remembered payee, "Always" | sorted (an investment still needs its holding confirmed, as today) |
| 6 | Remembered payee, "Ask each time" | **waits for the owner**, with the last choice filled in: "Last time: Travel" |
| 7 | Well-known names | as today |
| 8 | **The model's stored answer for this payee** | sorted, marked "Sorted by AI" |
| 9 | Anything else | waits for the owner, no guess |

Sorting itself stays a pure function that runs when an upload is opened. It reads stored answers and never calls
the model.

### 2. Asking the model

- **Who is asked about [Shown].** Payees of waiting money-out rows that reach step 9, when the payee has a
  stable key, a name that can be read and no stored answer. For a card payment the name is the shop and city left in
  the bank's text. Each payee is asked about once, not once per row. Money coming in is never asked about.
- **Payees the owner sorted first [Call].** If the model had not answered by then, it is still asked. Its answer then
  only decides "Always" or "Ask each time" (section 4). It never replaces the owner's category.
- **What it can answer [Call].** The owner's own expense categories, plus "Investment", "Own transfer" and
  "Cannot tell". These three leave the row waiting. They are offered so that a fund payment is not forced into a
  spending category. "Other" is not offered, because it would hide a guess.
- **Any category it gives is applied, whatever its confidence [Call].** The confidence is stored, so a limit can
  be added later if real use shows it is needed.
- **The answer is stored per payee [Call]**, also when it is "Cannot tell", so no payee is sent twice. It is kept
  apart from the owner's choices. If its category is deleted, the answer goes too and the payee is asked again.
- **When it runs [Call].** By itself after an upload, and again when an upload with unanswered payees is opened.
  The owner never waits for it: the sheet opens at once, shows "Sorting 12 new payees…", and rows move as answers
  arrive. A row the owner has already touched does not change. Each answer is stored as it arrives, so closing
  the sheet loses nothing.
- **When it fails.** If the service is busy, over its limit, gone or not set up, the rows wait for the owner, as
  today. The sheet says "12 payees could not be sorted by AI". The next opening tries again.
- **Model [Call].** `OPENROUTER_API_KEY` and the model name are server settings. The default is the tested free
  model. Moving to a paid one is a settings change. Paid models cost well under one cent per upload.

### 3. What may leave the app

Sent, for one payee: the name, that money went out, how it was paid (UPI, card, NEFT and so on), whether it went
to a shop's QR code, the amount rounded to two digits (₹1,794 becomes ₹1,800), the day of the month, and how many
payments there were.

Never sent: UPI IDs, phone, account, card, mandate and reference numbers, bank codes, the note, the exact amount,
the full date, the balance, the file name, and any word of the owner's own name.

- The filter keeps only what it recognises as safe. Words with a digit and masked parts are dropped. If an `@` or a
  number of four or more digits is still there, the payee is not sent.
- **The owner's name [Call]** is the account holder printed in the statement. Today it is read at upload and thrown
  away, so it is now kept with the upload, along with the name in Settings. If neither is known, nothing is sent.
- Every request demands a provider that keeps no data and does not train on it. If there is none, nothing is sent.
- **[Call]** Settings gets a switch, "Sort new payees with AI", with one sentence on what is sent. Anyone can sign up
  to this app, so it starts off for every account, and the review sheet offers to turn it on. The owner does that
  once. With it off, nothing is sent and sorting works as it does today.

### 4. "Always" or "Ask each time"

This replaces the "Remember" tick.

- **Where it starts [Shown].** Until the owner picks one, it follows what is known about the payee: "Always" if a
  well-known name or the model recognised it, otherwise "Ask each time". If the model answers later, a shop moves to
  "Always" by itself **[Call]**. "Investment" and "Own transfer" count as recognised. "Cannot tell" does not.
- **These are "Always" unless the owner picks otherwise [Call]:** money coming in, every payee remembered before this
  change, and every payee while AI sorting is off. That is how they behave today.
- **Changing a payee** offers three choices **[Shown]**. The one that matches how the payee is treated now is
  selected **[Call]**: "From now on" for an "Always" payee, "Ask each time" for the others. So correcting one
  payment to a friend never turns the friend into "Always".

```
07 Nov  Example Travels      ₹300     Food  [AI]   →  Travel
        (•) From now on     ( ) Just this time     ( ) Ask each time
```

- "From now on" makes it "Always" with the new answer. "Just this time" leaves what is remembered alone.
  "Ask each time" stores the answer only as "last time".
- **A waiting "Ask each time" row needs one tap [Shown]:** tick it to keep the last choice, or change it.

```
09 Nov  A Friend             ₹500     Last time: Travel     [ ] keep     [Change]
```

- **Only "Just this time" is offered [Call]** when the payment was sorted as salary, a SIP, an own transfer or a
  reversal. Those rules come before remembered payees, so "From now on" would not hold.
- **Other rows of the same payee in the upload.** With "Always" they are filled in and ticked, including rows in
  "Ready" that the model sorted, so one correction fixes them all. Today only rows in "Needs you" are filled in.
  With "Ask each time" they are filled in but stay unticked **[Call]**, as investments do now. Rows the owner has
  touched never change.
- **The owner's choice always beats the model's answer**, in every later upload.
- **Settings** lists every payee with how it is sorted, "Always" or "Ask each time", and "AI" where the model
  decided. The owner can switch the mode or remove it **[Shown]**. A removed payee waits for the owner next time, and
  the model is not asked about it again **[Call]**, so a wrong answer cannot return that way.

### 5. Review and save

- The three groups stay. Rows sorted by the model are in "Ready", ticked, with an "AI" mark **[Shown]**.
- One Save press, as today **[Owner]**. It may be pressed while the model is still working. Rows without an answer
  stay waiting **[Call]**.
- A saved row keeps the fact that the model sorted it **[Shown]**.

### 6. Correcting a saved row

- **Where [Call].** Monthly Entry gets a list of the month's statement payments: every money-out row that was saved or
  left out, with "Change" on each and the AI mark where it applies. A filter shows only "Sorted by AI". Because left
  out rows are listed too, a correction can itself be corrected.
- **What can change [Call].** Any of these can become an expense with a category, an investment with a holding, an own
  transfer, or left out. The last two are not in the month's totals.
- **It asks the same question as section 4,** with the same one selected.
- **Other saved payments [Shown].** If the same payee has others that were sorted the same way in open months, also
  from before payees were remembered, the app offers "Also change 3 other payments". The tick starts on when the
  model had sorted them, and off when the owner had **[Call]**.
- **Closed months** are refused with the usual message, and the owner can reopen the month. Other payments in
  closed months are not changed, and the app says how many **[Call]**.
- **There is no time limit** while the month is open **[Call]**.
- One correction is all-or-nothing, including its audit record with the old and new values. It takes the same lock
  as save and undo. Saving the same correction twice changes nothing.
- A corrected row loses its AI mark and counts as the owner's choice. Undo of the upload still removes it, and the
  row comes back with the corrected choice.
- A correction does not teach a SIP its payee **[Call]**. Only a save does.

## Rule changes to log

1. "A guess is never saved as a fact" in `CLAUDE.md` becomes: **an AI answer may be saved, only as one of the
   owner's spending categories, always marked as AI, and always correctable.** The save still refuses an expense
   without a category and an investment without a holding.
2. The decision log rejected "save with a default and correct later", because nobody goes back. The owner now
   accepts this for AI answers. The mark, the filter and the correction exist so that going back is easy.
3. The earlier spec's anti-goal, "a number on screen is a quiet guess", still stands. A marked AI answer is not quiet.
4. "Remember" becomes "Always" or "Ask each time".
5. Payee names leave the app for the first time.
6. "Imported rows never become ledger rows except through the commit RPC" becomes: through the save function or the
   correction function.

## Constraints

- Everything in `CLAUDE.md`: access rules on every user-owned table, one all-or-nothing database function for
  anything that writes several ledger rows, an audit record for every destructive action, no secrets in the browser.
- Migrations already on the branch are not edited. This adds new ones.
- The repo is public. Tests use invented names only, and never call the real service.

## Build order

Two stages, each usable on its own. Corrections come first, because applying AI answers without them is not safe.

1. **Correct a saved payment**, with "From now on" and "Just this time".
2. **AI sorting and "Ask each time"**, together: the model's answer is what tells a shop from a person. This adds the
   filter, the switch, the AI mark, the "Sorted by AI" filter and the third choice to corrections.

Stage 2A goes live before any of this.

## Testing

- **Sorting:** each step of the order, above all that "Ask each time" is never applied by itself and that the
  owner's choice beats a stored AI answer.
- **The friend:** Travel in October with "Ask each time"; November waits with "Last time: Travel"; choosing Food
  saves Food and leaves October as Travel.
- **The wrong answer:** the model says Food, it is saved, then corrected to Travel "from now on". October shows
  Travel, and November's rows from that payee are Travel without asking the model.
- **The filter:** for every text layout the bank uses, nothing on the "never sent" list appears in the request.
- **Starting mode:** a shop the model recognises after the owner sorted it becomes "Always"; a person stays "Ask each
  time"; a mode the owner picked never changes by itself.
- **The service:** switch off, owner's name unknown, busy, over its limit, no key, an answer that is not on the list,
  and a category that was deleted meanwhile. Each leaves the rows waiting and the sheet usable.
- **Correction, against a real Postgres:** each kind of change, several payments at once, a closed month, another
  user's row, the same correction twice, and undo afterwards.
- **A replay of the two real statements on the owner's machine,** run by hand with the owner's agreement, because it
  asks the real service: with October sorted, about 4 of November's rows are sorted by AI and at most 12 wait for
  the owner.

## Left to the builder

Table and column names, how the background work is run and retried, the wording sent to the model and the category
descriptions, how many payees are asked about at once, and visual details within the current look.
