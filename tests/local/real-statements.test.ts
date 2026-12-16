import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkStatement } from "@/lib/domain/statementCheck";
import { assignRowKeys, toKeyableRow } from "@/lib/domain/statementRowKey";
import { parseHdfcXls } from "@/lib/parsers/hdfc-xls";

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

    it(`file ${i + 1} adds each row once, wherever the first part was cut`, () => {
      const rows = parseHdfcXls(readFileSync(path)).transactions.map(toKeyableRow);
      const all = assignRowKeys(rows);
      const badCuts = Array.from({ length: rows.length + 1 }, (_, cut) =>
        new Set([...assignRowKeys(rows.slice(0, cut)), ...all]).size,
      ).filter((size) => size !== rows.length).length;
      expect(badCuts).toBe(0);
    });
  });
});
