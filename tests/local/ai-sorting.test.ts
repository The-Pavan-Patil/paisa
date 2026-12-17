import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerOptions } from "@/lib/ai/outgoing";
import { payeesToAsk } from "@/lib/ai/payeesToAsk";
import { reviewGroup } from "@/lib/domain/importReview";
import { buildStagingRows } from "@/lib/domain/statementStaging";
import { decide, type Decision } from "@/lib/integrations/openrouter";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";
import { readPayee } from "@/lib/sorting/payee";
import { sortRows, type SortableRow, type SortContext, type Sorted } from "@/lib/sorting/sortRows";

/**
 * Sorts two statements of the owner, with new payees sorted by the real model. Payee names leave this machine,
 * and it uses most of the 50 free questions of a day, so it only runs when the owner asks for it:
 *   PAISA_ASK_AI=1 PAISA_STATEMENTS="/path/older.xls:/path/newer.xls" \
 *     node --env-file=.env node_modules/vitest/vitest.mjs run tests/local/ai-sorting.test.ts
 * Only counts are printed and compared, so neither the output nor a failure shows anything private.
 */
const paths = (process.env.PAISA_STATEMENTS ?? "").split(":").filter(Boolean);

/** The free model answers at most 20 questions a minute. */
const PAUSE_MS = 3_500;
/** The extra wait before each try, for when the service is busy. After the last one the payee stays unanswered. */
const TRIES_MS = [0, 10_000, 30_000];
/** This many payees in a row without an answer is no short delay, but perhaps the limit for the day. */
const MAX_BUSY_PAYEES = 3;

const MAX_WAITING = 12;

/** What every new account has. The owner's own categories are in the database, which this does not use. */
const CATEGORIES = [
  "Food", "Travel", "Rent", "Utilities", "Shopping", "Health", "Entertainment", "Subscriptions", "Insurance",
  "Loan EMI", "Credit card", "Cash", "Bank charges", "Other",
].map((name) => ({ id: name, name }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An error from reading the file could name it, so it is not passed on. */
function readStatement(i: number): { rows: SortableRow[]; holder: string } {
  try {
    const parsed = parseHdfcXls(readFileSync(paths[i]!));
    const rows = buildStagingRows(parsed, [parsed.accountHolder]).map((r) => ({
      id: r.dedup_key,
      date: r.txn_date,
      direction: r.direction,
      amountPaise: r.amount_paise,
      narration: r.narration_raw,
      bankRef: r.bank_ref,
      ownAccount: r.staging_meta.own_account,
    }));
    return { rows, holder: parsed.accountHolder };
  } catch {
    throw new Error(`file ${i + 1} could not be read`);
  }
}

async function ask(question: Parameters<typeof decide>[0]): Promise<Decision> {
  let decision: Decision = { status: "busy" };
  for (const wait of TRIES_MS) {
    await sleep(wait + PAUSE_MS);
    decision = await decide(question);
    if (decision.status !== "busy") break;
  }
  return decision;
}

/** Asks about this statement's new payees, one at a time, and adds the answers to `ctx`. */
async function askAbout(rows: SortableRow[], ctx: SortContext, ownNames: string[]) {
  const options = answerOptions(CATEGORIES, ownNames);
  const criteria = Object.fromEntries(options.map((o) => [o.label, o.description]));
  const payees = payeesToAsk(rows, sortRows(rows, ctx), ctx, ownNames);

  const count = { payees: payees.length, recognised: 0, cannotTell: 0, unanswered: 0 };
  let busyInARow = 0;
  for (const [i, { payeeKey, facts }] of payees.entries()) {
    const decision = await ask({ facts, criteria });
    const asked = `Stopped after ${i + 1} of ${payees.length} payees.`;
    if (decision.status === "unavailable") {
      throw new Error(`The AI service cannot be used: no key, a refused request, or the model is gone. ${asked}`);
    }
    busyInARow = decision.status === "busy" ? busyInARow + 1 : 0;
    if (busyInARow === MAX_BUSY_PAYEES) {
      throw new Error(`The AI service stays busy, perhaps because today's limit is used up. ${asked}`);
    }
    const option = decision.status === "answered" ? options.find((o) => o.label === decision.choice) : undefined;
    if (!option) {
      count.unanswered += 1;
      continue;
    }
    count[option.kind === "cannot_tell" ? "cannotTell" : "recognised"] += 1;
    ctx.ai.answers.push({ payeeKey, kind: option.kind, category: option.kind === "category" ? option.label : null });
  }
  return count;
}

const waitingIn = (rows: SortableRow[], sorted: Map<string, Sorted>) =>
  rows.filter((r) => reviewGroup({ review_status: "pending", sorted: sorted.get(r.id)! }) === "needs_you");

/** Remembers each waiting row as the owner's choice, without a mode. Which category does not matter here. */
function sortByHand(waiting: SortableRow[], sorted: Map<string, Sorted>, ctx: SortContext) {
  const choices = new Map<string, SortContext["choices"][number]>();
  for (const { id, direction, narration } of waiting) {
    const payeeKey = readPayee(narration).key;
    const guess = sorted.get(id)!;
    if (payeeKey === null || guess.type === "salary_credit") continue; // neither is ever remembered
    const type = guess.type !== "pending" ? guess.type : direction === "debit" ? "expense" : "additional_credit";
    const category = type === "expense" ? (guess.category ?? "Shopping") : null;
    choices.set(`${direction} ${payeeKey}`, { direction, payeeKey, type, category, holdingId: null, mode: null });
  }
  ctx.choices.push(...choices.values());
}

const RUN = process.env.PAISA_ASK_AI === "1" && paths.length === 2;

describe.skipIf(!RUN)("AI sorting of two real statements", () => {
  it(`leaves at most ${MAX_WAITING} rows of the newer one for the owner`, { timeout: 20 * 60_000 }, async () => {
    const older = readStatement(0);
    const newer = readStatement(1);
    // Checked before the first question, because a wrong file would use up the day's limit for nothing.
    // An upload leaves out rows that an earlier one had.
    const known = new Set(older.rows.map((r) => r.id));
    const newRows = newer.rows.filter((r) => !known.has(r.id));
    const inOrder = older.rows.some((o) => newRows.every((n) => o.date < n.date));
    expect(newRows.length > 0 && inOrder, "the first file is the older one, and the second has rows of its own").toBe(true);
    const ownNames = [older.holder, newer.holder];
    expect(ownNames.every(Boolean), "both files name the account holder, whose name is never sent").toBe(true);
    const ctx: SortContext = {
      employerName: null, salaryPaiseByMonth: {}, savedSalaries: [], defaultSalaryPaise: null, sips: [], savedSips: [],
      choices: [], ai: { on: true, answers: [] },
    };
    const report = (name: string, rows: SortableRow[], asked: Awaited<ReturnType<typeof askAbout>>) => {
      const sorted = sortRows(rows, ctx);
      const waiting = waitingIn(rows, sorted);
      const how = waiting.map((r) => sorted.get(r.id)!);
      const noGuess = how.filter((s) => s.by === null).length;
      const investments = how.filter((s) => s.type === "investment_debit").length;
      const byAi = [...sorted.values()].filter((s) => s.by === "ai").length;
      console.log(
        `${name} file: ${rows.length} rows. Asked about ${asked.payees} payees: ${asked.recognised} recognised, ` +
          `${asked.cannotTell} "cannot tell", ${asked.unanswered} without an answer. ${byAi} rows sorted by AI, ` +
          `${waiting.length} wait: ${noGuess} without a guess, ${investments} investments, ` +
          `${waiting.length - noGuess - investments} to confirm.`,
      );
      return { sorted, waiting };
    };

    const first = report("older", older.rows, await askAbout(older.rows, ctx, ownNames));
    sortByHand(first.waiting, first.sorted, ctx);

    const second = report("newer", newRows, await askAbout(newRows, ctx, ownNames));
    expect(second.waiting.length).toBeLessThanOrEqual(MAX_WAITING);
  });
});
