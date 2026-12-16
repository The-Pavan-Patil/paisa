import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { pgEnv, runSql, TEMPLATE_DB } from "./psql";

declare module "vitest" {
  export interface ProvidedContext {
    pgSocketDir: string;
  }
}

const MIN_VERSION = 15;
const MIGRATIONS = path.resolve(__dirname, "../../supabase/migrations");

function assertPostgres(): void {
  let version: string;
  try {
    version = execFileSync("initdb", ["--version"], { env: pgEnv, encoding: "utf8" });
  } catch {
    throw new Error(`npm run test:db needs Postgres ${MIN_VERSION} or newer, with initdb, pg_ctl and psql on your PATH.`);
  }
  const major = Number(version.match(/(\d+)/)?.[1]);
  if (!(major >= MIN_VERSION)) {
    throw new Error(`npm run test:db needs Postgres ${MIN_VERSION} or newer. Found: ${version.trim()}`);
  }
}

/**
 * Starts a throwaway Postgres that listens only on a Unix socket inside a new temporary folder, then
 * applies the Supabase stub and every migration to a template. Each test file works on its own copy.
 */
export default async function setup(project: TestProject): Promise<() => void> {
  assertPostgres();

  // macOS limits a socket path to about 100 characters, and the socket file name takes 14.
  const base = os.tmpdir().length > 70 ? "/tmp" : os.tmpdir();
  const dir = mkdtempSync(path.join(base, "paisa-pg-"));
  const data = path.join(dir, "data");
  const log = path.join(dir, "log");
  const pgCtl = (...args: string[]) => execFileSync("pg_ctl", ["-D", data, ...args], { env: pgEnv, stdio: "ignore" });

  const teardown = () => {
    try {
      pgCtl("-m", "immediate", "-w", "stop");
    } catch {
      // It never started.
    }
    rmSync(dir, { recursive: true, force: true });
  };

  try {
    execFileSync("initdb", ["-D", data, "-U", "postgres", "--auth=trust", "--encoding=UTF8", "--locale=C", "--no-sync"], {
      env: pgEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    const options = `-c listen_addresses='' -c unix_socket_directories='${dir}' -c port=5432 -c fsync=off`;
    try {
      pgCtl("-w", "-l", log, "-o", options, "start");
    } catch {
      throw new Error(`The test Postgres did not start:\n${readFileSync(log, "utf8")}`);
    }

    await runSql(dir, "postgres", `create database ${TEMPLATE_DB}`);
    await runSql(dir, TEMPLATE_DB, readFileSync(path.join(__dirname, "supabase-stub.sql"), "utf8"));
    for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
      try {
        await runSql(dir, TEMPLATE_DB, readFileSync(path.join(MIGRATIONS, file), "utf8"));
      } catch (e) {
        throw new Error(`Migration ${file} does not apply: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } catch (e) {
    teardown();
    throw e;
  }

  project.provide("pgSocketDir", dir);
  return teardown;
}
