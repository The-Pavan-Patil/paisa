import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "./harness";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

const CATEGORIES = [
  "Bank charges", "Cash", "Credit card", "Entertainment", "Food", "Health", "Insurance", "Loan EMI", "Other", "Rent",
  "Shopping", "Subscriptions", "Travel", "Utilities",
];

type Values = Record<string, string | number | boolean | null>;
const literal = (v: Values[string]) => (typeof v === "string" ? `'${v}'` : String(v));
const insert = (table: string, row: Values) =>
  `insert into public.${table} (${Object.keys(row).join(", ")}) values (${Object.values(row).map(literal).join(", ")})`;

const FUND = { type: "fund", name: "Example Flexi Fund", scheme_code: "100001" };
const FD = {
  type: "fd",
  name: "Example FD",
  principal_paise: 5_000_000,
  rate_bps: 710,
  start_date: "2026-12-01",
  maturity_date: "2027-12-01",
};

async function addHolding(user: string, values: Values = FUND): Promise<string> {
  const id = randomUUID();
  await db.exec(user, insert("holdings", { id, user_id: user, ...values }));
  return id;
}
async function addRow(user: string, values: Values = {}): Promise<string> {
  const [id, batch] = [randomUUID(), randomUUID()];
  await db.exec(
    user,
    `${insert("import_batches", { id: batch, user_id: user })};
     ${insert("imported_transactions", {
       id, user_id: user, batch_id: batch, upstream_txn_id: id, txn_date: "2026-12-05", amount_paise: 500_000,
       direction: "debit", ...values,
     })}`,
  );
  return id;
}
async function addChoice(user: string, values: Values): Promise<string> {
  const id = randomUUID();
  await db.exec(
    user,
    insert("payee_choices", { id, user_id: user, direction: "debit", payee_key: "EXAMPLE SHOP", label: "Example Shop", ...values }),
  );
  return id;
}
const addEntry = (user: string, holding: string) =>
  db.exec(
    user,
    insert("investment_entries", { user_id: user, month: "2026-12-01", kind: "mutual_fund", amount_paise: 500_000, holding_id: holding }),
  );
const categoryId = async (user: string, name: string) =>
  (await db.select<{ id: string }>(user, `select id from public.categories where name = '${name}'`))[0]!.id;
const call = async (user: string, fn: string, id: string) =>
  (await db.select<{ r: unknown }>(user, `select public.${fn}('${id}') as r`))[0]!.r;
const audits = (user: string, action: string) =>
  db.select<{ entity_id: string; name: string }>(
    user,
    `select entity_id, coalesce(old_value_json->>'name', old_value_json->>'label') as name
     from public.audit_events where action = '${action}'`,
  );

describe("holdings", () => {
  it.each<[string, Values]>([
    ["a fund", FUND],
    ["a fund with a SIP", { ...FUND, sip_amount_paise: 500_000, sip_day: 31 }],
    ["a fund owned before", { ...FUND, opening_units: 120.125, opening_invested_paise: 10_000_000, opening_as_of: "2026-11-30" }],
    ["an FD", FD],
    ["gold by weight", { type: "gold", name: "Example gold", purity: "22K", opening_grams: 10.5, opening_as_of: "2026-11-30" }],
    ["anything else", { type: "other", name: "PPF" }],
  ])("accept %s", async (_name, values) => {
    const user = await db.createUser();
    const id = await addHolding(user, values);
    expect(await db.select(user, "select id from public.holdings")).toEqual([{ id }]);
  });

  it.each<[string, Values]>([
    ["an unknown type", { type: "crypto", name: "Coin" }],
    ["a blank name", { type: "other", name: "  " }],
    ["a fund without its code", { type: "fund", name: "Example Flexi Fund" }],
    ["an FD without a principal", { ...FD, principal_paise: null }],
    ["an FD without a rate", { ...FD, rate_bps: null }],
    ["an FD without a start", { ...FD, start_date: null }],
    ["an FD without a maturity", { ...FD, maturity_date: null }],
    ["an FD that matures on the day it starts", { ...FD, maturity_date: "2026-12-01" }],
    ["a SIP amount without a day", { ...FUND, sip_amount_paise: 500_000 }],
    ["a SIP day without an amount", { ...FUND, sip_day: 5 }],
    ["a SIP day that no month has", { ...FUND, sip_amount_paise: 500_000, sip_day: 32 }],
    ["a SIP of nothing", { ...FUND, sip_amount_paise: 0, sip_day: 5 }],
    ["a SIP on something that is not a fund", { type: "other", name: "PPF", sip_amount_paise: 500_000, sip_day: 5 }],
    ["an opening amount without its date", { ...FUND, opening_invested_paise: 10_000_000 }],
    ["opening units without their date", { ...FUND, opening_units: 10 }],
    ["opening grams without their date", { type: "gold", name: "Example gold", opening_grams: 10 }],
    ["an unknown purity", { type: "gold", name: "Example gold", purity: "14K" }],
  ])("refuse %s", async (_name, values) => {
    const user = await db.createUser();
    await expect(addHolding(user, values)).rejects.toThrow(/violates check constraint/);
  });

  it("belong to one user", async () => {
    const [owner, other] = [await db.createUser(), await db.createUser()];
    const id = await addHolding(owner);
    expect(await db.select(other, "select id from public.holdings")).toEqual([]);
    await db.exec(other, "update public.holdings set name = 'Mine now'");
    await db.exec(other, "delete from public.holdings");
    expect(await call(other, "delete_holding", id)).toEqual({ status: "not_found" });
    await expect(db.exec(other, insert("holdings", { user_id: owner, ...FUND }))).rejects.toThrow(/row-level security/);
    await expect(addEntry(other, id)).rejects.toThrow(/violates foreign key constraint/);
    await expect(addRow(other, { holding_id: id })).rejects.toThrow(/violates foreign key constraint/);
    await expect(addChoice(other, { resolution_type: "investment_debit", holding_id: id })).rejects.toThrow(
      /violates foreign key constraint/,
    );
    expect(await db.select(owner, "select id, name from public.holdings")).toEqual([{ id, name: FUND.name }]);
  });

  it("keep one fund once for each owner, however its code is written", async () => {
    const [owner, other] = [await db.createUser(), await db.createUser()];
    await addHolding(owner);
    for (const code of ["100001", " 100001 "]) {
      await expect(addHolding(owner, { ...FUND, name: "Same fund again", scheme_code: code })).rejects.toThrow(
        /holdings_user_fund_unique/,
      );
    }
    await addHolding(owner, { ...FUND, scheme_code: "100002" });
    await addHolding(other); // another owner may hold it
    await addHolding(owner, { type: "other", name: "PPF" });
    await addHolding(owner, { type: "other", name: "PPF" }); // only funds have a code to compare
    expect(await db.select(owner, "select id from public.holdings")).toHaveLength(4);
  });

  it("do not stop an account from being deleted", async () => {
    const user = await db.createUser();
    const id = await addHolding(user);
    await addEntry(user, id);
    await addRow(user, { holding_id: id });
    await addChoice(user, { resolution_type: "investment_debit", holding_id: id });
    await db.admin(`delete from auth.users where id = '${user}'`);
    expect(await db.admin(`select id from public.holdings where user_id = '${user}'`)).toEqual([]);
  });
});

describe("delete_holding", () => {
  it("removes an unused holding, and its choice from every statement row", async () => {
    const user = await db.createUser();
    const [id, kept] = [await addHolding(user), await addHolding(user, { ...FUND, name: "Another Fund", scheme_code: "100002" })];
    await addRow(user, { holding_id: id, resolution_type: "investment_debit" });
    await addRow(user, { holding_id: id, resolution_type: "investment_debit", review_status: "skipped" });
    await addRow(user, { holding_id: kept });
    await addChoice(user, { resolution_type: "investment_debit", holding_id: id });
    await addChoice(user, { payee_key: "ANOTHER", resolution_type: "investment_debit", holding_id: kept });

    expect(await call(user, "delete_holding", id)).toEqual({ status: "deleted" });
    expect(await db.select(user, "select id from public.holdings")).toEqual([{ id: kept }]);
    expect(
      await db.select(user, "select review_status, holding_id from public.imported_transactions order by created_at"),
    ).toEqual([
      { review_status: "pending", holding_id: null },
      { review_status: "skipped", holding_id: null },
      { review_status: "pending", holding_id: kept },
    ]);
    expect(await db.select(user, "select payee_key from public.payee_choices")).toEqual([{ payee_key: "ANOTHER" }]);
    expect(await audits(user, "holding_deleted")).toEqual([{ entity_id: id, name: FUND.name }]);
  });

  it("refuses while an investment uses the holding, and changes nothing", async () => {
    const user = await db.createUser();
    const id = await addHolding(user);
    await addEntry(user, id);
    await addRow(user, { holding_id: id });
    await addChoice(user, { resolution_type: "investment_debit", holding_id: id });

    expect(await call(user, "delete_holding", id)).toEqual({ status: "in_use", entries: 1 });
    expect(await db.select(user, "select id from public.holdings")).toEqual([{ id }]);
    expect(await db.select(user, "select holding_id from public.imported_transactions")).toEqual([{ holding_id: id }]);
    expect(await db.select(user, "select id from public.payee_choices")).toHaveLength(1);
    expect(await audits(user, "holding_deleted")).toEqual([]);
    // Nor can the table be changed behind the function's back.
    await expect(db.exec(user, "delete from public.holdings")).rejects.toThrow(/violates foreign key constraint/);
  });
});

describe("payee_choices", () => {
  it.each<[string, Values]>([
    ["a payee that is still waiting", { resolution_type: "pending" }],
    ["a salary", { direction: "credit", resolution_type: "salary_credit" }],
    ["an expense without a category", { resolution_type: "expense" }],
    ["an unknown direction", { direction: "sideways", resolution_type: "ignore" }],
  ])("refuse %s", async (_name, values) => {
    const user = await db.createUser();
    await expect(addChoice(user, values)).rejects.toThrow(/violates check constraint/);
  });

  it("refuse a holding on anything but an investment, and a category on anything but an expense", async () => {
    const user = await db.createUser();
    const [holding, food] = [await addHolding(user), await categoryId(user, "Food")];
    await expect(addChoice(user, { resolution_type: "ignore", holding_id: holding })).rejects.toThrow(/check constraint/);
    await expect(addChoice(user, { resolution_type: "ignore", category_id: food })).rejects.toThrow(/check constraint/);
    await addChoice(user, { resolution_type: "expense", category_id: food });
    await addChoice(user, { payee_key: "BROKER", resolution_type: "investment_debit", holding_id: holding });
  });

  it("keep one answer per payee and direction", async () => {
    const user = await db.createUser();
    await addChoice(user, { resolution_type: "ignore" });
    await addChoice(user, { direction: "credit", resolution_type: "ignore" });
    await expect(addChoice(user, { resolution_type: "own_transfer" })).rejects.toThrow(/duplicate key/);
  });

  it("go when their category goes", async () => {
    const user = await db.createUser();
    await addChoice(user, { resolution_type: "expense", category_id: await categoryId(user, "Food") });
    await db.exec(user, "delete from public.categories where name = 'Food'");
    expect(await db.select(user, "select id from public.payee_choices")).toEqual([]);
  });

  it("cannot use another user's category", async () => {
    const [owner, other] = [await db.createUser(), await db.createUser()];
    const food = await categoryId(owner, "Food");
    await expect(addChoice(other, { resolution_type: "expense", category_id: food })).rejects.toThrow(/foreign key/);
  });

  it("are out of another user's reach", async () => {
    const [owner, other] = [await db.createUser(), await db.createUser()];
    const id = await addChoice(owner, { resolution_type: "ignore" });
    expect(await db.select(other, "select id from public.payee_choices")).toEqual([]);
    await db.exec(other, "delete from public.payee_choices");
    expect(await db.select(owner, "select id from public.payee_choices")).toEqual([{ id }]);
  });
});

describe("categories", () => {
  const names = async (target: TestDb, user: string) =>
    (await target.select<{ name: string }>(user, `select name from public.categories order by name collate "C"`)).map((c) => c.name);
  const sorted = (list: string[]) => [...list].sort();

  it("are the same 14 for a new user", async () => {
    expect(await names(db, await db.createUser())).toEqual(sorted(CATEGORIES));
  });

  it("are brought up to date for existing users, without losing anything", async () => {
    const old = await createTestDb({ migrationsBefore: "20261217" });
    try {
      const [user, both, cased] = [await old.createUser(), await old.createUser(), await old.createUser()];
      await old.exec(
        user,
        `${insert("categories", { user_id: user, name: "Pets" })};
         insert into public.expense_entries (user_id, month, amount_paise, category_id)
           select '${user}', '2026-10-01', 30000, id from public.categories where name = 'Transport';
         ${insert("month_locks", { user_id: user, month: "2026-10-01" })}`,
      );
      await old.exec(both, insert("categories", { user_id: both, name: "Travel" }));
      await old.exec(cased, insert("categories", { user_id: cased, name: "loan emi" }));
      await old.migrateFrom("20261217");

      expect(await names(old, user)).toEqual(sorted([...CATEGORIES, "Pets"]));
      expect(
        await old.select(
          user,
          "select c.name, e.amount_paise from public.expense_entries e join public.categories c on c.id = e.category_id",
        ),
      ).toEqual([{ name: "Travel", amount_paise: 30000 }]);
      expect(await names(old, both)).toEqual(sorted([...CATEGORIES, "Transport"]));
      expect(await names(old, cased)).toEqual(sorted([...CATEGORIES.filter((c) => c !== "Loan EMI"), "loan emi"]));
    } finally {
      await old.drop();
    }
  });
});
