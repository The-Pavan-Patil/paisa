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

import { DELETE } from "../route";
import { POST } from "./route";

const BATCH = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
  stubs.rpc.mockReset();
  stubs.revalidatePath.mockReset();
});

describe.each([
  ["undo", POST, "undo_statement_import_batch"],
  ["delete", DELETE, "delete_statement_import_batch"],
])("%s an upload", (_name, handler, fn) => {
  const act = async (data: unknown, error: unknown = null) => {
    stubs.rpc.mockResolvedValue({ data, error });
    const res = await handler(new Request("http://localhost/"), { params: Promise.resolve({ batchId: BATCH }) });
    return { status: res.status, json: await res.json() };
  };

  it("reports what was removed and refreshes every page that showed it", async () => {
    expect(await act({ status: "done", removed: 2 })).toEqual({ status: 200, json: { status: "done", removed: 2 } });
    expect(stubs.rpc).toHaveBeenCalledWith(fn, { p_batch_id: BATCH });
    expect(stubs.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      "/dashboard",
      "/monthly",
      "/imports",
      "/portfolio",
      "/analytics",
    ]);
  });

  it("explains the 7 days", async () => {
    const { status, json } = await act({ status: "too_late" });
    expect(status).toBe(400);
    expect(json.error).toEqual({
      code: "undo_window_expired",
      message: "Undo is only available within 7 days of saving.",
    });
    expect(stubs.revalidatePath).not.toHaveBeenCalled();
  });

  it("names the closed month", async () => {
    const { status, json } = await act({ status: "month_closed", months: ["2026-10"] });
    expect(status).toBe(409);
    expect(json.error).toEqual({
      code: "month_closed",
      message: "October 2026 is closed. Reopen it to make changes.",
      details: { months: ["2026-10"] },
    });
  });

  it("reports a database error in the envelope", async () => {
    const { status, json } = await act(null, { message: "connection lost" });
    expect(status).toBe(500);
    expect(json.error.message).toBe("connection lost");
  });
});
