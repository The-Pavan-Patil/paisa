import { outgoingFacts, type OutgoingFacts } from "@/lib/ai/outgoing";
import { readPayee, titleCase } from "@/lib/sorting/payee";
import type { SortableRow, SortContext, Sorted, SortedBy } from "@/lib/sorting/sortRows";
import { wellKnown } from "@/lib/sorting/wellKnown";

export type PayeeToAsk = {
  payeeKey: string;
  /** "Corner Shop", for Settings. */
  label: string;
  facts: OutgoingFacts;
};

/** With any other rule, the row already has an answer that does not come from its payee. */
const OPEN: readonly (SortedBy | null)[] = [null, "payee", "owner"];

/**
 * The payees of waiting payments that the model has not answered yet, each once. Those with a payment that
 * still has no guess come first. A payee the owner sorted is asked about too: the answer then only decides
 * between "Always" and "Ask each time".
 */
export function payeesToAsk(
  waiting: SortableRow[],
  sorted: Map<string, Sorted>,
  ctx: SortContext,
  ownNames: string[],
): PayeeToAsk[] {
  if (!ctx.ai.on) return [];
  const settled = new Set([
    ...ctx.ai.answers.map((a) => a.payeeKey),
    ...ctx.choices.filter((c) => c.direction === "debit" && c.mode !== null).map((c) => c.payeeKey),
  ]);

  const groups = new Map<string, { rows: SortableRow[]; label: string; hasNoGuess: boolean }>();
  for (const row of waiting) {
    const by = sorted.get(row.id)?.by ?? null;
    if (row.direction !== "debit" || row.ownAccount || !OPEN.includes(by)) continue;
    const { key, name, searchText } = readPayee(row.narration);
    if (key === null || settled.has(key) || wellKnown(searchText) || wellKnown(key)) continue;

    // Without a name the key is how it was paid, then who: "POS PUNE CORNER BAKERY".
    const label = titleCase(name ?? key.split(" ").slice(1).join(" "));
    const group = groups.get(key) ?? { rows: [], label, hasNoGuess: false };
    group.rows.push(row);
    group.hasNoGuess ||= by === null;
    groups.set(key, group);
  }

  return [...groups]
    .sort(([, a], [, b]) => Number(b.hasNoGuess) - Number(a.hasNoGuess))
    .flatMap(([payeeKey, { rows, label }]) => {
      const facts = outgoingFacts(rows, ownNames);
      return facts ? [{ payeeKey, label, facts }] : [];
    });
}
