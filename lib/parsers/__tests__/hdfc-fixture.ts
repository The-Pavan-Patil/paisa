import * as XLSX from "xlsx";

/** One invented bank row. A refund is a negative `withdrawal`, as HDFC prints it. */
export type FixtureTxn = {
  /** DD/MM/YY */
  date: string;
  text: string;
  ref?: string;
  withdrawal?: number;
  deposit?: number;
};

const COLUMNS = 7;
const STARS = "*".repeat(20);

function paise(rupees: number): number {
  return Math.round(rupees * 100);
}

function row(cells: Record<number, unknown>): unknown[] {
  return Array.from({ length: COLUMNS }, (_, i) => cells[i] ?? "");
}

/** An HDFC export with the real layout and made-up contents. */
export function buildHdfcWorkbook(o: {
  txns: FixtureTxn[];
  opening: number;
  from: string;
  to: string;
  separator?: boolean;
  summary?: boolean;
}): Buffer {
  const rows: unknown[][] = [
    row({ 0: "HDFC BANK Ltd." }),
    row({}),
    row({ 0: `Statement From  :  ${o.from}         To  :  ${o.to}` }),
    row({}),
    ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"],
  ];
  if (o.separator !== false) rows.push(Array.from({ length: COLUMNS }, () => STARS));

  let balance = paise(o.opening);
  let debits = 0;
  let credits = 0;
  let debitCount = 0;
  let creditCount = 0;
  for (const t of o.txns) {
    // The bank counts a negative withdrawal as a debit, in both the sum and the count.
    if (t.withdrawal !== undefined) {
      balance -= paise(t.withdrawal);
      debits += paise(t.withdrawal);
      debitCount += 1;
    }
    if (t.deposit !== undefined) {
      balance += paise(t.deposit);
      credits += paise(t.deposit);
      creditCount += 1;
    }
    rows.push([t.date, t.text, t.ref ?? "", t.date, t.withdrawal ?? "", t.deposit ?? "", balance / 100]);
  }

  rows.push(row({}), row({ 0: STARS }));
  if (o.summary !== false) {
    rows.push(
      row({ 0: "STATEMENT SUMMARY  :-" }),
      row({ 0: "Opening Balance", 4: "Debits", 5: "Credits", 6: "Closing Bal" }),
      row({ 0: o.opening, 4: debits / 100, 5: credits / 100, 6: balance / 100 }),
      row({}),
      row({ 4: "Dr Count", 5: "Cr Count" }),
      row({ 4: debitCount, 5: creditCount }),
    );
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
