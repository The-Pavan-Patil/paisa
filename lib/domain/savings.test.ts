import { describe, expect, it } from "vitest";
import type { SavingsMonth } from "@/lib/queries/savings";
import { bankCheckParts, historyMonths, savingsText, signedText } from "./savings";

const month = (over: Partial<SavingsMonth> = {}): SavingsMonth => ({
  month: "2026-10",
  moneyInPaise: 0,
  moneyOutPaise: 0,
  leftoverPaise: 0,
  savingsStartPaise: 0,
  savingsEndPaise: 0,
  inProgress: false,
  startsOn: "2026-10-01",
  hasStatement: true,
  bank: {
    inPaise: 0, outPaise: 0, ownTransfersPaise: 0, leftOutPaise: 0, waitingPaise: 0, manualPaise: 0, unaccountedPaise: 0,
  },
  ...over,
});

const plain = (s: string) => s.replace(/\u00a0/g, " ");

describe("savingsText", () => {
  it("shows savings as an amount, and savings below zero as a shortfall, never as 0", () => {
    expect(plain(savingsText(14_213_158))).toBe("₹1,42,131.58");
    expect(plain(savingsText(0))).toBe("₹0");
    expect(plain(savingsText(-1_500_000))).toBe("short by ₹15,000");
  });
});

describe("signedText", () => {
  it("puts a sign on what was added or used", () => {
    expect(plain(signedText(1_811_885))).toBe("+₹18,118.85");
    expect(plain(signedText(-920_000))).toBe("−₹9,200");
    expect(plain(signedText(0))).toBe("₹0");
  });
});

describe("historyMonths", () => {
  it("hides months with nothing in or out, but keeps the month in progress", () => {
    const months = [
      month({ month: "2026-10", moneyInPaise: 100 }),
      month({ month: "2026-11" }),
      month({ month: "2026-12", moneyOutPaise: 5 }),
      month({ month: "2027-01", inProgress: true }),
    ];
    expect(historyMonths(months).map((m) => m.month)).toEqual(["2026-10", "2026-12", "2027-01"]);
  });
});

describe("bankCheckParts", () => {
  it("lists in and out, then only the parts that are not zero", () => {
    const parts = bankCheckParts(
      month({
        bank: {
          inPaise: 7_002_800, outPaise: 15_210_915, ownTransfersPaise: -9_870_000, leftOutPaise: -50_000,
          waitingPaise: 0, manualPaise: 0, unaccountedPaise: 300_000,
        },
      }).bank,
    );
    expect(parts.map((p) => [p.label, plain(p.text)])).toEqual([
      ["In", "₹70,028"],
      ["Out", "₹1,52,109.15"],
      ["Own transfers", "−₹98,700"],
      ["Left out", "−₹500"],
      ["Not explained", "+₹3,000"],
    ]);
    expect(parts.find((p) => p.label === "Not explained")?.warn).toBe(true);
  });

  it("names cash typed by hand and rows still waiting", () => {
    const parts = bankCheckParts(month({ bank: { ...month().bank, waitingPaise: -100_000, manualPaise: -50_000 } }).bank);
    expect(parts.map((p) => p.label)).toEqual(["In", "Out", "Waiting", "Typed by hand"]);
  });
});
