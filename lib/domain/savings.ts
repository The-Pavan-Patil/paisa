import { formatPaise } from "@/lib/money";
import type { SavingsMonth } from "@/lib/queries/savings";

/** Savings below zero read as a shortfall. They are never shown as 0. */
export function savingsText(paise: number): string {
  return paise < 0 ? `short by ${formatPaise(-paise)}` : formatPaise(paise);
}

/** What a month added (+) or used (−). */
export function signedText(paise: number): string {
  if (paise === 0) return formatPaise(0);
  return `${paise > 0 ? "+" : "−"}${formatPaise(Math.abs(paise))}`;
}

/** The months worth a line in the history: any with money in or out, and the month in progress. */
export function historyMonths(months: SavingsMonth[]): SavingsMonth[] {
  return months.filter((m) => m.inProgress || m.moneyInPaise !== 0 || m.moneyOutPaise !== 0);
}

export type BankCheckPart = { label: string; text: string; warn?: boolean };

/** Why the account's own movement differs from the leftover. In and out always; the rest only when not zero. */
export function bankCheckParts(bank: SavingsMonth["bank"]): BankCheckPart[] {
  const parts: BankCheckPart[] = [
    { label: "In", text: formatPaise(bank.inPaise) },
    { label: "Out", text: formatPaise(bank.outPaise) },
  ];
  const optional: [string, number][] = [
    ["Own transfers", bank.ownTransfersPaise],
    ["Left out", bank.leftOutPaise],
    ["Waiting", bank.waitingPaise],
    ["Typed by hand", bank.manualPaise],
  ];
  for (const [label, paise] of optional) {
    if (paise !== 0) parts.push({ label, text: signedText(paise) });
  }
  if (bank.unaccountedPaise !== 0) {
    parts.push({ label: "Not explained", text: signedText(bank.unaccountedPaise), warn: true });
  }
  return parts;
}
