import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, json, type TestDb } from "./harness";
import { addFund } from "./statements";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(() => db?.drop());

type Row = { id: string; resolution_type: string; resolved_category_name: string | null; holding_id: string | null; payee_key: string | null; staging_meta: unknown; review_status: string };

async function addBatch(user: string, status: string[] = ["pending", "pending"]) {
  const batch = randomUUID();
  const ids = status.map(() => randomUUID());
  await db.exec(
    user,
    `insert into public.import_batches (id, user_id) values ('${batch}', '${user}');
     ${ids
       .map(
         (id, i) => `insert into public.imported_transactions
           (id, user_id, batch_id, upstream_txn_id, txn_date, amount_paise, direction, review_status, staging_meta)
           values ('${id}', '${user}', '${batch}', '${id}', '2026-12-05', ${100_000 + i}, 'debit',
                   '${status[i]}', '{"own_account": false}')`,
       )
       .join(";\n")}`,
  );
  return { batch, ids };
}

const patch = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  resolution_type: "expense",
  resolved_category_name: "Food",
  holding_id: null,
  payee_key: "CORNER SHOP",
  staging_meta: { own_account: false, chosen: true },
  ...over,
});
const save = (user: string, batch: string, patches: unknown[]) =>
  db.select<Row>(user, `select * from public.save_import_review('${batch}', ${json(patches)}) order by id`);
const rows = (user: string, batch: string) =>
  db.select<Row>(user, `select * from public.imported_transactions where batch_id = '${batch}' order by id`);

describe("save_import_review", () => {
  it("stores every patch in one call, and returns the updated rows", async () => {
    const user = await db.createUser();
    const fund = await addFund(db, user);
    const { batch, ids } = await addBatch(user);
    const [first, second] = [...ids].sort();
    const updated = await save(user, batch, [
      patch(first!),
      patch(second!, { resolution_type: "investment_debit", resolved_category_name: null, holding_id: fund }),
    ]);
    expect(updated).toMatchObject([
      { id: first, resolution_type: "expense", resolved_category_name: "Food", holding_id: null, review_status: "pending" },
      { id: second, resolution_type: "investment_debit", resolved_category_name: null, holding_id: fund, payee_key: "CORNER SHOP" },
    ]);
    expect(updated[0]?.staging_meta).toEqual({ own_account: false, chosen: true });
    expect(await rows(user, batch)).toEqual(updated);
  });

  it("refuses the whole request when a row is no longer waiting, and says which", async () => {
    const user = await db.createUser();
    const { batch, ids } = await addBatch(user, ["pending", "imported"]);
    const before = await rows(user, batch);
    const saved = ids[1]!;
    await expect(save(user, batch, [patch(ids[0]!), patch(saved)])).rejects.toThrow(`row_not_editable:${saved}`);
    expect(await rows(user, batch)).toEqual(before);
  });

  it("refuses a row that is not in this upload, and leaves another upload alone", async () => {
    const user = await db.createUser();
    const [one, two] = [await addBatch(user), await addBatch(user)];
    const before = await rows(user, one.batch);
    await expect(save(user, one.batch, [patch(one.ids[0]!), patch(two.ids[0]!)])).rejects.toThrow(
      `row_not_editable:${two.ids[0]}`,
    );
    expect(await rows(user, one.batch)).toEqual(before);
  });

  it("never touches another owner's rows", async () => {
    const [owner, other] = [await db.createUser(), await db.createUser()];
    const { batch, ids } = await addBatch(owner);
    const before = await db.admin<Row>(`select * from public.imported_transactions where batch_id = '${batch}' order by id`);
    await expect(save(other, batch, ids.map((id) => patch(id)))).rejects.toThrow("row_not_editable:");
    expect(await db.admin(`select * from public.imported_transactions where batch_id = '${batch}' order by id`)).toEqual(before);
  });

  it("takes the last patch when a row is named twice", async () => {
    const user = await db.createUser();
    const { batch, ids } = await addBatch(user, ["pending"]);
    const updated = await save(user, batch, [patch(ids[0]!), patch(ids[0]!, { resolved_category_name: "Travel" })]);
    expect(updated).toMatchObject([{ id: ids[0], resolved_category_name: "Travel" }]);
  });

  it("refuses a caller that is not signed in", async () => {
    await expect(db.admin(`select * from public.save_import_review('${randomUUID()}', '[]'::jsonb)`)).rejects.toThrow(
      "not_signed_in",
    );
  });
});
