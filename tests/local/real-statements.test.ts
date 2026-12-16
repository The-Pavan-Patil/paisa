import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkStatement } from "@/lib/domain/statementCheck";
import { assignRowKeys, toKeyableRow } from "@/lib/domain/statementRowKey";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";
import { readPayee } from "@/lib/sorting/payee";

/**
 * Runs only against files you name yourself, and they never belong in the repo:
 *   PAISA_STATEMENTS="/path/one.xls:/path/two.xls" npx vitest run tests/local
 * Files are numbered and only counts are compared, so a failure prints nothing private.
 */
const paths = (process.env.PAISA_STATEMENTS ?? "").split(":").filter(Boolean);

describe.skipIf(!process.env.PAISA_STATEMENTS)("real statements", () => {
  paths.forEach((path, i) => {
    it(`file ${i + 1} is read completely`, () => {
      const parsed = parseHdfcXls(readFileSync(path));
      expect(parsed.transactions.length > 0, "the file has rows").toBe(true);
      expect(checkStatement(parsed).status).toBe("ok");
    });

    it(`file ${i + 1} names the account holder`, () => {
      const found = parseHdfcXls(readFileSync(path)).accountHolder !== "";
      console.log(`file ${i + 1}: account holder found: ${found ? "yes" : "no"}`);
      expect(found).toBe(true);
    });

    it(`file ${i + 1} adds each row once, wherever the first part was cut`, () => {
      const rows = parseHdfcXls(readFileSync(path)).transactions.map(toKeyableRow);
      const all = assignRowKeys(rows);
      const badCuts = Array.from({ length: rows.length + 1 }, (_, cut) =>
        new Set([...assignRowKeys(rows.slice(0, cut)), ...all]).size,
      ).filter((size) => size !== rows.length).length;
      expect(badCuts).toBe(0);
    });

    it(`file ${i + 1} gives every UPI ID one payee key`, () => {
      const rows = parseHdfcXls(readFileSync(path)).transactions;
      const keysById = new Map<string, Set<string | null>>();
      const idsByKey = new Map<string | null, Set<string>>();
      for (const { narrationRaw } of rows) {
        const id = /^UPI-/i.test(narrationRaw) ? narrationRaw.split("-").find((p) => p.includes("@")) : undefined;
        if (!id || /X{4,}|\*/i.test(id)) continue;
        const { key } = readPayee(narrationRaw);
        keysById.set(id, (keysById.get(id) ?? new Set()).add(key));
        idsByKey.set(key, (idsByKey.get(key) ?? new Set()).add(id));
      }
      const shared = [...idsByKey.values()].filter((ids) => ids.size > 1).length;
      console.log(`file ${i + 1}: ${rows.length} rows, ${shared} keys shared by more than one UPI ID`);
      expect([...keysById.values()].filter((keys) => keys.size !== 1).length).toBe(0);
    });
  });

  // A SIP is only recognised next month if the bank's text gives its debit the same payee key again.
  it.skipIf(paths.length < 2)("give an ACH debit of one amount the same payee key in every file", () => {
    const keysByAmount = paths.map((path) => {
      const keys = new Map<number, Set<string | null>>();
      for (const t of parseHdfcXls(readFileSync(path)).transactions) {
        if (t.direction !== "debit" || !/^ACH\s+D/i.test(t.narrationRaw)) continue;
        keys.set(t.amount, (keys.get(t.amount) ?? new Set()).add(readPayee(t.narrationRaw).key));
      }
      return keys;
    });
    const amounts = new Set(keysByAmount.flatMap((keys) => [...keys.keys()]));
    let compared = 0;
    let changed = 0;
    for (const amount of amounts) {
      // Several payees of one amount in one file cannot be paired up by amount.
      const found = keysByAmount.flatMap((keys) => (keys.has(amount) ? [keys.get(amount)!] : []));
      if (found.length < 2 || found.some((keys) => keys.size !== 1)) continue;
      compared += 1;
      if (new Set(found.flatMap((keys) => [...keys])).size !== 1 || found[0]!.has(null)) changed += 1;
    }
    console.log(`ACH debits: ${compared} amounts found in more than one file, ${changed} with another payee key`);
    expect(changed).toBe(0);
  });
});
