import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const TEMPLATE_DB = "paisa_template";

const MIGRATIONS = path.resolve(__dirname, "../../supabase/migrations");

/**
 * A minimal environment: nothing like PGHOST or PGSERVICE from the developer's shell can point these
 * commands at another server.
 */
export const pgEnv: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  LC_ALL: "C",
  PGCLIENTENCODING: "UTF8",
  NODE_ENV: process.env.NODE_ENV,
};

/** Runs SQL through psql on the test cluster's own socket. Rejects with the Postgres error text. */
export function runSql(socketDir: string, database: string, sql: string): Promise<string> {
  const args = ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-h", socketDir, "-p", "5432", "-U", "postgres", "-d", database, "-f", "-"];
  return new Promise((resolve, reject) => {
    const child = execFile("psql", args, { env: pgEnv, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      reject(new Error(stderr.match(/(?:ERROR|FATAL):\s+(.*)/)?.[1] ?? (stderr.trim() || err.message)));
    });
    child.stdin?.end(sql);
  });
}

/** From this day Supabase gives nobody access to a new table, so each migration has to grant it. */
const NO_DEFAULT_GRANTS = "20261030";
const REVOKE_DEFAULT_GRANTS =
  "alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;";

/** Applies migrations in filename order: the stub and every one, or only those `from` or `before` a name. */
export async function applyMigrations(
  socketDir: string,
  database: string,
  range: { from?: string; before?: string } = {},
): Promise<void> {
  if (!range.from) {
    await runSql(socketDir, database, readFileSync(path.join(__dirname, "supabase-stub.sql"), "utf8"));
  }
  const files = readdirSync(MIGRATIONS).filter(
    (f) => f.endsWith(".sql") && (!range.from || f >= range.from) && (!range.before || f < range.before),
  );
  for (const file of files.sort()) {
    try {
      const sql = readFileSync(path.join(MIGRATIONS, file), "utf8");
      await runSql(socketDir, database, file < NO_DEFAULT_GRANTS ? sql : `${REVOKE_DEFAULT_GRANTS}\n${sql}`);
    } catch (e) {
      throw new Error(`Migration ${file} does not apply: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
