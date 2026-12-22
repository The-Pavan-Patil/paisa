import { parsePaise } from "@/lib/money";
import type { Database } from "@/types/database";
import type { DbClient } from "@/types/supabase";

type SavingsRow = Database["public"]["Functions"]["savings_by_month"]["Returns"][number];

/**
 * One month of savings, worked out by `savings_by_month()` from the saved rows. The month in progress counts its
 * leftover so far and is not added to savings yet. `bank` explains how the account's own movement differs from the
 * leftover: in − out = (leftover − manual) + own transfers + left out + waiting + unaccounted.
 */
export type SavingsMonth = {
  /** YYYY-MM */
  month: string;
  moneyInPaise: number;
  moneyOutPaise: number;
  leftoverPaise: number;
  savingsStartPaise: number;
  savingsEndPaise: number;
  inProgress: boolean;
  /** The day the first statement starts, or null when the starting balance is not known. */
  startsOn: string | null;
  hasStatement: boolean;
  bank: {
    inPaise: number;
    outPaise: number;
    ownTransfersPaise: number;
    leftOutPaise: number;
    waitingPaise: number;
    manualPaise: number;
    unaccountedPaise: number;
  };
};

function toSavingsMonth(r: SavingsRow): SavingsMonth {
  return {
    month: r.month.slice(0, 7),
    moneyInPaise: parsePaise(r.money_in_paise),
    moneyOutPaise: parsePaise(r.money_out_paise),
    leftoverPaise: parsePaise(r.leftover_paise),
    savingsStartPaise: parsePaise(r.savings_start_paise),
    savingsEndPaise: parsePaise(r.savings_end_paise),
    inProgress: r.in_progress,
    startsOn: r.starts_on,
    hasStatement: r.has_statement,
    bank: {
      inPaise: parsePaise(r.bank_in_paise),
      outPaise: parsePaise(r.bank_out_paise),
      ownTransfersPaise: parsePaise(r.own_transfers_paise),
      leftOutPaise: parsePaise(r.left_out_paise),
      waitingPaise: parsePaise(r.waiting_paise),
      manualPaise: parsePaise(r.manual_paise),
      unaccountedPaise: parsePaise(r.unaccounted_paise),
    },
  };
}

/** Every month from the first statement's to this one, oldest first. Empty when nothing is uploaded or typed. */
export async function loadSavings(supabase: DbClient): Promise<SavingsMonth[]> {
  const { data, error } = await supabase.rpc("savings_by_month", {});
  if (error || !data) {
    console.error("savings_by_month failed:", error?.message);
    throw new Error("Could not work out your savings.");
  }
  return data.map(toSavingsMonth);
}
