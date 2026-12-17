"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { showError } from "@/components/feedback/show-toast";
import { HoldingSheet } from "@/components/portfolio/HoldingSheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { HOLDING_TYPE_LABELS, sipText } from "@/lib/domain/holdings";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { formatPaise } from "@/lib/money";
import type { HoldingWithTotal } from "@/lib/queries/holdings";

export function HoldingsCard({ holdings }: { holdings: HoldingWithTotal[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<HoldingWithTotal | "new" | null>(null);

  const { run: remove, pending } = useAsyncAction(async (h: HoldingWithTotal) => {
    if (!confirm(`Delete ${h.name}? Payees remembered for it are forgotten too.`)) return;
    try {
      const res = await fetch(`/api/holdings/${h.id}`, { method: "DELETE" });
      if (!res.ok) {
        const json = (await res.json()) as { error?: { message?: string } };
        showError(json.error?.message ?? "Could not delete this holding");
        return;
      }
      router.refresh();
    } catch {
      showError("Could not delete this holding. Check your connection and try again.");
    }
  });

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Holdings</h2>
        <Button type="button" size="sm" onClick={() => setEditing("new")}>
          Add
        </Button>
      </div>

      {holdings.length ? (
        <Table>
          <TableHeader>
            <TableRow className="border-0 hover:bg-transparent">
              <TableHead>Name</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>SIP</TableHead>
              <TableHead>Invested</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {holdings.map((h) => (
              <TableRow key={h.id}>
                <TableCell className="max-w-[16rem] whitespace-normal">{h.name}</TableCell>
                <TableCell>
                  <Badge variant="muted">{HOLDING_TYPE_LABELS[h.type]}</Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap">{sipText(h) ?? "—"}</TableCell>
                <TableCell className="tabular-nums">{formatPaise(h.investedPaise)}</TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Edit ${h.name}`}
                      onClick={() => setEditing(h)}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="text-red-700 hover:text-red-800"
                      aria-label={`Delete ${h.name}`}
                      disabled={pending}
                      onClick={() => void remove(h)}
                    >
                      Delete
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-xs text-zinc-600">
          No holdings yet. Add your SIPs, funds, FDs and gold, so your statements can be matched to them.
        </p>
      )}

      <HoldingSheet
        key={editing === null ? "closed" : editing === "new" ? "new" : editing.id}
        open={editing !== null}
        holding={editing === null || editing === "new" ? undefined : editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          router.refresh();
        }}
      />
    </section>
  );
}
