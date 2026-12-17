export type Payee = {
  /** "SWIGGY LIMITED", without titles such as MR or MRS. */
  name: string | null;
  /** The same payee has the same key in every export. Null when nothing stable is left. */
  key: string | null;
  /** What well-known names are looked up in. Never the sender's note. */
  searchText: string;
};

const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/i;
const MASKED_ACCOUNT = /^[X*]{2,}\d*$/i;
const MASK = /X{4,}|\*+/i;
const TITLES = /^(?:(?:MR|MRS|MS|MISS|DR)(?:\.\s*|\s+))+/i;

/** Upper case, letters and digits only, single spaces: "Apple.com/bill" → "APPLE COM BILL". */
export function normalizeText(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
}

/** "CORNER SHOP" → "Corner Shop" */
export function titleCase(text: string): string {
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** "MR. A B EXAMPLE" → "A B EXAMPLE" */
export function withoutTitle(name: string): string {
  return name.trim().replace(TITLES, "");
}

/** The parts of the text that hold the other party's name, or null when the text has no party. */
function partyOf(text: string): string | null {
  const parts = text.split("-").map((p) => p.trim());

  // UPI-<name>-<UPI ID>-<bank code>-<reference>-<note>
  if (/^UPI-/i.test(text)) {
    let end = parts.findIndex((p) => p.includes("@"));
    if (end < 0) end = parts.findIndex((p) => IFSC.test(p)) - 1; // the mask hid the @ as well
    return (end >= 1 ? parts.slice(1, end) : parts.slice(1, 2)).join("-");
  }

  // IMPS-<reference>-<name>-<bank>-<masked account>-<note>
  if (/^IMPS-/i.test(text)) {
    const account = parts.findIndex((p, i) => i >= 4 && MASKED_ACCOUNT.test(p));
    return (account > 0 ? parts.slice(2, account - 1) : parts.slice(2, 3)).join("-");
  }

  // NEFT CR-<bank code>-<name>-<note>-<reference>
  if (/^NEFT\s+(?:CR|DR)-/i.test(text)) return parts[2] ?? "";

  return null;
}

/** Who was paid, or who paid, according to the bank's text. */
export function readPayee(narration: string): Payee {
  const text = narration.trim();

  const party = partyOf(text);
  if (party !== null) {
    const name = withoutTitle(party).replace(/\s+/g, " ") || null;
    const searchText = normalizeText(name ?? "");
    // A hidden name would be the same key for every payee the bank hides.
    return { name, key: name && !MASK.test(name) ? searchText || null : null, searchText };
  }

  const searchText = normalizeText(text);

  // Only the mandate stays the same each month. The code after it changes.
  const ach = text.match(/^ACH\s+D-\s*(.+)$/i)?.[1]?.split("-");
  if (ach) {
    const mandate = normalizeText((ach.length > 1 ? ach.slice(0, -1) : ach).join(" "));
    return { name: null, key: mandate ? `ACH ${mandate}` : null, searchText };
  }

  // POS <masked card> <terminal> <05NOV26> <10:15:30> <city and shop>
  const stable = /^POS\b/i.test(text)
    ? text.replace(/^POS\s+(?:[\dX*]{4,}(?:\s+|$))*(?:\d{2}[A-Z]{3}\d{2}\s+\d{2}:\d{2}:\d{2}(?:\s+|$))?/i, "POS ")
    : text.replace(new RegExp(MASK, "gi"), " ").replace(/\d+/g, " ");
  return { name: null, key: normalizeText(stable) || null, searchText };
}
