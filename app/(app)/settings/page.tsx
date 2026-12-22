import { getSessionUser, getSupabaseServer } from "@/lib/auth/session";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { updateDefaultSalaryTemplate, updateEmployerName, updateUserName } from "@/app/actions/profile";
import { ReopenMonthPanel } from "@/components/month/ReopenMonthPanel";
import { SettingsForm } from "@/components/settings/SettingsForm";
import { AiSortingSwitch } from "@/components/settings/AiSortingSwitch";
import { Payees } from "@/components/settings/Payees";
import { loadClosedMonths } from "@/lib/domain/monthLock";
import { aiReady } from "@/lib/integrations/openrouter";
import { loadPayees } from "@/lib/queries/payees";
import { monthKeyFromDate } from "@/lib/month";
import Link from "next/link";
import type { Database } from "@/types/database";

type ProfileRow = Pick<
  Database["public"]["Tables"]["profiles"]["Row"],
  "id" | "email" | "full_name" | "employer_name" | "default_salary_paise" | "ai_sorting"
>;

export default async function SettingsPage() {
  const user = await getSessionUser();
  if (!user) {
    return null;
  }
  const supabase = await getSupabaseServer();

  const [{ data: profileRaw }, closedMonths, payees] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, full_name, employer_name, default_salary_paise, ai_sorting")
      .eq("id", user.id)
      .maybeSingle(),
    loadClosedMonths(supabase, user.id),
    loadPayees(supabase, user.id),
  ]);
  const profile = profileRaw as ProfileRow | null;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">Settings</h1>
        <p className="text-xs text-zinc-600">Auth, defaults, exports, and month controls</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <div className="text-zinc-700">Email: {profile?.email ?? user.email}</div>
          <form action={updateUserName} className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor="user_name">User name</Label>
              <Input
                id="user_name"
                name="user_name"
                placeholder="How you appear in the app"
                defaultValue={profile?.full_name ?? ""}
                aria-describedby="user_name_about"
              />
              <p id="user_name_about" className="text-zinc-500">
                Use your full name, as the bank has it. Paisa then knows transfers between your own accounts, and never
                sends your name to AI.
              </p>
            </div>
            <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">
              Save user name
            </SubmitButton>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Employer (import matching)</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingsForm action={updateEmployerName} className="space-y-2 text-xs">
            <div className="space-y-1">
              <Label htmlFor="employer">Employer name as it appears in bank narration</Label>
              <Input
                id="employer"
                name="employer_name"
                placeholder="e.g. ACME CORP"
                defaultValue={profile?.employer_name ?? ""}
              />
            </div>
            <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">
              Save employer
            </SubmitButton>
            <p className="text-xs text-zinc-500">Used to classify NEFT / IMPS / UPI credits as salary when the text matches.</p>
          </SettingsForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Payees</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <AiSortingSwitch on={profile?.ai_sorting ?? false} ready={aiReady()} />
          <Payees payees={payees} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Salary defaults</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingsForm action={updateDefaultSalaryTemplate} className="space-y-2 text-xs">
            <div className="space-y-1">
              <Label htmlFor="rupees">Default monthly salary (INR)</Label>
              <Input
                id="rupees"
                name="rupees"
                type="number"
                step="0.01"
                min="0.01"
                max="1000000000"
                defaultValue={profile?.default_salary_paise ? profile.default_salary_paise / 100 : undefined}
              />
            </div>
            <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">
              Save template
            </SubmitButton>
            <p className="text-xs text-zinc-500">
              Prefill for future months can be wired to Monthly Entry. Leave it empty to clear it.
            </p>
          </SettingsForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Exports</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          <Link className="underline" href={`/api/export?kind=year&year=${new Date().getUTCFullYear()}`}>
            Download year CSV
          </Link>
          <div>
            <Link className="underline" href={`/api/export?kind=month&month=${monthKeyFromDate(new Date())}`}>
              Download month summary CSV
            </Link>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Audit trail</CardTitle>
        </CardHeader>
        <CardContent className="text-xs">
          <Link className="underline" href="/api/audit" target="_blank" rel="noreferrer">
            Open JSON audit feed
          </Link>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Reopen a month</CardTitle>
        </CardHeader>
        <CardContent>
          <ReopenMonthPanel closedMonths={closedMonths} />
        </CardContent>
      </Card>
    </div>
  );
}
