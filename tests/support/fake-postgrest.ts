type Row = Record<string, unknown>;
type Failure = { message: string } | null;

/**
 * A tiny in-memory Supabase client for route tests: the filters the app uses, select, insert and update.
 * It has no row level security, so a test can check that the code filters by user. Name a table in
 * `failing` and every query on it answers with an error.
 */
export function createFakePostgrest(userId = "u1") {
  const tables: Record<string, Row[]> = {};
  const failing = new Set<string>();

  const from = (table: string) => {
    let rows = (tables[table] ??= []);
    let patch: Row | null = null;
    const keep = (test: (value: unknown) => boolean) => (column: string) => {
      rows = rows.filter((r) => test(r[column] ?? null));
      return query;
    };
    const run = (): { data: Row[]; error: null } | { data: null; error: Failure } => {
      if (failing.has(table)) return { data: null, error: { message: `${table} is down` } };
      if (patch) rows.forEach((r) => Object.assign(r, patch));
      return { data: rows.map((r) => ({ ...r })), error: null };
    };
    const one = async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    };
    const query = {
      select: () => query,
      order: () => query,
      insert: (values: Row) => {
        const row = { id: `new-${tables[table]!.length + 1}`, ...values };
        if (!failing.has(table)) tables[table]!.push(row);
        rows = [row];
        return query;
      },
      update: (values: Row) => {
        patch = values;
        return query;
      },
      eq: (column: string, value: unknown) => keep((v) => v === value)(column),
      in: (column: string, values: unknown[]) => keep((v) => values.includes(v))(column),
      gte: (column: string, value: string) => keep((v) => String(v) >= value)(column),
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
    client: { from, auth: { getUser: async () => ({ data: { user: { id: userId } } }) } },
    reset() {
      for (const name of Object.keys(tables)) delete tables[name];
      failing.clear();
    },
  };
}
