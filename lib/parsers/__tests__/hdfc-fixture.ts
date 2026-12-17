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
  /** HDFC prints it in a cell of its own, without a label. */
  holder?: string;
  /** The lines under it, such as the address. */
  address?: string[];
}): Buffer {
  const rows: unknown[][] = [
    row({ 0: "HDFC BANK Ltd." }),
    row({ 0: o.holder }),
    ...(o.address ?? []).map((line) => row({ 0: line })),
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

/**
 * An invented December in bank order. It holds the cases that make rows hard to tell apart: two equal
 * payments to one shop on one day, two identical rows with no reference, and a charge with its refund.
 */
export const DECEMBER: FixtureTxn[] = [
  { date: "01/12/26", text: "UPI-HOME OWNER-OWNER@EXAMPLE-RENT", ref: "0000000000400001", withdrawal: 18000 },
  { date: "02/12/26", text: "UPI-TEA STALL-Q111122223@YBL-PAYMENT", ref: "0000000000400002", withdrawal: 20 },
  { date: "02/12/26", text: "UPI-TEA STALL-Q111122223@YBL-PAYMENT", ref: "0000000000400003", withdrawal: 20 },
  { date: "04/12/26", text: "NEFT CR-EXMP0000001-EXAMPLE EMPLOYER-PAYROLL", ref: "EXMPN00000400004", deposit: 85000 },
  { date: "05/12/26", text: "ACH D- T00001000000000001-PARAG PARIKH", ref: "0000000000400005", withdrawal: 5000 },
  { date: "07/12/26", text: "ATM CASH EXAMPLE ROAD", withdrawal: 500 },
  { date: "07/12/26", text: "ATM CASH EXAMPLE ROAD", withdrawal: 500 },
  { date: "12/12/26", text: "POS 1234 BOOK SHOP", ref: "0000000000400006", withdrawal: 120.5 },
  { date: "12/12/26", text: "POS 1234 BOOK SHOP FEE", ref: "0000000000400006", withdrawal: 5.25 },
  { date: "12/12/26", text: "POS 1234 BOOK SHOP", ref: "0000000000400006", withdrawal: -120.5 },
  { date: "16/12/26", text: "UPI-LUNCH PLACE-LUNCH@EXAMPLE-FOOD", ref: "0000000000400007", withdrawal: 450 },
  { date: "16/12/26", text: "UPI-DINNER PLACE-DINNER@EXAMPLE-FOOD", ref: "0000000000400008", withdrawal: 310 },
  { date: "20/12/26", text: "UPI-CAB COMPANY-CAB@EXAMPLE-RIDE", ref: "0000000000400009", withdrawal: 800 },
  { date: "24/12/26", text: "IMPS-400010-A FRIEND-BANK-DINNER", ref: "0000000000400010", deposit: 1500 },
  { date: "31/12/26", text: "UPI-CLOTHES SHOP-CLOTHES@EXAMPLE-SHIRT", ref: "0000000000400011", withdrawal: 2200 },
];
