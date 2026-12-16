"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { reopenPreviewText } from "@/lib/domain/monthLock";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { formatMonthLabel } from "@/lib/month";

type ReopenResponse = { months?: string[]; error?: { message?: string } };

/** Pick a closed month, read what reopening it does, then confirm. */
export function ReopenMonthPanel({
  closedMonths,
  initialMonth,
}: {
  closedMonths: string[];
  initialMonth?: string;
}) {
  const router = useRouter();
  const [month, setMonth] = useState(initialMonth && closedMonths.includes(initialMonth) ? initialMonth : "");
  const [preview, setPreview] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!month) return;
    let stale = false;
    const load = async () => {
      const res = await fetch(`/api/months/${month}/reopen?preview=1`);
      const json = (await res.json()) as ReopenResponse;
      if (stale) return;
      if (!res.ok) setError(json.error?.message ?? "Could not load the preview");
      else if (!json.months?.length) setError(`${formatMonthLabel(month)} is already open. Reload the page.`);
      else setPreview(json.months);
    };
    load().catch(() => {
      if (!stale) setError("Could not load the preview");
    });
    return () => {
      stale = true;
    };
  }, [month]);

  const { run: reopen, pending } = useAsyncAction(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/months/${month}/reopen`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const json = (await res.json()) as ReopenResponse;
      if (!res.ok) {
        setError(json.error?.message ?? "Could not reopen the month");
        return;
      }
      setMonth("");
      router.refresh();
    } catch {
      setError("Could not reopen the month");
    }
  });

  if (!closedMonths.length) {
    return <p className="text-xs text-zinc-600">No closed months.</p>;
  }

  return (
    <div className="space-y-2 text-xs">
      <div className="space-y-1">
        <Label htmlFor="reopen-month">Closed month</Label>
        <Select value={month} onValueChange={setMonth} disabled={pending}>
          <SelectTrigger id="reopen-month" className="w-56 text-xs">
            <SelectValue placeholder="Choose a month" />
          </SelectTrigger>
          <SelectContent>
            {closedMonths.map((m) => (
              <SelectItem key={m} value={m} className="text-xs">
                {formatMonthLabel(m)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {preview ? <p className="text-zinc-700">{reopenPreviewText(preview)}</p> : null}
      {error ? <InlineAlert variant="error">{error}</InlineAlert> : null}
      <Button type="button" size="sm" variant="outline" disabled={!preview || pending} onClick={() => void reopen()}>
        {pending ? "Reopening…" : "Reopen"}
      </Button>
    </div>
  );
}
