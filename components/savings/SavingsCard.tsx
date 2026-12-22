import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { historyMonths, savingsText, signedText } from "@/lib/domain/savings";
import { formatPaise } from "@/lib/money";
import { formatDay, formatMonthLabel, parseMonthKey } from "@/lib/month";
import type { SavingsMonth } from "@/lib/queries/savings";

const red = (paise: number) => (paise < 0 ? "text-red-700" : "");
const shortMonth = (month: string) =>
  parseMonthKey(month).toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });

/** Money left over each month stays in the account. What each month added to savings, or used of them. */
export function SavingsCard({ months }: { months: SavingsMonth[] }) {
  const first = months[0];
  const shown = historyMonths(months);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle>Savings</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        {!first ? (
          <p className="text-zinc-600">Upload a statement to start counting savings.</p>
        ) : (
          <>
            <p className="flex justify-between gap-2 text-zinc-600">
              {first.startsOn ? (
                <>
                  <span>Starting balance (statement, {formatDay(first.startsOn, true)})</span>
                  <span className="font-semibold tabular-nums text-zinc-900">{formatPaise(first.savingsStartPaise)}</span>
                </>
              ) : (
                <span>Starting balance unknown. Savings start at {formatPaise(0)} in {formatMonthLabel(first.month)}.</span>
              )}
            </p>

            {/* A phone has no room for four columns. */}
            <ul className="divide-y divide-zinc-100 rounded-md border border-zinc-200 sm:hidden">
              {shown.map((m) => (
                <li key={m.month} className="flex items-baseline justify-between gap-3 p-2">
                  <div>
                    <div className="font-medium text-zinc-900">{shortMonth(m.month)}</div>
                    <div className={`tabular-nums ${red(m.leftoverPaise) || "text-zinc-600"}`}>
                      {m.inProgress ? "so far " : m.leftoverPaise < 0 ? "used " : "added "}
                      {signedText(m.leftoverPaise)}
                    </div>
                  </div>
                  <div className={`text-right tabular-nums ${m.inProgress ? "text-zinc-600" : `font-medium ${red(m.savingsEndPaise)}`}`}>
                    {m.inProgress ? "in progress" : savingsText(m.savingsEndPaise)}
                  </div>
                </li>
              ))}
            </ul>

            <div className="hidden sm:block">
              <Table>
                <TableHeader>
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead>Month</TableHead>
                    <TableHead className="text-right">Added</TableHead>
                    <TableHead className="text-right">Used</TableHead>
                    <TableHead className="text-right">Savings at month end</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((m) =>
                    m.inProgress ? (
                      <TableRow key={m.month}>
                        <TableCell className="whitespace-nowrap">{shortMonth(m.month)}</TableCell>
                        <TableCell colSpan={2} className={`text-right tabular-nums ${red(m.leftoverPaise)}`}>
                          so far {signedText(m.leftoverPaise)}
                        </TableCell>
                        <TableCell className="text-right text-zinc-600">in progress</TableCell>
                      </TableRow>
                    ) : (
                      <TableRow key={m.month}>
                        <TableCell className="whitespace-nowrap">{shortMonth(m.month)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {m.leftoverPaise > 0 ? signedText(m.leftoverPaise) : "—"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-red-700">
                          {m.leftoverPaise < 0 ? signedText(m.leftoverPaise) : <span className="text-zinc-600">—</span>}
                        </TableCell>
                        <TableCell className={`text-right font-medium tabular-nums ${red(m.savingsEndPaise)}`}>
                          {savingsText(m.savingsEndPaise)}
                        </TableCell>
                      </TableRow>
                    ),
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
