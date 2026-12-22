import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";
import type { DbClient } from "@/types/supabase";
import { loadSavings } from "./savings";

const fake = createFakePostgrest();
const client = fake.client as unknown as DbClient;

const OCTOBER = {
  month: "2026-10-01",
  money_in_paise: 7_002_800,
  money_out_paise: 5_190_915,
  leftover_paise: 1_811_885,
  savings_start_paise: 12_401_273,
  savings_end_paise: 14_213_158,
  in_progress: false,
  starts_on: "2026-10-01",
  has_statement: true,
  bank_in_paise: 7_002_800,
  bank_out_paise: 15_210_915,
  own_transfers_paise: -9_870_000,
  left_out_paise: -50_000,
  waiting_paise: -100_000,
  manual_paise: 0,
  unaccounted_paise: 0,
};

beforeEach(() => fake.reset());

describe("loadSavings", () => {
  it("reads every month from the database function, as the app names things", async () => {
    fake.results.savings_by_month = {
      data: [OCTOBER, { ...OCTOBER, month: "2026-11-01", in_progress: true, has_statement: false }],
      error: null,
    };
    const months = await loadSavings(client);
    expect(fake.calls).toEqual([{ name: "savings_by_month", args: {} }]);
    expect(months[0]).toEqual({
      month: "2026-10",
      moneyInPaise: 7_002_800,
      moneyOutPaise: 5_190_915,
      leftoverPaise: 1_811_885,
      savingsStartPaise: 12_401_273,
      savingsEndPaise: 14_213_158,
      inProgress: false,
      startsOn: "2026-10-01",
      hasStatement: true,
      bank: {
        inPaise: 7_002_800,
        outPaise: 15_210_915,
        ownTransfersPaise: -9_870_000,
        leftOutPaise: -50_000,
        waitingPaise: -100_000,
        manualPaise: 0,
        unaccountedPaise: 0,
      },
    });
    expect(months[1]).toMatchObject({ month: "2026-11", inProgress: true, hasStatement: false });
  });

  it("reads amounts that come back as text as numbers", async () => {
    fake.results.savings_by_month = {
      data: [{ ...OCTOBER, leftover_paise: "1811885", savings_end_paise: "-15000" }],
      error: null,
    };
    expect(await loadSavings(client)).toMatchObject([{ leftoverPaise: 1_811_885, savingsEndPaise: -15_000 }]);
  });

  it("is empty when nothing is uploaded or typed yet", async () => {
    fake.results.savings_by_month = { data: [], error: null };
    expect(await loadSavings(client)).toEqual([]);
  });

  it("throws a plain message, not the database's, when the function fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.results.savings_by_month = { data: null, error: { message: "relation does not exist" } };
    await expect(loadSavings(client)).rejects.toThrow(/^Could not work out your savings\.$/);
    expect(log).toHaveBeenCalledWith("savings_by_month failed:", "relation does not exist");
    log.mockRestore();
  });
});
