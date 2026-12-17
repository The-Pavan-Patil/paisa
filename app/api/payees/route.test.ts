import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = await vi.hoisted(async () => (await import("@/tests/support/fake-postgrest")).createFakePostgrest());
const { revalidatePath } = vi.hoisted(() => ({ revalidatePath: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake.client }));
vi.mock("next/cache", () => ({ revalidatePath }));

import { DELETE, PATCH } from "./route";

const PAYEE = { direction: "debit", payeeKey: "CORNER SHOP" };
const call = (handler: typeof PATCH, method: string) => async (body: unknown) => {
  const res = await handler(new Request("http://localhost/", { method, body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json() };
};
const patch = call(PATCH, "PATCH");
const remove = call(DELETE, "DELETE");

beforeEach(() => {
  fake.reset();
  revalidatePath.mockClear();
});

describe("PATCH /api/payees", () => {
  it("stores the mode through the function", async () => {
    fake.results.set_payee_mode = { data: { status: "saved" }, error: null };
    expect(await patch({ ...PAYEE, mode: "ask" })).toEqual({ status: 200, json: { status: "saved" } });
    expect(fake.calls).toEqual([
      { name: "set_payee_mode", args: { p_direction: "debit", p_payee_key: "CORNER SHOP", p_mode: "ask" } },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("refuses a mode it does not know", async () => {
    for (const mode of ["once", null, undefined]) {
      expect(await patch({ ...PAYEE, mode })).toMatchObject({ status: 400, json: { error: { code: "invalid_body" } } });
    }
    expect(fake.calls).toEqual([]);
  });
});

describe("DELETE /api/payees", () => {
  it("forgets the payee through the function, which also writes the audit event", async () => {
    fake.results.forget_payee = { data: { status: "forgotten" }, error: null };
    expect(await remove({ direction: "credit", payeeKey: "A & B 100%" })).toEqual({ status: 200, json: { status: "forgotten" } });
    expect(fake.calls).toEqual([{ name: "forget_payee", args: { p_direction: "credit", p_payee_key: "A & B 100%" } }]);
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });
});

describe.each([
  ["PATCH", patch, "set_payee_mode"],
  ["DELETE", remove, "forget_payee"],
] as const)("%s /api/payees", (_method, send, name) => {
  const body = { ...PAYEE, mode: "always" };

  it("answers 404 when the payee is not in the list any more", async () => {
    fake.results[name] = { data: { status: "not_found" }, error: null };
    expect(await send(body)).toEqual({
      status: 404, json: { error: { code: "not_found", message: "This payee is no longer in the list. Reload the page." } },
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("answers 400 for a body it does not know", async () => {
    for (const over of [{ payeeKey: "" }, { payeeKey: undefined }, { direction: "both" }]) {
      expect(await send({ ...body, ...over })).toMatchObject({ status: 400, json: { error: { code: "invalid_body" } } });
    }
    expect((await send("nonsense")).status).toBe(400);
    expect(fake.calls).toEqual([]);
  });

  it("answers 500 when the database fails", async () => {
    fake.results[name] = { data: null, error: { message: "connection lost" } };
    expect(await send(body)).toMatchObject({ status: 500, json: { error: { message: "connection lost" } } });
  });

  it("answers 401 without a session", async () => {
    const getUser = vi.spyOn(fake.client.auth, "getUser").mockResolvedValue({ data: { user: null } } as never);
    expect((await send(body)).status).toBe(401);
    expect(fake.calls).toEqual([]);
    getUser.mockRestore();
  });
});
