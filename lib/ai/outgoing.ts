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
  [/^IMPS-\d+-/i, "IMPS"],
  [/^NEFT\s+(?:CR|DR)-[A-Z]{4}0[A-Z0-9]{6}-/i, "NEFT"],
  [/^POS\b/i, "card at a shop"],
  [/^ACH\s+D-/i, "automatic debit mandate"],
];

/** How the UPI IDs behind shops' QR codes start. */
const SHOP_QR =
  /-\s*(?:paytmqr|paytm[-.]|bharatpe|q\d{6}|gpay-\d|phonepemerchant|mab\.|vyapar|getepay|razorpay|rzp|payu|cashfree|ezetap|pinelabs|billdesk)[^\s@]*@/i;
const BANK_CODE = /(?:^|-)\s*[A-Z]{4}0[A-Z0-9]{6}\s*(?:-|$)/i;
const MASKED = /X{4,}|\*|^X{2,}$/i;
const UNSAFE = /@|\p{Nd}{4}/u;
/** In words of the owner's name. A shorter start, such as "SAI", is a word of many other names. */
const MIN_PART = 4;
const MAX_SPLIT = 4;

/** Whether the text is these words and nothing else, written together in any order. */
function isMadeOf(text: string, words: string[]): boolean {
  const ends = new Set([0]);
  for (let at = 0; at < text.length; at++) {
    if (ends.has(at)) for (const w of words) if (text.startsWith(w, at)) ends.add(at + w.length);
  }
  return ends.has(text.length);
}

/**
 * Takes the owner's name out of these words. The bank cuts names short, joins them and splits them, and prints
 * them in any order: "VENKATESH SUBRAM", "TESTUSER", "SAI KUMAR" for Saikumar. Null without a name to look for.
 */
function ownNameFilter(ownNames: string[]): ((words: string[]) => string[]) | null {
  const own = ownNames.flatMap((name) => normalizeText(withoutTitle(name)).split(" ").filter((w) => /[A-Z]/.test(w)));
  if (!own.length) return null;

  const initials = own.filter((w) => w.length === 1);
  const long = own.filter((w) => w.length >= MIN_PART);
  const isOwn = (text: string) =>
    initials.includes(text) ||
    // "RAMKSEN". Only initials together, such as "KA", can be anything.
    (own.some((w) => w.length > 1 && text.includes(w)) && isMadeOf(text, own)) ||
    (text.length >= MIN_PART && long.some((w) => w.startsWith(text)));

  return (words) => {
    const drop = new Set<number>();
    words.forEach((word, i) => {
      if (isOwn(word) || long.some((w) => word.includes(w))) drop.add(i);
      for (let end = i + 2; end <= Math.min(i + MAX_SPLIT, words.length); end++) {
        if (isOwn(words.slice(i, end).join(""))) for (let at = i; at < end; at++) drop.add(at);
      }
    });
    return words.filter((_, i) => !drop.has(i));
  };
}

/** The part of the bank's text that names the payee, or null when that is not certain. */
function nameText(text: string, how: OutgoingFacts["how"]): string | null {
  const { name, key } = readPayee(text);
  if (how === "card at a shop" || how === "automatic debit mandate") {
    return text.includes("@") ? null : (key?.split(" ").slice(1).join(" ") ?? null);
  }
  if (!name) return null;
  const parts = name.split("-");
  // With a bank code or a reference after the name, it ran on into other parts, perhaps as far as the note.
  if (BANK_CODE.test(name) || parts.slice(1).some((p) => /\d{4}/.test(p))) return null;
  // A UPI ID can have a dash and cannot have a space, so a last part without one may be the start of the ID.
  while (parts.length > 1 && (how !== "UPI" || !/\s/.test(parts.at(-1)!.trim()))) parts.pop();
  return parts.join(" ");
}

/** What is sent about the rows of one payee, or null when nothing may be sent. */
export function outgoingFacts(rows: SortableRow[], ownNames: string[]): OutgoingFacts | null {
  const withoutOwn = ownNameFilter(ownNames);
  const latest = rows.reduce<SortableRow | undefined>((a, b) => (a && a.date > b.date ? a : b), undefined);
  if (!withoutOwn || !latest) return null;

  const text = latest.narration.trim();
  const how = LAYOUTS.find(([layout]) => layout.test(text))?.[1];
  const name = how ? nameText(text, how) : null;
  if (!how || name === null) return null;

  const kept = name.split(/\s+/).filter((t) => !t.includes("@") && !MASKED.test(t) && !/\d/.test(t));
  const words = withoutOwn(normalizeText(kept.join(" ")).split(" ").filter(Boolean));
  const party = words.join(" ");
  // From a letter or two the model can only guess, and its answer would be applied.
  if (!words.some((w) => w.length >= 3) || UNSAFE.test(party)) return null;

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
  const withoutOwn = ownNameFilter(ownNames) ?? ((words) => words);
  const safe = categories.filter(({ name }) => {
    const known = name.trim().toLowerCase();
    if (NOT_OFFERED.has(known)) return false;
    if (DESCRIPTIONS.has(known)) return true; // says nothing about a person
    if (name.includes("@") || (name.match(/\p{Nd}/gu)?.length ?? 0) >= 4) return false;
    // A letter alone is more often the end of "Kid's" than an initial.
    const words = normalizeText(name).split(" ").filter((w) => w.length > 1);
    return withoutOwn(words).length === words.length;
  });
  return [
    ...safe.map(({ id, name }): Option => {
      const description = DESCRIPTIONS.get(name.trim().toLowerCase()) ?? "Spending the owner calls this";
      return { label: name, description, kind: "category", categoryId: id };
    }),
    ...NOT_CATEGORIES,
  ];
}
