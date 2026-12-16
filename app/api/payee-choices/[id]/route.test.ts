import { beforeEach, describe, expect, it, vi } from "vitest";

const { fake, rpc, revalidatePath } = await vi.hoisted(async () => ({
  fake: (await import("@/tests/support/fake-postgrest")).createFakePostgrest(),
  rpc: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ ...fake.client, rpc }) }));
vi.mock("next/cache", () => ({ revalidatePath }));

import { DELETE } from "./route";

const ID = "00000000-0000-4000-8000-000000000001";
const remove = async (id = ID) => {
  const res = await DELETE(new Request("http://localhost/", { method: "DELETE" }), { params: Promise.resolve({ id }) });
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  rpc.mockReset();
  revalidatePath.mockReset();
});

describe("DELETE /api/payee-choices/[id]", () => {
  it("forgets the payee through the function, which also writes the audit event", async () => {
    rpc.mockResolvedValue({ data: { status: "deleted" }, error: null });
    expect(await remove()).toEqual({ status: 200, json: { status: "deleted" } });
    expect(rpc).toHaveBeenCalledWith("delete_payee_choice", { p_id: ID });
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("answers 404 when it is already gone", async () => {
    rpc.mockResolvedValue({ data: { status: "not_found" }, error: null });
    expect((await remove()).status).toBe(404);
  });

  it("answers 400 for a bad id and 500 when the database fails", async () => {
    expect((await remove("not-an-id")).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    expect(await remove()).toMatchObject({ status: 500, json: { error: { message: "connection lost" } } });
  });
});
