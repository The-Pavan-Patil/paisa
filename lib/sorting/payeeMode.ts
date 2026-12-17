import type { PayeeAnswerKind, PayeeMode } from "@/types/database";
import { wellKnown } from "./wellKnown";

export type { PayeeMode };
export type AnswerKind = PayeeAnswerKind;

export type AiContext = {
  /** The owner's switch. While it is off, no stored answer is used. */
  on: boolean;
  answers: { payeeKey: string; kind: AnswerKind; category: string | null }[];
};

const RECOGNISED: readonly AnswerKind[] = ["category", "investment", "own_transfer"];

/**
 * Whether the last choice for a payee is applied, or only offered. A shop is paid for one kind of thing. A
 * friend is not, so a payee that neither a well-known name nor the model recognises is asked about each time.
 */
export function payeeMode(
  payee: { direction: "credit" | "debit"; payeeKey: string; picked: PayeeMode | null },
  ai: AiContext,
): PayeeMode {
  if (payee.picked) return payee.picked;
  if (payee.direction === "credit" || !ai.on || wellKnown(payee.payeeKey)) return "always";
  const answer = ai.answers.find((a) => a.payeeKey === payee.payeeKey);
  return answer && RECOGNISED.includes(answer.kind) ? "always" : "ask";
}
