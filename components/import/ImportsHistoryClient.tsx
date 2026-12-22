"use client";

import { showError } from "@/components/feedback/show-toast";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ImportReviewDrawer } from "@/components/import/ImportReviewDrawer";
import { batchPeriodText } from "@/lib/domain/importMessages";
import { canDelete, canUndo } from "@/lib/domain/importReview";
import type { Database } from "@/types/database";
import { formatDateTime } from "@/lib/time";

export type ImportBatchRow = Database["public"]["Tables"]["import_batches"]["Row"];

export type ImportBatchListRow = Pick<
  ImportBatchRow,
  | "id"
  | "source_filename"
  | "source_provider"
  | "month"
  | "statement_from"
  | "statement_to"
  | "created_at"
  | "status"
  | "imported_count"
  | "raw_count"
  | "committed_at"
>;

function statusBadge(b: Pick<ImportBatchListRow, "status" | "imported_count">) {
  if (b.status === "committed") return <Badge className="text-[10px]">Committed</Badge>;
  const open = b.status === "reviewing" || b.status === "reviewed";
  const label = !open ? b.status : b.imported_count > 0 ? "Part saved" : "Review";
  return (
    <Badge variant="muted" className="text-[10px]">
      {label}
    </Badge>
  );
}

export function ImportsHistoryClient({ initialBatches }: { initialBatches: ImportBatchListRow[] }) {
  const router = useRouter();
  const [viewId, setViewId] = useState<string | null>(null);

  const { run: undoBatch, pending: undoPending } = useAsyncAction(async (id: string) => {
    if (!confirm("Undo this import? Ledger rows created from this batch will be removed.")) return;
    const res = await fetch(`/api/import/batches/${id}/undo`, { method: "POST" });
    const json = (await res.json()) as { error?: { message?: string } };
    if (!res.ok) {
      showError(json.error?.message ?? "Undo failed");
      return;
    }
    router.refresh();
  });

  const { run: deleteBatch, pending: deletePending } = useAsyncAction(async (id: string, hasSavedRows: boolean) => {
    const message = hasSavedRows
      ? "Delete this import? Ledger rows created from it will be removed and the import will be deleted permanently."
      : "Delete this import batch and all staged transactions? This cannot be undone.";
    if (!confirm(message)) return;
    const res = await fetch(`/api/import/batches/${id}`, { method: "DELETE" });
    const json = (await res.json()) as { error?: { message?: string } };
    if (!res.ok) {
      showError(json.error?.message ?? "Delete failed");
      return;
    }
    if (viewId === id) setViewId(null);
    router.refresh();
  });

  const pending = undoPending || deletePending;
  const now = new Date();

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow className="border-0 hover:bg-transparent">
            <TableHead>File</TableHead>
            <TableHead>Period</TableHead>
            <TableHead>Uploaded</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Imported / Total</TableHead>
            <TableHead className="min-w-[12rem]">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {initialBatches.map((b) => {
            const undoable = canUndo(b, now);
            const deletable = canDelete(b, now);
            return (
              <TableRow key={b.id}>
                <TableCell className="max-w-[14rem] truncate" title={b.source_filename ?? b.source_provider}>
                  {b.source_filename ?? b.source_provider}
                </TableCell>
                <TableCell className="whitespace-nowrap">{batchPeriodText(b)}</TableCell>
                <TableCell className="whitespace-nowrap text-zinc-600">{formatDateTime(b.created_at)}</TableCell>
                <TableCell>{statusBadge(b)}</TableCell>
                <TableCell className="tabular-nums">
                  {b.imported_count} / {b.raw_count}
                </TableCell>
                <TableCell className="whitespace-normal">
                  <div className="flex flex-wrap gap-1">
                    <Button type="button" size="sm" variant="outline" onClick={() => setViewId(b.id)}>
                      View
                    </Button>
                    <Button type="button" size="sm" variant="outline" disabled={!undoable || pending} onClick={() => void undoBatch(b.id)}>
                      Undo
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="text-red-700 hover:text-red-800"
                      disabled={!deletable || pending}
                      title={
                        !deletable
                          ? "Saved imports older than 7 days cannot be deleted while ledger rows remain."
                          : undefined
                      }
                      onClick={() => void deleteBatch(b.id, b.imported_count > 0)}
                    >
                      Delete
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <ImportReviewDrawer
        batchId={viewId}
        open={!!viewId}
        onOpenChange={(o) => {
          if (!o) setViewId(null);
        }}
        onCommitted={() => router.refresh()}
      />
    </>
  );
}
