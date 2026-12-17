import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "./harness";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const OCT = "2026-10-01";
const NOV = "2026-11-01";
const DEC = "2026-12-01";

const closeSql = (user: string, month: string) =>
  `insert into public.month_locks (user_id, month, locked_by, reason) values ('${user}', '${month}', '${user}', 'month_close')`;
const close = (user: string, month: string) => db.exec(user, closeSql(user, month));
const carry = (user: string, from: string, to: string) =>
  db.exec(
    user,
    `insert into public.carry_forward_entries (user_id, origin_month, destination_month, amount_paise)
     values ('${user}', '${from}', '${to}', 5000)`,
  );

const LEDGER: { table: string; columns: string; values: string }[] = [
  { table: "monthly_salary", columns: "", values: "" },
  { table: "additional_credit_entries", columns: "", values: "" },
  { table: "expense_entries", columns: "", values: "" },
  { table: "investment_entries", columns: ", kind", values: ", 'other'" },
];

describe("closed months", () => {
  for (const { table, columns, values } of LEDGER) {
    const insert = (user: string, month: string) =>
      `insert into public.${table} (user_id, month, amount_paise${columns}) values ('${user}', '${month}', 100${values})`;

    it(`refuse insert, update and delete on ${table}, and leave an open month alone`, async () => {
      const user = await db.createUser();
      await db.exec(user, insert(user, OCT));
      await close(user, OCT);

      const update = (month: string) => `update public.${table} set amount_paise = 200 where month = '${month}'`;
      const remove = (month: string) => `delete from public.${table} where month = '${month}'`;

      await expect(db.exec(user, insert(user, OCT))).rejects.toThrow("month_closed:2026-10");
      await expect(db.exec(user, update(OCT))).rejects.toThrow("month_closed:2026-10");
      await expect(db.exec(user, remove(OCT))).rejects.toThrow("month_closed:2026-10");
      expect(await db.select(user, `select amount_paise from public.${table}`)).toEqual([{ amount_paise: 100 }]);

      await db.exec(user, insert(user, NOV));
      await db.exec(user, update(NOV));
      expect(await db.select(user, `select amount_paise from public.${table} where month = '${NOV}'`)).toEqual([
        { amount_paise: 200 },
      ]);
      await db.exec(user, remove(NOV));
      expect(await db.select(user, `select id from public.${table} where month = '${NOV}'`)).toEqual([]);
    });
  }

  it("refuse an expense moved in from an open month, or out to one", async () => {
    const user = await db.createUser();
    const add = (month: string) =>
      db.exec(user, `insert into public.expense_entries (user_id, month, amount_paise) values ('${user}', '${month}', 100)`);
    await add(OCT);
    await add(NOV);
    await close(user, OCT);
    const move = (from: string, to: string) =>
      db.exec(user, `update public.expense_entries set month = '${to}' where month = '${from}'`);
    await expect(move(NOV, OCT)).rejects.toThrow("month_closed:2026-10");
    await expect(move(OCT, NOV)).rejects.toThrow("month_closed:2026-10");
  });

  it("allow a new current value, because the month does not show it", async () => {
    const user = await db.createUser();
    await db.exec(
      user,
      `insert into public.investment_entries (user_id, month, amount_paise, kind) values ('${user}', '${OCT}', 100, 'other')`,
    );
    await close(user, OCT);
    await db.exec(user, "update public.investment_entries set current_value_paise = 150, updated_at = now()");
    expect(await db.select(user, "select current_value_paise from public.investment_entries")).toEqual([
      { current_value_paise: 150 },
    ]);
  });

  it("reopen together with every later closed month", async () => {
    const user = await db.createUser();
    await carry(user, OCT, NOV);
    await close(user, OCT);
    await carry(user, NOV, DEC);
    await close(user, NOV);

    expect(await db.select(user, `select public.reopen_months_from('${OCT}') as months`)).toEqual([
      { months: [OCT, NOV] },
    ]);
    expect(await db.select(user, "select id from public.month_locks")).toEqual([]);
    expect(await db.select(user, "select id from public.carry_forward_entries")).toEqual([]);
    expect(
      await db.select(
        user,
        `select old_value_json->>'month' as month, old_value_json->>'amount_paise' as amount
         from public.audit_events where action = 'month_reopened' order by 1`,
      ),
    ).toEqual([
      { month: OCT, amount: "5000" },
      { month: NOV, amount: "5000" },
    ]);
  });

  it("stay closed when they are earlier than the reopened month", async () => {
    const user = await db.createUser();
    await carry(user, OCT, NOV);
    await close(user, OCT);
    await close(user, NOV);
    expect(await db.select(user, `select public.reopen_months_from('${NOV}') as months`)).toEqual([{ months: [NOV] }]);
    expect(await db.select(user, "select month from public.month_locks")).toEqual([{ month: OCT }]);
    expect(await db.select(user, "select id from public.carry_forward_entries")).toHaveLength(1);
  });

  it("change nothing when the month asked for is not closed", async () => {
    const user = await db.createUser();
    await close(user, NOV);
    expect(await db.select(user, `select public.reopen_months_from('${OCT}') as months`)).toEqual([{ months: [] }]);
    expect(await db.select(user, "select month from public.month_locks")).toEqual([{ month: NOV }]);
    expect(await db.select(user, "select id from public.audit_events")).toEqual([]);
  });

  it("refuse the carry-forward of an earlier month that is closed later", async () => {
    const user = await db.createUser();
    await close(user, NOV);
    await expect(carry(user, OCT, NOV)).rejects.toThrow("month_closed:2026-11");
  });

  it("do not stop an account from being deleted", async () => {
    const user = await db.createUser();
    await db.exec(
      user,
      `insert into public.expense_entries (user_id, month, amount_paise, category_id)
       select '${user}', '${OCT}', 100, id from public.categories where name = 'Food'`,
    );
    await carry(user, "2026-09-01", OCT);
    await close(user, OCT);
    await db.admin(`delete from auth.users where id = '${user}'`);
    expect(await db.admin(`select id from public.expense_entries where user_id = '${user}'`)).toEqual([]);
    expect(await db.admin(`select id from public.profiles where id = '${user}'`)).toEqual([]);
  });

  it("of one user do not block or reopen another user's", async () => {
    const [a, b] = [await db.createUser(), await db.createUser()];
    await close(a, OCT);
    await db.exec(b, `insert into public.expense_entries (user_id, month, amount_paise) values ('${b}', '${OCT}', 100)`);
    expect(await db.select(b, `select public.reopen_months_from('${OCT}') as months`)).toEqual([{ months: [] }]);
    expect(await db.select(a, "select month from public.month_locks")).toEqual([{ month: OCT }]);
  });
});
