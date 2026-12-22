export function buildCsv(headers: string[], rows: Array<Array<string | number>>): string {
  const esc = (value: string | number) => {
    let s = String(value ?? "");
    // A spreadsheet runs text that starts with these as a formula. Numbers are not text, so they stay as they are.
    if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    if (s.includes(",") || s.includes("\"") || s.includes("\n") || s.includes("\r")) {
      return `"${s.replace(/"/g, "\"\"")}"`;
    }
    return s;
  };

  const head = headers.map(esc).join(",");
  const body = rows.map((row) => row.map(esc).join(",")).join("\n");
  return `${head}\n${body}\n`;
}
