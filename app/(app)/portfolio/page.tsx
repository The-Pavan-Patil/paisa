import { getSessionUser, getSupabaseServer } from "@/lib/auth/session";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SubmitButton } from "@/components/ui/submit-button";
import { HoldingsCard } from "@/components/portfolio/HoldingsCard";
import { refreshPortfolioPrices } from "@/app/actions/portfolio";
import { portfolioTotals } from "@/lib/domain/holdings";
import { loadHoldings } from "@/lib/queries/holdings";
import type { Database } from "@/types/database";

type InvRow = Pick<
  Database["public"]["Tables"]["investment_entries"]["Row"],
  "id" | "kind" | "amount_paise" | "current_value_paise" | "account_source" | "source" | "created_at"
>;
type PriceSnap = Pick<Database["public"]["Tables"]["price_snapshots"]["Row"], "as_of" | "provider">;

function formatInrFromPaise(paise: number) {
  return (paise / 100).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
}

export default async function PortfolioPage() {
  const user = await getSessionUser();
  if (!user) {
    return null;
  }
  const supabase = await getSupabaseServer();

  const [holdings, { data: rows, error }] = await Promise.all([
    loadHoldings(supabase, user.id),
    supabase
      .from("investment_entries")
      .select("id, kind, amount_paise, current_value_paise, account_source, source, created_at")
      .eq("user_id", user.id)
      .is("holding_id", null)
      .order("created_at", { ascending: false }),
  ]);
  if (error) throw new Error(error.message);

  const unlinked = (rows ?? []) as InvRow[];
  const { principalPaise, currentPaise } = portfolioTotals(holdings, unlinked);

  const { data: latestPriceRaw } = await supabase
    .from("price_snapshots")
    .select("as_of, provider")
    .eq("user_id", user.id)
    .order("as_of", { ascending: false })
    .limit(1)
    .maybeSingle();

  const latestPrice = latestPriceRaw as PriceSnap | null;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Portfolio</h1>
        <p className="text-xs text-zinc-600">Principal vs current valuation (where available)</p>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-zinc-600">Principal</CardTitle>
          </CardHeader>
          <CardContent className="text-sm font-semibold">{formatInrFromPaise(principalPaise)}</CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-zinc-600">Current value</CardTitle>
          </CardHeader>
          <CardContent className="text-sm font-semibold">{formatInrFromPaise(currentPaise)}</CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-zinc-600">Last price refresh</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-zinc-700">
            {latestPrice?.as_of ? new Date(latestPrice.as_of).toLocaleString() : "—"}
            {latestPrice?.provider ? <div className="text-xs text-zinc-500">{latestPrice.provider}</div> : null}
          </CardContent>
        </Card>
      </div>

      <form action={refreshPortfolioPrices}>
        <SubmitButton size="sm" variant="outline" pendingLabel="Refreshing…">
          Refresh prices
        </SubmitButton>
      </form>

      <HoldingsCard holdings={holdings} />

      {unlinked.length ? (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Not linked to a holding</h2>
          <Table>
            <TableHeader>
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead>Kind</TableHead>
                <TableHead>Principal</TableHead>
                <TableHead>Current</TableHead>
                <TableHead>Account</TableHead>
                <TableHead>Source</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {unlinked.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Badge variant="muted">{r.kind}</Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">{formatInrFromPaise(r.amount_paise)}</TableCell>
                  <TableCell className="tabular-nums">{formatInrFromPaise(r.current_value_paise ?? r.amount_paise)}</TableCell>
                  <TableCell className="max-w-[12rem] truncate">{r.account_source ?? "—"}</TableCell>
                  <TableCell>{r.source}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
    </div>
  );
}
