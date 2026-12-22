import { randomUUID } from "node:crypto";
import { buildStagingRows } from "@/lib/domain/statementStaging";
import { rupeesToPaise } from "@/lib/money";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";
import { buildHdfcWorkbook, type FixtureTxn } from "@/lib/parsers/__tests__/hdfc-fixture";
import { readPayee } from "@/lib/sorting/payee";
import { sortRows, type SortableRow, type SortContext } from "@/lib/sorting/sortRows";
import { json, type TestDb } from "./harness";

export type StageResult = {
  batch_id: string;
  total: number;
  new: number;
  repeats: number;
  waiting: { batch_id: string; rows: number }[];
};

export const OPENING = 100_000;

/** The statement's dates (DD/MM/YYYY) and the balance it opens with, in rupees. December 2026 by default. */
export type Period = { from: string; to: string; opening: number };
const DECEMBER_2026: Period = { from: "01/12/2026", to: "31/12/2026", opening: OPENING };

/** The SQL that stages an invented statement, read by the real code. */
export function stageSql(txns: FixtureTxn[], period: Period = DECEMBER_2026): string {
  const file = buildHdfcWorkbook({ txns, ...period });
  const parsed = parseHdfcXls(file);
  const batch = {
    source_filename: "statement.xls",
    statement_from: parsed.statementFrom,
    statement_to: parsed.statementTo,
    opening_balance_paise: rupeesToPaise(period.opening),
    closing_balance_paise: null,
    statement_check: { status: "ok" },
  };
  const rows = buildStagingRows(parsed, []);
  return `select public.stage_statement_import(${json(batch)}, ${json(rows)}) as r`;
}

const CONTEXT: SortContext = {
  employerName: "EXAMPLE EMPLOYER",
  salaryPaiseByMonth: {},
  savedSalaries: [],
  defaultSalaryPaise: null,
  sips: [],
  savedSips: [],
  choices: [],
  ai: { on: false, answers: [] },
};

let nextCode = 100_001;

/** Adds a fund, which is all an investment needs to be saved. A fund is held once, so each gets a code of its own. */
export async function addFund(
  db: TestDb,
  userId: string,
  values: {
    name?: string;
    scheme_code?: string;
    sip_amount_paise?: number;
    sip_day?: number;
    sip_payee_key?: string | null;
  } = {},
): Promise<string> {
  const id = randomUUID();
  const row = { id, user_id: userId, type: "fund", name: "Example Fund", scheme_code: String(nextCode++), ...values };
  const columns = Object.keys(row).join(", ");
  await db.exec(
    userId,
    `insert into public.holdings (${columns}) select ${columns} from jsonb_populate_record(null::public.holdings, ${json(row)})`,
  );
  return id;
}

/**
 * Stages an invented statement and answers the review as the owner would: rows the rules know keep their
 * answer. Of the rest, an ACH debit is an investment, other debits are "Other" and credits are extra credit.
 * Every investment goes to a new fund, "Example Fund".
 */
export async function stage(
  db: TestDb,
  userId: string,
  txns: FixtureTxn[],
  period?: Period,
): Promise<StageResult> {
  const [row] = await db.select<{ r: StageResult }>(userId, stageSql(txns, period));
  const { batch_id } = row!.r;

  const waiting = await db.select<Omit<SortableRow, "ownAccount">>(
    userId,
    `select id, txn_date as date, direction, amount_paise as "amountPaise", narration_raw as narration, bank_ref as "bankRef"
     from public.imported_transactions where batch_id = '${batch_id}' and review_status = 'pending'`,
  );
  const sorted = sortRows(waiting.map((r) => ({ ...r, ownAccount: false })), CONTEXT);
  const answer = (r: (typeof waiting)[number]) => {
    const { type, category } = sorted.get(r.id)!;
    if (type !== "pending") return { type, category };
    if (r.direction === "credit") return { type: "additional_credit" };
    return r.narration.startsWith("ACH D") ? { type: "investment_debit" } : { type: "expense", category: "Other" };
  };
  const isInvestment = (r: (typeof waiting)[number]) => answer(r).type === "investment_debit";
  const fund = waiting.some(isInvestment) ? await addFund(db, userId) : null;
  const answers = waiting.map((r) => ({
    id: r.id,
    payee: readPayee(r.narration).key,
    holding: isInvestment(r) ? fund : null,
    ...answer(r),
  }));
  await db.exec(
    userId,
    `update public.imported_transactions t
     set resolution_type = a.type::public.import_resolution_type, resolved_category_name = a.category,
         holding_id = a.holding, payee_key = a.payee
     from jsonb_to_recordset(${json(answers)}) as a (id uuid, type text, category text, holding uuid, payee text)
     where t.id = a.id`,
  );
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
