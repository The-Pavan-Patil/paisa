"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { rowsText, statementCheckText, uploadSummaryText, type UploadResult } from "@/lib/domain/importMessages";
import { MAX_UPLOAD_BYTES, TOO_BIG_MESSAGE, uploadFailureMessage } from "@/lib/domain/uploadLimit";
import { cn } from "@/lib/utils";

export function StatementUpload({
  onReview,
  disabled,
}: {
  /** Opens the review sheet of an upload: this one when it has new rows, or an earlier one on request. */
  onReview: (batchId: string) => void;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);

  const pickFile = useCallback((f: File | null) => {
    setFile(f);
    setError(null);
    setResult(null);
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDrag(false);
      const f = e.dataTransfer.files?.[0];
      if (f) pickFile(f);
    },
    [pickFile],
  );

  const { run: upload, pending: loading } = useAsyncAction(async () => {
    if (!file) {
      setError("Choose a file");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(TOO_BIG_MESSAGE);
      return;
    }
    setError(null);
    setResult(null);
    const fd = new FormData();
    fd.set("file", file);
    let res: Response;
    try {
      res = await fetch("/api/import/upload", { method: "POST", body: fd });
    } catch {
      setError("Upload failed. Check your connection and try again.");
      return;
    }
    // A proxy in front of the app (a 413 above all) answers with a page, not JSON.
    const json = (await res.json().catch(() => null)) as (UploadResult & { error?: { message?: string } }) | null;
    if (!json) {
      setError(uploadFailureMessage(res.status));
      return;
    }
    if (!res.ok) {
      setError(json.error?.message ?? uploadFailureMessage(res.status));
      return;
    }
    setResult(json);
    router.refresh();
    if (json.new > 0) onReview(json.batchId);
  });

  const checkText = result ? statementCheckText(result.check) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Bank statement</CardTitle>
        <CardDescription className="text-xs">
          HDFC XLS, XLSX, or CSV. Upload part of a month now and the full month later: rows already in Paisa are not
          added again.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        <div
          className={cn(
            "flex min-h-[120px] cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-zinc-300 bg-zinc-50 p-4 text-center text-zinc-600 transition",
            drag && "border-zinc-500 bg-zinc-100",
          )}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={onDrop}
          onClick={() => document.getElementById("stmt-file")?.click()}
        >
          <p>{file ? file.name : "Drop file here or click to browse"}</p>
          <p className="mt-1 text-xs text-zinc-500">.xls · .xlsx · .csv</p>
          <input
            id="stmt-file"
            type="file"
            aria-label="Bank statement file"
            accept=".xls,.xlsx,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            className="hidden"
            onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
          />
        </div>

        {error ? <InlineAlert variant="error">{error}</InlineAlert> : null}

        {result ? <p className="text-zinc-700">{uploadSummaryText(result)}</p> : null}
        {checkText ? <InlineAlert variant="warning">{checkText}</InlineAlert> : null}
        {result?.waiting.map((w) => (
          <div key={w.batchId} className="flex flex-wrap items-center justify-between gap-2 text-zinc-700">
            <span>
              {rowsText(w.rows)} from an earlier upload still {w.rows === 1 ? "needs" : "need"} review.
            </span>
            <Button type="button" size="sm" variant="outline" onClick={() => onReview(w.batchId)}>
              Review them
            </Button>
          </div>
        ))}

        <Button type="button" size="sm" onClick={() => void upload()} disabled={disabled || loading || !file}>
          {loading ? "Reading…" : "Upload"}
        </Button>
      </CardContent>
    </Card>
  );
}
