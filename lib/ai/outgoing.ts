import { normalizeText, readPayee, withoutTitle } from "@/lib/sorting/payee";
import type { AnswerKind } from "@/lib/sorting/payeeMode";
import type { SortableRow } from "@/lib/sorting/sortRows";

/**
 * The only code that builds what leaves the app. It keeps what it recognises as safe and drops the rest:
 * never a UPI ID, a number, the sender's note, the exact amount or date, or the owner's name.
 */

export type OutgoingFacts = {
  money: "out";
  how: "UPI" | "IMPS" | "NEFT" | "card at a shop" | "automatic debit mandate";
  amount_rupees_about: number;
  day_of_month: number;
  other_party: string;
  paid_by_shop_qr: boolean;
  payments_like_this_in_statement: number;
};

/** The bank can put a note or a name anywhere in a text with another layout, so nothing of it is sent. */
const LAYOUTS: [RegExp, OutgoingFacts["how"]][] = [
  [/^UPI-/i, "UPI"],
  [/^IMPS-/i, "IMPS"],
  [/^NEFT\s+(?:CR|DR)-/i, "NEFT"],
  [/^POS\b/i, "card at a shop"],
  [/^ACH\s+D-/i, "automatic debit mandate"],
];

/** How the UPI IDs behind shops' QR codes start. */
const SHOP_QR =
  /-\s*(?:paytmqr|paytm[-.]|bharatpe|q\d{6}|gpay-\d|phonepemerchant|mab\.|vyapar|getepay|razorpay|rzp|payu|cashfree|ezetap|pinelabs|billdesk)[^\s@]*@/i;
const BANK_CODE = /(?:^|-)\s*[A-Z]{4}0[A-Z0-9]{6}\s*(?:-|$)/i;
const MASKED = /X{4,}|\*|^X{2,}$/i;
const UNSAFE = /@|\p{Nd}{4}/u;

/** Whether a word gives away one of these names, also when it is joined to others: "TESTUSER". Null without a name. */
function ownWordTest(ownNames: string[]): ((word: string) => boolean) | null {
  const names = ownNames
    .map((name) => normalizeText(withoutTitle(name)).split(" ").filter((w) => /[A-Z]/.test(w)))
    .filter((words) => words.length);
  if (!names.length) return null;
  const own = names.flatMap((words) => [...words, words.join("")]);
  return (word) => own.some((o) => word === o || (o.length >= 4 && word.includes(o)));
}

/** The part of the bank's text that names the payee, or null when that is not certain. */
function nameText(text: string, how: OutgoingFacts["how"]): string | null {
  const { name, key } = readPayee(text);
  if (how === "card at a shop" || how === "automatic debit mandate") {
    return text.includes("@") ? null : (key?.split(" ").slice(1).join(" ") ?? null);
  }
  // With a bank code in the name, it ran on into parts that are not the name, perhaps as far as the note.
  if (!name || BANK_CODE.test(name)) return null;
  const parts = name.split("-");
  // A UPI ID can have a dash and cannot have a space, so a last part without one may be the start of the ID.
  while (parts.length > 1 && (how !== "UPI" || !/\s/.test(parts.at(-1)!.trim()))) parts.pop();
  return parts.join(" ");
}

/** What is sent about the rows of one payee, or null when nothing may be sent. */
export function outgoingFacts(rows: SortableRow[], ownNames: string[]): OutgoingFacts | null {
  const isOwn = ownWordTest(ownNames);
  const latest = rows.reduce<SortableRow | undefined>((a, b) => (a && a.date > b.date ? a : b), undefined);
  if (!isOwn || !latest) return null;

  const text = latest.narration.trim();
  const how = LAYOUTS.find(([layout]) => layout.test(text))?.[1];
  const name = how ? nameText(text, how) : null;
  if (!how || name === null) return null;

  const kept = name.split(/\s+/).filter((t) => !t.includes("@") && !MASKED.test(t) && !/\d/.test(t));
  const party = normalizeText(kept.join(" "))
    .split(" ")
    .filter((w) => w && !isOwn(w))
    .join(" ");
  if (!party || UNSAFE.test(party)) return null;

  return {
    money: "out",
    how,
    amount_rupees_about: toTwoDigits(latest.amountPaise / 100),
    day_of_month: Number(latest.date.slice(8, 10)),
    other_party: party,
    paid_by_shop_qr: how === "UPI" && SHOP_QR.test(text),
    payments_like_this_in_statement: rows.length,
  };
}

/** 1,794 → 1,800 and 1,23,456 → 1,20,000 */
function toTwoDigits(rupees: number): number {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(rupees, 1))) - 1);
  return Math.round(rupees / unit) * unit;
}

/** One answer the model can give. */
export type Option = { label: string; description: string; kind: AnswerKind; categoryId: string | null };

const DESCRIPTIONS = new Map([
  ["food", "Eating out, food delivery, groceries, tea stalls"],
  ["travel", "Cabs, fuel, trains, flights, hotels, tolls, parking"],
  ["rent", "Monthly house rent"],
  ["utilities", "Electricity, water, gas, phone, internet, building maintenance"],
  ["shopping", "Clothes, electronics, household goods, online shopping"],
  ["health", "Doctors, medicines, hospitals, gym"],
  ["entertainment", "Films, events, games"],
  ["subscriptions", "Recurring digital services"],
  ["insurance", "Insurance premiums"],
  ["loan emi", "Loan instalments"],
  ["credit card", "Paying a credit card bill"],
  ["cash", "Cash withdrawn"],
  ["bank charges", "Fees the bank takes"],
]);

const NOT_CATEGORIES: Option[] = [
  {
    label: "Investment",
    description: "Mutual funds, SIPs, shares, gold, fixed deposits",
    kind: "investment",
    categoryId: null,
  },
  { label: "Own transfer", description: "Moved to the owner's own other account", kind: "own_transfer", categoryId: null },
  {
    label: "Cannot tell",
    description: "The facts do not show what it was for, for example an unnamed person",
    kind: "cannot_tell",
    categoryId: null,
  },
];
/** "Other" would hide a guess. */
const NOT_OFFERED = new Set(["other", ...NOT_CATEGORIES.map((o) => o.label.toLowerCase())]);

/** The owner's expense categories, without any that says something about a person, and three that are not spending. */
export function answerOptions(categories: { id: string; name: string }[], ownNames: string[]): Option[] {
  const isOwn = ownWordTest(ownNames) ?? (() => false);
  const safe = categories.filter(({ name }) => {
    if (NOT_OFFERED.has(name.trim().toLowerCase()) || UNSAFE.test(name)) return false;
    return !normalizeText(name).split(" ").some((w) => w.length > 1 && isOwn(w));
  });
  return [
    ...safe.map(({ id, name }): Option => {
      const description = DESCRIPTIONS.get(name.trim().toLowerCase()) ?? "Spending the owner calls this";
      return { label: name, description, kind: "category", categoryId: id };
    }),
    ...NOT_CATEGORIES,
  ];
}
