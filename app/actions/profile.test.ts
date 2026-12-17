import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = await vi.hoisted(async () => (await import("@/tests/support/fake-postgrest")).createFakePostgrest());
const { revalidatePath } = vi.hoisted(() => ({ revalidatePath: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake.client }));
vi.mock("next/cache", () => ({ revalidatePath }));

import { setAiSorting } from "./profile";

beforeEach(() => {
  fake.reset();
  revalidatePath.mockClear();
  fake.tables.profiles = [{ id: "u1", ai_sorting: false }, { id: "u2", ai_sorting: false }];
});
const switches = () => fake.tables.profiles!.map((p) => p.ai_sorting);

describe("setAiSorting", () => {
  it("turns AI sorting on and off for the signed-in owner only", async () => {
    expect(await setAiSorting(true)).toEqual({ ok: true });
    expect(switches()).toEqual([true, false]);
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
    expect(await setAiSorting(false)).toEqual({ ok: true });
    expect(switches()).toEqual([false, false]);
  });

  it("says so when it could not be stored", async () => {
    fake.failing.add("profiles");
    expect(await setAiSorting(true)).toEqual({ ok: false });
  });

  it("refuses anything but on or off, and a request without a session", async () => {
    expect(await setAiSorting("yes" as never)).toEqual({ ok: false });
    const getUser = vi.spyOn(fake.client.auth, "getUser").mockResolvedValue({ data: { user: null } } as never);
    expect(await setAiSorting(true)).toEqual({ ok: false });
    getUser.mockRestore();
    expect(switches()).toEqual([false, false]);
  });
});
