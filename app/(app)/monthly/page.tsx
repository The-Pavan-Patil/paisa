import { getSessionUser, getSupabaseServer } from "@/lib/auth/session";
import { loadMonthSummaryBundle } from "@/lib/queries/monthSummary";
import { loadHoldingRows } from "@/lib/queries/holdings";
import { loadMonthPayments } from "@/lib/queries/savedPayments";
import { loadClosedMonths } from "@/lib/domain/monthLock";
import { monthKeySchema } from "@/lib/validation/schemas";
import { formatMonthLabel, monthKeyFromDate } from "@/lib/month";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Link from "next/link";
import { LedgerForm } from "@/components/month/LedgerForm";
import { ReopenMonthPanel } from "@/components/month/ReopenMonthPanel";
import { StatementPayments } from "@/components/month/StatementPayments";
import { MonthlyBankImportButton } from "@/components/import/MonthlyBankImportButton";
import {
  submitCloseMonthForm,
  submitCreditForm,
  submitExpenseForm,
  submitSalaryForm,
} from "@/app/actions/ledger";
import { formatPaise } from "@/lib/money";
import { formatDateTime } from "@/lib/time";

/** Three tabs only fit on a phone with less space around their names. */
const TAB = "flex-1 px-1 sm:flex-none sm:px-3";

export default async function MonthlyPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const sp = await searchParams;
  const parsedMonth = monthKeySchema.safeParse(sp.month);
  const month = parsedMonth.success ? parsedMonth.data : monthKeyFromDate(new Date());

  const user = await getSessionUser();
  if (!user) {
    return null;
  }
  const supabase = await getSupabaseServer();

  const [bundle, closedMonths, payments, holdings] = await Promise.all([
    loadMonthSummaryBundle(supabase, { userId: user.id, month }),
    loadClosedMonths(supabase, user.id),
    loadMonthPayments(supabase, user.id, month),
    loadHoldingRows(supabase, user.id),
  ]);
  const s = bundle.summary;
  const closed = closedMonths.includes(month);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Monthly Entry</h1>
          <p className="text-xs text-zinc-600">Month {month}</p>
        </div>
        <form className="flex items-end gap-2" action="/monthly" method="get">
          <div className="space-y-1">
            <Label htmlFor="month">Month</Label>
            <Input id="month" name="month" type="month" defaultValue={month} className="w-44" />
          </div>
          <Button type="submit" variant="outline">
            Go
          </Button>
        </form>
      </div>

      <div className="sticky top-0 z-10 border border-zinc-200 bg-white p-3 shadow-sm">
        <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
          <MonthlyBankImportButton />
        </div>
        <div className="grid gap-2 md:grid-cols-4">
          <div>
            <div className="text-xs font-medium text-zinc-600">Salary</div>
            <div className="text-sm font-semibold">{formatPaise(s.salaryPaise)}</div>
          </div>
          <div>
            <div className="text-xs font-medium text-zinc-600">Credits</div>
            <div className="text-sm font-semibold">{formatPaise(s.additionalCreditsPaise)}</div>
          </div>
          <div>
            <div className="text-xs font-medium text-zinc-600">Outflows</div>
            <div className="text-sm font-semibold">
              {formatPaise(s.investmentsPaise + s.expensesPaise)}
            </div>
          </div>
          <div>
            <div className="text-xs font-medium text-zinc-600">Remaining (computed)</div>
            <div className="text-sm font-semibold">{formatPaise(s.remainingBalancePaise)}</div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Link className="text-xs underline" href="/imports">
          Quick import from bank
        </Link>
        <Link className="text-xs underline" href={`/api/export?kind=month&month=${month}`}>
          Export month CSV
        </Link>
      </div>

      {closed ? (
        <Card>
          <CardHeader>
            <CardTitle>{formatMonthLabel(month)} is closed.</CardTitle>
          </CardHeader>
          <CardContent>
            <ReopenMonthPanel key={month} closedMonths={closedMonths} initialMonth={month} />
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Salary & credits</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <LedgerForm action={submitSalaryForm} className="space-y-2 rounded-md border border-zinc-200 p-3">
              <input type="hidden" name="month" value={month} />
              <div className="text-xs font-medium">Set salary (INR)</div>
              <Input name="rupees" type="number" step="0.01" placeholder="e.g. 85000" aria-label="Salary (INR)" required />
              <SubmitButton size="sm" pendingLabel="Saving…">
                Save salary
              </SubmitButton>
            </LedgerForm>

            <LedgerForm action={submitCreditForm} className="space-y-2 rounded-md border border-zinc-200 p-3">
              <input type="hidden" name="month" value={month} />
              <div className="text-xs font-medium">Add credit (INR)</div>
              <Input name="rupees" type="number" step="0.01" aria-label="Credit amount (INR)" required />
              <Input name="description" placeholder="Bonus, reimbursement…" aria-label="Credit description" />
              <SubmitButton size="sm" variant="outline" pendingLabel="Adding…">
                Add credit
              </SubmitButton>
            </LedgerForm>
          </CardContent>
        </Card>
      )}

      <Tabs defaultValue="investments">
        <TabsList className="w-full sm:w-auto">
          <TabsTrigger value="investments" className={TAB}>
            Investments
          </TabsTrigger>
          <TabsTrigger value="expenses" className={TAB}>
            Expenses
          </TabsTrigger>
          <TabsTrigger value="statement" className={TAB}>
            From statement
          </TabsTrigger>
        </TabsList>

        <TabsContent value="investments" className="space-y-3">
          <p className="text-xs text-zinc-600">
            Investments come from your bank statement.{" "}
            <Link className="underline" href="/imports">
              Go to Imports
            </Link>
          </p>

          <Table>
            <TableHeader>
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead>Kind</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bundle.investments.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{row.kind}</TableCell>
                  <TableCell className="tabular-nums">{formatPaise(row.amount_paise)}</TableCell>
                  <TableCell>{row.source}</TableCell>
                  <TableCell className="whitespace-nowrap text-zinc-600">{formatDateTime(row.updated_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TabsContent>

        <TabsContent value="expenses" className="space-y-3">
          {closed ? null : (
            <LedgerForm action={submitExpenseForm} className="space-y-2 rounded-md border border-zinc-200 p-3">
              <input type="hidden" name="month" value={month} />
              <div className="grid gap-2 md:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="expense-amount">Amount (INR)</Label>
                  <Input id="expense-amount" name="rupees" type="number" step="0.01" required />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="expense-category">Category</Label>
                  <select id="expense-category" name="categoryId" className="h-9 w-full rounded-md border border-zinc-200 bg-white px-3 text-sm shadow-sm" required>
                    {bundle.categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label htmlFor="expense-merchant">Merchant</Label>
                  <Input id="expense-merchant" name="merchant" placeholder="Optional" />
                </div>
              </div>
              <SubmitButton size="sm" pendingLabel="Adding…">
                Add expense
              </SubmitButton>
            </LedgerForm>
          )}

          <Table>
            <TableHeader>
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead>Amount</TableHead>
                <TableHead>Merchant</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bundle.expenses.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="tabular-nums">{formatPaise(row.amount_paise)}</TableCell>
                  <TableCell className="max-w-[14rem] truncate" title={row.merchant_name ?? undefined}>
                    {row.merchant_name ?? "—"}
                  </TableCell>
                  <TableCell>{row.source}</TableCell>
                  <TableCell className="whitespace-nowrap text-zinc-600">{formatDateTime(row.updated_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TabsContent>

        <TabsContent value="statement">
          <StatementPayments
            key={month}
            payments={payments}
            categories={bundle.categories}
            holdings={holdings}
            closed={closed}
          />
        </TabsContent>
      </Tabs>

      {closed ? null : (
        <Card>
          <CardHeader>
            <CardTitle>Month close</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs text-zinc-600">
            <p>Closing generates carry-forward into the next month and locks this month.</p>
            <LedgerForm action={submitCloseMonthForm}>
              <input type="hidden" name="month" value={month} />
              <SubmitButton variant="outline" size="sm" pendingLabel="Closing…">
                Close month
              </SubmitButton>
            </LedgerForm>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
