import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePostgrest } from "@/tests/support/fake-postgrest";

const fake = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake.client }));

import { GET } from "./route";

const pg = createFakePostgrest();
fake.client = pg.client;

const get = (query: string) => GET(new Request(`http://localhost/api/export?${query}`));

beforeEach(() => {
  pg.reset();
  Object.assign(pg.tables, {
    monthly_salary: [], additional_credit_entries: [], expense_entries: [], investment_entries: [],
    carry_forward_entries: [], categories: [], imported_transactions: [],
  });
});

describe("GET /api/export", () => {
  it.each(["expenses", "investments", "credits", "month"])("%s refuses month 13", async (kind) => {
    const res = await get(`kind=${kind}&month=2026-13`);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("invalid_month");
  });

  it("refuses a year outside 2000 to 2100", async () => {
    const res = await get("kind=expenses&month=9999-01");
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("invalid_month");
  });

  it("answers the usual JSON error when the month cannot be worked out", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    pg.failing.add("imported_transactions");
    const res = await get("kind=month&month=2026-12");
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatchObject({ message: "Could not build the export. Try again.", code: "export_failed" });
    log.mockRestore();
  });

  it("year export has one salary row per month", async () => {
    pg.tables.monthly_salary!.push(
      { id: "s1", user_id: "u1", month: "2026-01-01", amount_paise: 5_000_000 },
      { id: "s2", user_id: "u1", month: "2026-02-01", amount_paise: 5_100_000 },
      { id: "s3", user_id: "u2", month: "2026-02-01", amount_paise: 9_900_000 },
      { id: "s4", user_id: "u1", month: "2025-12-01", amount_paise: 4_000_000 },
    );
    pg.tables.expense_entries!.push({ id: "e1", user_id: "u1", month: "2026-01-01", amount_paise: 100, merchant_name: "Shop" });
    const res = await get("kind=year&year=2026");
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\n");
    expect(lines[0]).toBe("type,month,amount_paise,note");
    expect(lines).toContain("salary,2026-01-01,5000000,");
    expect(lines).toContain("salary,2026-02-01,5100000,");
    expect(lines).toContain("expense,2026-01-01,100,Shop");
    expect(lines.filter((l) => l.startsWith("salary"))).toHaveLength(2);
  });

  it("neutralises a merchant name that starts with =", async () => {
    pg.tables.expense_entries!.push({ id: "e1", user_id: "u1", month: "2026-12-01", amount_paise: 100, merchant_name: "=HYPERLINK(1)", source: "manual" });
    const res = await get("kind=expenses&month=2026-12");
    expect(await res.text()).toContain("'=HYPERLINK(1)");
  });
});
