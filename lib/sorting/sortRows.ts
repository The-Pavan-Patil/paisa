import { ROW_TYPE_LABELS } from "@/lib/domain/importMessages";
import { formatPaise } from "@/lib/money";
import { formatDay, formatMonthLabel } from "@/lib/month";
import type { ImportResolutionType } from "@/types/database";
import { normalizeText, readPayee } from "./payee";
import { payeeMode, type AiContext, type PayeeMode } from "./payeeMode";
import { matchSips, type Sip, type SipMatch } from "./sip";
import { wellKnown } from "./wellKnown";

export type SortableRow = {
  id: string;
  date: string;
  direction: "credit" | "debit";
  amountPaise: number;
  narration: string;
  bankRef: string | null;
  ownAccount: boolean;
  /** Set when the owner decided this row. It keeps that, and the other rows are sorted around it. */
  chosen?: { type: ImportResolutionType; category: string | null; holdingId: string | null };
};

export type SortContext = {
  employerName: string | null;
  /** Salaries already set, by month ("YYYY-MM"). The default counts only for a month that has none. */
  salaryPaiseByMonth: Record<string, number>;
  /** Saved statement rows that are their month's salary. `setIt`: the month's amount came from this row. */
  savedSalaries: { month: string; amountPaise: number; setIt: boolean }[];
  defaultSalaryPaise: number | null;
  sips: Sip[];
  savedSips: { holdingId: string; date: string }[];
  choices: {
    direction: "credit" | "debit";
    payeeKey: string;
    type: ImportResolutionType;
    category: string | null;
    holdingId: string | null;
    /** What the owner picked for this payee, if anything. */
    mode: PayeeMode | null;
  }[];
  ai: AiContext;
};

export const SORTED_BY = ["owner", "own_transfer", "reversal", "salary", "sip", "payee", "known_name", "ai"] as const;
/** The rule that decided a row. */
export type SortedBy = (typeof SORTED_BY)[number];

export type Sorted = {
  type:
    | "salary_credit"
    | "additional_credit"
    | "expense"
    | "investment_debit"
    | "own_transfer"
    | "ignore"
    | "pending";
  category: string | null;
  holdingId: string | null;
  /** False when the owner has to look at the row. */
  sure: boolean;
  /** Shown to the owner. */
  reason: string | null;
  flag: "confirms_salary" | "sip_amount_changed" | null;
  /** Null when no rule applied. */
  by: SortedBy | null;
};

const BEFORE_PAYEES: ReadonlySet<SortedBy | null> = new Set(["own_transfer", "reversal", "salary", "sip"] as const);

/** These rules come before remembered payees, so remembering a payee does not change what they decide. */
export function beatsPayee(by: SortedBy | null): boolean {
  return BEFORE_PAYEES.has(by);
}

const REVERSAL_DAYS = 5;
const SALARY_WORD = /(?<![a-z])salary(?![a-z])/i;

const PENDING: Sorted = {
  type: "pending", category: null, holdingId: null, sure: false, reason: null, flag: null, by: null,
};

const monthOf = (row: SortableRow) => row.date.slice(0, 7);
const days = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Types from before statement imports had their own. */
export function currentType(type: ImportResolutionType): Sorted["type"] {
  if (type === "credit") return "additional_credit";
  return type === "investment" ? "investment_debit" : type;
}

/** A credit with the employer's name, the word "salary", or exactly the month's salary. */
function looksLikeSalary(row: SortableRow, ctx: SortContext): boolean {
  if (row.direction !== "credit") return false;
  const employer = normalizeText(ctx.employerName ?? "");
  if (employer && ` ${normalizeText(row.narration)} `.includes(` ${employer} `)) return true;
  if (SALARY_WORD.test(row.narration)) return true;
  return row.amountPaise === (ctx.salaryPaiseByMonth[monthOf(row)] ?? ctx.defaultSalaryPaise);
}

/** A charge and the same amount back, under one bank reference. Unclear groups are left alone. */
function findReversals(rows: SortableRow[]): Map<string, string> {
  const groups = new Map<string, SortableRow[]>();
  for (const row of rows) {
    if (!row.bankRef) continue;
    const key = `${row.bankRef}|${row.amountPaise}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const reversedOn = new Map<string, string>();
  for (const [a, b, ...more] of groups.values()) {
    if (!a || !b || more.length || a.direction === b.direction) continue;
    if (Math.abs(days(a.date) - days(b.date)) > REVERSAL_DAYS) continue;
    const later = a.date > b.date ? a.date : b.date;
    reversedOn.set(a.id, later).set(b.id, later);
  }
  return reversedOn;
}

/**
 * One row per month is the salary, also across uploads: the one equal to the owner's own amount, then the
 * largest. `commit_statement_import_batch` decides the same way.
 */
function sortSalaries(rows: SortableRow[], ctx: SortContext): Map<string, Sorted> {
  const result = new Map<string, Sorted>();
  const months = new Set(rows.map(monthOf));
  for (const month of months) {
    const set = ctx.salaryPaiseByMonth[month];
    const label = formatMonthLabel(month);
    const saved = ctx.savedSalaries.filter((s) => s.month === month).sort((a, b) => b.amountPaise - a.amountPaise)[0];
    // An amount that only came from a saved row is not the owner's own, so a larger row can still replace it.
    const own = saved?.setIt && saved.amountPaise === set ? undefined : set;
    const compare = (a: number, b: number) => Number(a === own) - Number(b === own) || a - b;
    const [first, ...others] = rows
      .filter((r) => monthOf(r) === month)
      .sort(
        (a, b) =>
          compare(b.amountPaise, a.amountPaise) || a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
      );
    const salary: Sorted = { ...PENDING, type: "salary_credit", sure: true, by: "salary" };
    if (saved && compare(saved.amountPaise, first!.amountPaise) >= 0) {
      others.push(first!);
    } else if (set === undefined) {
      result.set(first!.id, { ...salary, reason: `Sets your salary for ${label}` });
    } else if (set === first!.amountPaise) {
      result.set(first!.id, { ...salary, reason: "Matches your salary", flag: "confirms_salary" });
    } else {
      const reason = `Your salary is ${formatPaise(set)}. This is ${formatPaise(first!.amountPaise)}.`;
      result.set(first!.id, { ...salary, sure: false, reason });
    }
    for (const other of others) {
      result.set(other.id, { ...salary, reason: `Extra credit. Another payment is your ${label} salary.` });
    }
  }
  return result;
}

function sortSip(match: SipMatch, row: SortableRow, sips: Sip[]): Sorted {
  const investment: Sorted = { ...PENDING, type: "investment_debit", by: "sip" };
  const amount = formatPaise(row.amountPaise);
  if (match.kind === "several") {
    return { ...investment, reason: `Could be any of ${match.holdingIds.length} SIPs of ${amount}` };
  }
  const sip = sips.find((s) => s.holdingId === match.holdingId)!;
  const linked = { ...investment, holdingId: match.holdingId };
  switch (match.kind) {
    case "sure":
      return { ...linked, sure: true, reason: `Matches your ${sip.name} SIP` };
    case "first_time":
      return { ...linked, reason: `Looks like your ${sip.name} SIP. Confirm it once.` };
    case "amount_changed":
      return {
        ...linked,
        reason: `Your ${sip.name} SIP is ${formatPaise(sip.amountPaise)}. This is ${amount}.`,
        flag: "sip_amount_changed",
      };
  }
}

/**
 * What each row is, and whether the owner has to look at it. The first rule that applies wins: the
 * owner's choice, own transfers, reversals, salary, SIPs, remembered payees, well-known names, the model's stored
 * answer. The rest has no guess.
 */
export function sortRows(rows: SortableRow[], ctx: SortContext): Map<string, Sorted> {
  const result = new Map<string, Sorted>();
  const left = () => rows.filter((r) => !result.has(r.id));

  const chosenAs = (type: Sorted["type"]) => rows.filter((r) => r.chosen && currentType(r.chosen.type) === type);
  for (const { id, chosen } of rows) {
    if (!chosen) continue;
    const { category, holdingId } = chosen;
    const type = currentType(chosen.type);
    result.set(id, { ...PENDING, type, category, holdingId, sure: true, reason: "Your choice", by: "owner" });
  }

  for (const row of left()) {
    if (row.ownAccount) {
      const reason = "Between your own accounts";
      result.set(row.id, { ...PENDING, type: "own_transfer", sure: true, reason, by: "own_transfer" });
    }
  }

  // A charge the owner counts as an expense is not undone by its refund, so that pair is left open.
  for (const [id, date] of findReversals([...left(), ...chosenAs("ignore")])) {
    if (result.has(id)) continue;
    result.set(id, { ...PENDING, type: "ignore", sure: true, reason: `Reversed on ${formatDay(date)}`, by: "reversal" });
  }

  const salaries = [...left().filter((r) => looksLikeSalary(r, ctx)), ...chosenAs("salary_credit")];
  for (const [id, salary] of sortSalaries(salaries, ctx)) {
    if (!result.has(id)) result.set(id, salary);
  }

  const payees = new Map(rows.map((r) => [r.id, readPayee(r.narration)]));
  const debits = left()
    .filter((r) => r.direction === "debit")
    .map((r) => ({ id: r.id, date: r.date, amountPaise: r.amountPaise, payeeKey: payees.get(r.id)!.key }));
  const settled = chosenAs("investment_debit").flatMap(({ date, chosen }) =>
    chosen?.holdingId ? [{ holdingId: chosen.holdingId, date }] : [],
  );
  const matches = matchSips(debits, ctx.sips, [...ctx.savedSips, ...settled]);

  for (const row of left()) {
    const payee = payees.get(row.id)!;

    const match = matches.get(row.id);
    if (match) {
      result.set(row.id, sortSip(match, row, ctx.sips));
      continue;
    }

    const choice =
      payee.key === null
        ? undefined
        : ctx.choices.find((c) => c.direction === row.direction && c.payeeKey === payee.key);
    if (choice) {
      const { direction, payeeKey, mode: picked, category, holdingId } = choice;
      const type = currentType(choice.type);
      const always = payeeMode({ direction, payeeKey, picked }, ctx.ai) === "always";
      result.set(row.id, {
        ...PENDING,
        type,
        category,
        holdingId,
        // One broker or clearing house can stand for many funds, so the holding is only a suggestion.
        sure: always && type !== "investment_debit",
        reason: always ? "You chose this before" : `Last time: ${category ?? ROW_TYPE_LABELS[type]}`,
        by: "payee",
      });
      continue;
    }

    const known = row.direction === "debit" ? wellKnown(payee.searchText) : null;
    if (known) {
      const { type, category, sure, name } = known;
      result.set(row.id, { ...PENDING, type, category, sure, reason: `Known name: ${name}`, by: "known_name" });
      continue;
    }

    const answer = row.direction === "debit" ? ctx.ai.answers.find((a) => a.payeeKey === payee.key) : undefined;
    if (answer?.kind === "category" && answer.category) {
      const { category } = answer;
      result.set(row.id, { ...PENDING, type: "expense", category, sure: true, reason: "Sorted by AI", by: "ai" });
      continue;
    }

    result.set(row.id, PENDING);
  }

  return result;
}
