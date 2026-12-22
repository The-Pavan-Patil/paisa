import { randomUUID } from "node:crypto";
import { inject } from "vitest";
import { applyMigrations, runSql, TEMPLATE_DB } from "./psql";

export interface TestDb {
  /** Inserts into auth.users; the trigger creates the profile and categories. */
  createUser(): Promise<string>;
  /** Runs one query as role `authenticated` with that user's id, so RLS applies. */
  select<T>(userId: string, sql: string): Promise<T[]>;
  /** Same, for writes. Everything in one call is one transaction. Rejects with the Postgres message. */
  exec(userId: string, sql: string): Promise<void>;
  /** As superuser, past RLS. Returns the rows of a query, or nothing for a write. */
  admin<T>(sql: string): Promise<T[]>;
  /** Applies the migrations left out by `migrationsBefore`, or only those that sort before `before`. */
  migrateFrom(name: string, before?: string): Promise<void>;
  drop(): Promise<void>;
}

/** A safely quoted ::jsonb literal. */
export const json = (v: unknown): string => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;

const asRows = (sql: string) => `select coalesce(json_agg(t), '[]') from (${sql}) t;`;

/** A fresh database with every migration applied, or only those that sort before `migrationsBefore`. */
export async function createTestDb(opts: { migrationsBefore?: string } = {}): Promise<TestDb> {
  const socketDir = inject("pgSocketDir");
  const name = `t_${randomUUID().replace(/-/g, "")}`;
  if (opts.migrationsBefore) {
    await runSql(socketDir, "postgres", `create database ${name}`);
    await applyMigrations(socketDir, name, { before: opts.migrationsBefore });
  } else {
    await runSql(socketDir, "postgres", `create database ${name} template ${TEMPLATE_DB}`);
  }

  const run = (sql: string) => runSql(socketDir, name, sql);
  const asUser = (userId: string, sql: string) =>
    run(`begin; set local role authenticated; set local "request.jwt.claim.sub" = '${userId}';\n${sql}\n;commit;`);

  return {
    async createUser() {
      const id = randomUUID();
      await run(`insert into auth.users (id, email) values ('${id}', '${id}@example.test')`);
      return id;
    },
    async select<T>(userId: string, sql: string) {
      return JSON.parse(await asUser(userId, asRows(sql))) as T[];
    },
    async exec(userId, sql) {
      await asUser(userId, sql);
    },
    async admin<T>(sql: string) {
      if (!/^\s*(select|with|values)\b/i.test(sql)) {
        await run(sql);
        return [];
      }
      return JSON.parse(await run(asRows(sql))) as T[];
    },
    migrateFrom: (from, before) => applyMigrations(socketDir, name, { from, before }),
    async drop() {
      await runSql(socketDir, "postgres", `drop database if exists ${name} with (force)`);
    },
  };
}
