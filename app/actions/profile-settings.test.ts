import { beforeEach, describe, expect, it, vi } from "vitest";

const stubs = vi.hoisted(() => {
  const eq = vi.fn();
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ update }));
  const getUser = vi.fn();
  return { eq, update, from, getUser, supabase: { from, auth: { getUser } } };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue(stubs.supabase),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { updateDefaultSalaryTemplate, updateEmployerName } from "./profile";

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};
const idle = { ok: true as const };

beforeEach(() => {
  stubs.eq.mockReset().mockResolvedValue({ error: null });
  stubs.update.mockClear();
  stubs.from.mockClear();
  stubs.getUser.mockReset().mockResolvedValue({ data: { user: { id: "u1" } } });
});

describe("updateDefaultSalaryTemplate", () => {
  it("saves a valid amount in paise", async () => {
    expect(await updateDefaultSalaryTemplate(idle, form({ rupees: "85000.50" }))).toEqual({ ok: true });
    expect(stubs.update).toHaveBeenCalledWith(expect.objectContaining({ default_salary_paise: 8_500_050 }));
  });

  it.each(["-5", "0"])("refuses %s without touching the database", async (rupees) => {
    const r = await updateDefaultSalaryTemplate(idle, form({ rupees }));
    expect(r.ok).toBe(false);
    expect(stubs.from).not.toHaveBeenCalled();
  });

  it("refuses a huge amount with a plain message", async () => {
    const r = await updateDefaultSalaryTemplate(idle, form({ rupees: "99999999999999999999" }));
    expect(r).toEqual({ ok: false, message: "Amount is too large" });
    expect(stubs.from).not.toHaveBeenCalled();
  });

  it("refuses text", async () => {
    const r = await updateDefaultSalaryTemplate(idle, form({ rupees: "abc" }));
    expect(r.ok).toBe(false);
    expect(stubs.from).not.toHaveBeenCalled();
  });

  it("clears the default when the field is blank", async () => {
    expect(await updateDefaultSalaryTemplate(idle, form({ rupees: "  " }))).toEqual({ ok: true });
    expect(stubs.update).toHaveBeenCalledWith(expect.objectContaining({ default_salary_paise: null }));
  });

  it("reports a database error in plain words, not the raw message", async () => {
    stubs.eq.mockResolvedValue({ error: { message: 'value "1e20" is out of range for type bigint' } });
    const r = await updateDefaultSalaryTemplate(idle, form({ rupees: "100" }));
    expect(r).toEqual({ ok: false, message: "Could not save. Try again." });
  });

  it("asks to sign in when there is no user", async () => {
    stubs.getUser.mockResolvedValue({ data: { user: null } });
    const r = await updateDefaultSalaryTemplate(idle, form({ rupees: "100" }));
    expect(r.ok).toBe(false);
    expect(stubs.from).not.toHaveBeenCalled();
  });
});

describe("updateEmployerName", () => {
  it("saves a trimmed name", async () => {
    expect(await updateEmployerName(idle, form({ employer_name: "  ACME CORP " }))).toEqual({ ok: true });
    expect(stubs.update).toHaveBeenCalledWith(expect.objectContaining({ employer_name: "ACME CORP" }));
  });

  it("clears a blank name", async () => {
    await updateEmployerName(idle, form({ employer_name: "   " }));
    expect(stubs.update).toHaveBeenCalledWith(expect.objectContaining({ employer_name: null }));
  });

  it("refuses a name over 200 characters", async () => {
    const r = await updateEmployerName(idle, form({ employer_name: "x".repeat(201) }));
    expect(r.ok).toBe(false);
    expect(stubs.from).not.toHaveBeenCalled();
  });

  it("reports a database error in plain words", async () => {
    stubs.eq.mockResolvedValue({ error: { message: "permission denied for table profiles" } });
    const r = await updateEmployerName(idle, form({ employer_name: "ACME" }));
    expect(r).toEqual({ ok: false, message: "Could not save. Try again." });
  });
});
