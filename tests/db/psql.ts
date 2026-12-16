import { execFile } from "node:child_process";

export const TEMPLATE_DB = "paisa_template";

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
