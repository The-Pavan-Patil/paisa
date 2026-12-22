import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "./harness";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const MAR = "2026-03-01";
const APR = "2026-04-01";
const MAY = "2026-05-01";

const salary = (u: string, m: string, paise: number) =>
  db.exec(u, `insert into public.monthly_salary (user_id, month, amount_paise) values ('${u}', '${m}', ${paise})`);
const expenseSql = (u: string, m: string, paise: number) =>
  `insert into public.expense_entries (user_id, month, amount_paise) values ('${u}', '${m}', ${paise})`;
const expense = (u: string, m: string, paise: number) => db.exec(u, expenseSql(u, m, paise));
const closeSql = (m: string) => `select * from public.close_month('${m}')`;
const close = async (u: string, m: string) => {
  const rows = await db.select<{ carry_forward_id: string; destination_month: string; amount_paise: number }>(u, closeSql(m));
  if (!rows[0]) throw new Error("close_month returned no row");
  return rows[0];
};
const carries = (u: string) =>
  db.select<{ origin_month: string; destination_month: string; amount_paise: number }>(
    u,
    "select origin_month, destination_month, amount_paise from public.carry_forward_entries order by origin_month",
  );
const locks = (u: string) =>
  db.select<{ month: string }>(u, "select month from public.month_locks order by month");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("close_month", () => {
  it("closes a month: carry-forward to the next, lock, audit", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 100_000);
    await expense(u, MAR, 30_000);
    await db.exec(u, `insert into public.additional_credit_entries (user_id, month, amount_paise) values ('${u}', '${MAR}', 5000)`);
    await db.exec(u, `insert into public.investment_entries (user_id, month, amount_paise, kind) values ('${u}', '${MAR}', 10000, 'other')`);

    const r = await close(u, MAR);
    expect(r).toMatchObject({ destination_month: APR, amount_paise: 65_000 });
    expect(await carries(u)).toEqual([{ origin_month: MAR, destination_month: APR, amount_paise: 65_000 }]);
    expect((await locks(u)).map((l) => l.month)).toEqual([MAR]);
    const audit = await db.select<{ action: string; new_value_json: { amount_paise: number; carry_forward_id: string; month: string } }>(
      u,
      "select action, new_value_json from public.audit_events where action = 'month_closed'",
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.new_value_json).toEqual({ month: MAR, carry_forward_id: r.carry_forward_id, amount_paise: 65_000 });
  });

  it("carries a negative amount for an overspent month, and the next month counts it", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 10_000);
    await expense(u, MAR, 25_000);
    const r = await close(u, MAR);
    expect(r.amount_paise).toBe(-15_000);

    await salary(u, APR, 50_000);
    await expense(u, APR, 5_000);
    const apr = await close(u, APR);
    expect(apr.amount_paise).toBe(30_000); // 50 000 − 15 000 − 5 000
  });

  it("closing again returns the same carry-forward, no error, and one more audit row", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 10_000);
    const first = await close(u, MAR);
    const second = await close(u, MAR);
    expect(second).toEqual(first);
    expect(await carries(u)).toHaveLength(1);
    const audit = await db.select<{ action: string }>(
      u,
      "select action from public.audit_events where action like 'month_close%' order by created_at, action",
    );
    expect(audit.map((a) => a.action).sort()).toEqual(["month_close_idempotent", "month_closed"]);
  });

  it("refuses an expense in a month once it is closed", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 10_000);
    await close(u, MAR);
    await expect(expense(u, MAR, 100)).rejects.toThrow("month_closed:2026-03");
  });

  it("an expense saved while the close waits is counted: the carry equals the final balance", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 100_000);
    // Session A saves an expense and holds the lock for a second; the close starts later, on its own connection.
    const saving = db.exec(u, `${expenseSql(u, MAR, 40_000)};\nselect pg_sleep(1);`);
    await sleep(400);
    const started = Date.now();
    const r = await close(u, MAR);
    const waited = Date.now() - started;
    await saving;
    expect(waited).toBeGreaterThan(300); // it waited for the save
    expect(r.amount_paise).toBe(60_000);
    expect(await db.select(u, "select amount_paise from public.expense_entries")).toEqual([{ amount_paise: 40_000 }]);
  });

  it("an expense that arrives while the close holds the lock is refused, never lost between the totals and the lock", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 100_000);
    const closing = db.exec(u, `${closeSql(MAR)};\nselect pg_sleep(1);`);
    await sleep(400);
    await expect(expense(u, MAR, 40_000)).rejects.toThrow("month_closed:2026-03");
    await closing;
    expect(await carries(u)).toEqual([{ origin_month: MAR, destination_month: APR, amount_paise: 100_000 }]);
    expect(await db.select(u, "select amount_paise from public.expense_entries")).toEqual([]);
  });

  it("assert_month_open waits for the per-user lock held by another session", async () => {
    const u = await db.createUser();
    const holder = db.admin(
      `begin; select pg_advisory_xact_lock(hashtextextended('statement_import:${u}', 0)); select pg_sleep(1); commit;`,
    );
    await sleep(400);
    const started = Date.now();
    await expense(u, MAR, 100);
    const waited = Date.now() - started;
    await holder;
    expect(waited).toBeGreaterThan(300);
  });

  it("two closes at once give one carry-forward and no raw error", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 10_000);
    const results = await Promise.all([close(u, MAR), close(u, MAR), close(u, MAR)]);
    expect(new Set(results.map((r) => r.carry_forward_id)).size).toBe(1);
    expect(await carries(u)).toHaveLength(1);
  });

  it("March then April: the carry flows through and no money is lost", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 100_000);
    await expense(u, MAR, 20_000);
    await salary(u, APR, 100_000);
    await expense(u, APR, 30_000);
    expect((await close(u, MAR)).amount_paise).toBe(80_000);
    expect((await close(u, APR)).amount_paise).toBe(150_000);
    expect((await carries(u)).map((c) => c.amount_paise)).toEqual([80_000, 150_000]);
  });

  it("April then March: closing March is refused because April is closed", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 100_000);
    await salary(u, APR, 100_000);
    expect((await close(u, APR)).amount_paise).toBe(100_000);
    await expect(close(u, MAR)).rejects.toThrow("month_closed:2026-04");
    expect(await carries(u)).toEqual([{ origin_month: APR, destination_month: MAY, amount_paise: 100_000 }]);
    expect((await locks(u)).map((l) => l.month)).toEqual([APR]); // March did not half-close
  });

  it("March and April closed at the same moment never lose money, in either order", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 100_000);
    await salary(u, APR, 100_000);
    const settled = await Promise.allSettled([close(u, APR), close(u, MAR)]);
    const rows = await carries(u);
    const mar = rows.find((r) => r.origin_month === MAR);
    const apr = rows.find((r) => r.origin_month === APR);
    if (mar) {
      // March won: April must have counted March's carry.
      expect(apr?.amount_paise).toBe(200_000);
    } else {
      // April won: March was refused.
      expect(apr?.amount_paise).toBe(100_000);
      const refused = settled.find((s) => s.status === "rejected");
      expect(String((refused as PromiseRejectedResult).reason)).toContain("month_closed:2026-04");
    }
  });

  it("reopen waits for the lock too", async () => {
    const u = await db.createUser();
    await salary(u, MAR, 10_000);
    await close(u, MAR);
    const holder = db.admin(
      `begin; select pg_advisory_xact_lock(hashtextextended('statement_import:${u}', 0)); select pg_sleep(1); commit;`,
    );
    await sleep(400);
    const started = Date.now();
    await db.exec(u, `select public.reopen_months_from('${MAR}')`);
    const waited = Date.now() - started;
    await holder;
    expect(waited).toBeGreaterThan(300);
    expect(await locks(u)).toEqual([]);
  });
});
