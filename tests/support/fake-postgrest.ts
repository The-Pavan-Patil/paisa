type Row = Record<string, unknown>;
type Failure = { message: string; code?: string } | null;

/** Supabase answers a query with at most this many rows. */
const MAX_ROWS = 1_000;

/**
 * A tiny in-memory Supabase client for route tests: the filters the app uses, select, insert, upsert and update.
 * It has no row level security, so a test can check that the code filters by user. Name a table in
 * `failing` and every query on it answers with an error. A database function answers with what `results`
 * holds under its name, or what a function in `functions` works out from its arguments, and `calls` lists the
 * arguments it got.
 */
export function createFakePostgrest(userId = "u1") {
  const tables: Record<string, Row[]> = {};
  const failing = new Set<string>();
  const calls: { name: string; args: Row }[] = [];
  const results: Record<string, { data: unknown; error: Failure }> = {};
  const functions: Record<string, (args: Row) => { data: unknown; error: Failure }> = {};
  /** An error for an insert or an update on a table, while reads still work. Nothing is written. */
  const writeFailures: Record<string, NonNullable<Failure>> = {};

  const from = (table: string) => {
    let rows = (tables[table] ??= []);
    let patch: Row | null = null;
    let page: [number, number] = [0, MAX_ROWS - 1];
    const sorts: { column: string; down: boolean }[] = [];
    let refused: Failure = null;
    let writing = false;
    /** A column, or a text inside a JSON column: "staging_meta->>month". */
    const read = (r: Row, column: string): unknown => {
      const [name, key] = column.split("->>");
      return (key ? (r[name!] as Row | null | undefined)?.[key] : r[column]) ?? null;
    };
    const keep = (test: (value: unknown) => boolean) => (column: string) => {
      rows = rows.filter((r) => test(read(r, column)));
      return query;
    };
    const run = (): { data: Row[]; error: null } | { data: null; error: Failure } => {
      if (failing.has(table)) return { data: null, error: { message: `${table} is down` } };
      if (refused) return { data: null, error: refused };
      if (writing && writeFailures[table]) return { data: null, error: writeFailures[table]! };
      if (patch) rows.forEach((r) => Object.assign(r, patch));
      const sorted = [...rows].sort((a, b) => {
        for (const { column, down } of sorts) {
          const [x, y] = [read(a, column), read(b, column)] as [string, string];
          if (x !== y) return (x < y ? -1 : 1) * (down ? -1 : 1);
        }
        return 0;
      });
      return { data: sorted.slice(page[0], page[1] + 1).map((r) => ({ ...r })), error: null };
    };
    const one = async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    };
    const query = {
      select: () => query,
      order: (column: string, opts?: { ascending?: boolean }) => {
        sorts.push({ column, down: opts?.ascending === false });
        return query;
      },
      range: (first: number, last: number) => {
        page = [first, Math.min(last, first + MAX_ROWS - 1)];
        return query;
      },
      insert: (values: Row) => {
        const row = { id: `new-${tables[table]!.length + 1}`, ...values };
        writing = true;
        if (!failing.has(table) && !writeFailures[table]) tables[table]!.push(row);
        rows = [row];
        return query;
      },
      /** As in the database, a new row's `category_id` has to be in `categories`. */
      upsert: (values: Row, opts: { onConflict: string; ignoreDuplicates?: boolean }) => {
        const existing = tables[table]!.find((r) => opts.onConflict.split(",").every((c) => r[c] === values[c]));
        if (existing) {
          if (!opts.ignoreDuplicates && !failing.has(table)) Object.assign(existing, values);
          rows = opts.ignoreDuplicates ? [] : [existing];
        } else if (values.category_id && !tables.categories?.some((c) => c.id === values.category_id)) {
          refused = { message: `${table} refers to a category that is gone`, code: "23503" };
        } else {
          query.insert(values);
        }
        return query;
      },
      update: (values: Row) => {
        patch = values;
        writing = true;
        return query;
      },
      eq: (column: string, value: unknown) => keep((v) => v === value)(column),
      in: (column: string, values: unknown[]) => keep((v) => values.includes(v))(column),
      gte: (column: string, value: string) => keep((v) => String(v) >= value)(column),
      lte: (column: string, value: string) => keep((v) => String(v) <= value)(column),
      lt: (column: string, value: string) => keep((v) => String(v) < value)(column),
      /** Only `not(column, "is", null)`. */
      not: (column: string) => keep((v) => v !== null)(column),
      maybeSingle: one,
      single: one,
      then: (resolve: (r: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return query;
  };

  return {
    tables,
    failing,
    calls,
    results,
    functions,
    writeFailures,
    client: {
      from,
      rpc: async (name: string, args: Row) => {
        calls.push({ name, args });
        const run = functions[name];
        if (run) return run(args);
        return results[name] ?? { data: null, error: { message: `${name} has no result` } };
      },
      auth: { getUser: async () => ({ data: { user: { id: userId } } }) },
    },
    reset() {
      for (const name of Object.keys(tables)) delete tables[name];
      for (const name of Object.keys(results)) delete results[name];
      for (const name of Object.keys(functions)) delete functions[name];
      for (const name of Object.keys(writeFailures)) delete writeFailures[name];
      calls.length = 0;
      failing.clear();
    },
  };
}
