import { buildStagingRows } from "@/lib/domain/statementStaging";
import { rupeesToPaise } from "@/lib/money";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";
import { buildHdfcWorkbook, type FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { json, type TestDb } from "./harness";

export type StageResult = {
  batch_id: string;
  total: number;
  new: number;
  repeats: number;
  waiting: { batch_id: string; rows: number }[];
};

export const OPENING = 100_000;

/** The SQL that stages an invented statement, read and sorted by the real code. */
export function stageSql(txns: FixtureTxn[]): string {
  const file = buildHdfcWorkbook({ txns, opening: OPENING, from: "01/12/2026", to: "31/12/2026" });
  const parsed = parseHdfcXls(file, { employerName: "EXAMPLE EMPLOYER" });
  const batch = {
    source_filename: "statement.xls",
    statement_from: parsed.statementFrom,
    statement_to: parsed.statementTo,
    opening_balance_paise: rupeesToPaise(OPENING),
    closing_balance_paise: null,
    statement_check: { status: "ok" },
  };
  const rows = buildStagingRows(parsed, {
    salaryPaiseByMonth: {},
    defaultSalaryPaise: null,
    categoryIdByName: new Map(),
  });
  return `select public.stage_statement_import(${json(batch)}, ${json(rows)}) as r`;
}

export async function stage(db: TestDb, userId: string, txns: FixtureTxn[]): Promise<StageResult> {
  const [row] = await db.select<{ r: StageResult }>(userId, stageSql(txns));
  return row!.r;
}

/** Ids of a batch's rows in bank order, optionally only those matching a condition. */
export async function rowIds(db: TestDb, userId: string, batchId: string, where = "true"): Promise<string[]> {
  const rows = await db.select<{ id: string }>(
    userId,
    `select id from public.imported_transactions where batch_id = '${batchId}' and (${where})
     order by txn_date, amount_paise desc, dedup_key`,
  );
  return rows.map((r) => r.id);
}

export type SaveResult = { status: string; [key: string]: unknown };

/** Saves the given rows, or every row of the batch. */
export async function save(
  db: TestDb,
  userId: string,
  batchId: string,
  ids?: string[],
  choices: Record<string, string> = {},
): Promise<SaveResult> {
  const list = ids ?? (await rowIds(db, userId, batchId));
  const array = `array[${list.map((id) => `'${id}'`).join(",")}]::uuid[]`;
  const [row] = await db.select<{ r: SaveResult }>(
    userId,
    `select public.commit_statement_import_batch('${batchId}', ${array}, ${json(choices)}) as r`,
  );
  return row!.r;
}

export async function setSalary(db: TestDb, userId: string, month: string, rupees: number): Promise<void> {
  await db.exec(
    userId,
    `insert into public.monthly_salary (user_id, month, amount_paise) values ('${userId}', '${month}-01', ${rupees * 100})
     on conflict (user_id, month) do update set amount_paise = excluded.amount_paise`,
  );
}

/** Everything the months show, without ids, so two users' ledgers can be compared. */
export async function ledger(db: TestDb, userId: string) {
  const of = (table: string, columns: string) =>
    db.select<Record<string, unknown>>(
      userId,
      `select to_char(month, 'YYYY-MM') as month, amount_paise / 100.0 as rupees${columns}
       from public.${table} order by month, amount_paise, id`,
    );
  return {
    salary: await of("monthly_salary", ""),
    credits: await of("additional_credit_entries", ", description"),
    expenses: await of("expense_entries", ", merchant_name"),
    investments: await of("investment_entries", ", kind, account_source, notes"),
  };
}
