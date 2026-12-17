import { beforeEach, describe, expect, it, vi } from "vitest";

const stubs = vi.hoisted(() => {
  const rpc = vi.fn();
  return {
    rpc,
    revalidatePath: vi.fn(),
    supabase: { rpc, auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "u1" } } }) } },
  };
});

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn().mockResolvedValue(stubs.supabase) }));
vi.mock("next/cache", () => ({ revalidatePath: stubs.revalidatePath }));

import { POST } from "./route";

const BATCH = "00000000-0000-4000-8000-000000000001";
const ROW = "00000000-0000-4000-8000-000000000002";

async function save(body: unknown) {
  const res = await POST(
    new Request(`http://localhost/api/import/batches/${BATCH}/commit`, { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ batchId: BATCH }) },
  );
  return { status: res.status, json: await res.json() };
}
const returns = (data: unknown) => stubs.rpc.mockResolvedValue({ data, error: null });

beforeEach(() => {
  stubs.rpc.mockReset();
  stubs.revalidatePath.mockReset();
});

describe("POST /api/import/batches/[batchId]/commit", () => {
  it("saves, reports the outcome and refreshes every page that shows it", async () => {
    returns({ status: "saved", saved: 3, left_out: 1, waiting: 2, salary: [{ month: "2026-12", outcome: "kept" }] });
    const { status, json } = await save({ transactionIds: [ROW], salaryChoices: { [ROW]: "keep" } });
    expect(status).toBe(200);
    expect(json).toEqual({
      status: "saved",
      saved: 3,
      leftOut: 1,
      waiting: 2,
      salary: [{ month: "2026-12", outcome: "kept" }],
    });
    expect(stubs.rpc).toHaveBeenCalledWith("commit_statement_import_batch", {
      p_batch_id: BATCH,
      p_ids: [ROW],
      p_salary_choices: { [ROW]: "keep" },
    });
    expect(stubs.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/dashboard",
      "/monthly",
      "/imports",
      "/portfolio",
      "/analytics",
    ]);
  });

  it("passes on that a row is not the salary, and which amount moved", async () => {
    returns({ status: "saved", saved: 1, left_out: 0, waiting: 0, salary: [{ month: "2026-12", outcome: "set", moved_paise: 450_000 }] });
    const { status, json } = await save({ transactionIds: [ROW], salaryChoices: { [ROW]: "extra_credit" } });
    expect(status).toBe(200);
    expect(json.salary).toEqual([{ month: "2026-12", outcome: "set", movedPaise: 450_000 }]);
    expect(stubs.rpc.mock.calls[0]![1].p_salary_choices).toEqual({ [ROW]: "extra_credit" });
  });

  it.each([
    [
      409,
      { status: "salary_choice_needed", rows: [{ id: ROW, month: "2026-11", current_paise: 1, statement_paise: 2 }] },
      { rows: [{ id: ROW, month: "2026-11", currentPaise: 1, statementPaise: 2 }] },
    ],
    [409, { status: "month_closed", months: ["2026-10"] }, { months: ["2026-10"] }],
    [400, { status: "category_needed", ids: [ROW] }, { ids: [ROW] }],
    [400, { status: "holding_needed", ids: [ROW] }, { ids: [ROW] }],
    [404, { status: "rows_not_found", ids: [ROW] }, { ids: [ROW] }],
  ])("answers %i when the save is refused (case %#)", async (httpStatus, outcome, details) => {
    returns(outcome);
    const { status, json } = await save({ transactionIds: [ROW] });
    expect(status).toBe(httpStatus);
    expect(json.error).toMatchObject({ code: outcome.status, details });
    expect(json.error.message).toBeTruthy();
    expect(stubs.revalidatePath).not.toHaveBeenCalled();
  });

  it("names the closed month in the message", async () => {
    returns({ status: "month_closed", months: ["2026-10"] });
    const { json } = await save({ transactionIds: [ROW] });
    expect(json.error.message).toBe("October 2026 is closed. Reopen it to make changes.");
  });

  it("treats a month closed during the save the same way", async () => {
    stubs.rpc.mockResolvedValue({ data: null, error: { message: "month_closed:2026-10" } });
    const { status, json } = await save({ transactionIds: [ROW] });
    expect(status).toBe(409);
    expect(json.error).toMatchObject({ code: "month_closed", details: { months: ["2026-10"] } });
  });

  it("reports any other database error in the envelope", async () => {
    stubs.rpc.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    const { status, json } = await save({ transactionIds: [ROW] });
    expect(status).toBe(500);
    expect(json.error).toMatchObject({ code: "commit_failed", message: "connection lost" });
  });

  it("refuses a body without rows, or with an unknown salary choice", async () => {
    expect((await save({ transactionIds: [] })).status).toBe(400);
    expect((await save({ transactionIds: [ROW], salaryChoices: { [ROW]: "double" } })).status).toBe(400);
    expect(stubs.rpc).not.toHaveBeenCalled();
  });
});
