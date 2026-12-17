"use client";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { ModeChoices } from "@/components/import/ModeChoices";
import { SortFields, type CategoryRow, type SortValue } from "@/components/import/SortFields";
import { Button } from "@/components/ui/button";
import type { HoldingRow } from "@/lib/domain/holdings";
import { alsoChangeText, correctionResultText, type ModeChoice } from "@/lib/domain/importMessages";
import { isUnfinished } from "@/lib/domain/importReview";
import { changesOthers, type CorrectionInput, type SavedPayment, type SavedType } from "@/lib/domain/savedPayments";
import { useAsyncAction } from "@/lib/hooks/use-async-action";

type Others = { ids: string[]; closed: number; allByAi: boolean };
type ErrorBody = { error?: { message?: string } };

/** The form that corrects one saved payment, and offers the payee's others with it. */
export function ChangePayment({
  payment,
  categories,
  holdings,
  onSaved,
  onCancel,
}: {
  payment: SavedPayment;
  categories: CategoryRow[];
  holdings: HoldingRow[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState<SortValue>({
    type: payment.type,
    category: categories.find((c) => c.id === payment.categoryId)?.name ?? null,
    holdingId: payment.holdingId,
  });
  const [pickedMode, setPickedMode] = useState<ModeChoice | null>(null);
  const [others, setOthers] = useState<Others | "loading" | "failed">("loading");
  const [pickedAlso, setPickedAlso] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasMode = payment.mode !== null;
  const mode = pickedMode ?? payment.mode ?? "once";
  const alsoChange = typeof others === "object" && changesOthers(pickedAlso, mode, others);

  useEffect(() => {
    if (!hasMode) return;
    const controller = new AbortController();
    fetch(`/api/saved-payments/${payment.id}`, { signal: controller.signal })
      .then(async (res) => {
        setOthers(res.ok ? ((await res.json()) as { others: Others }).others : "failed");
      })
      .catch(() => {
        if (!controller.signal.aborted) setOthers("failed");
      });
    return () => controller.abort();
  }, [payment.id, hasMode]);

  const change = (next: Partial<SortValue>) => {
    const { type, category, holdingId } = { ...value, ...next };
    setValue({
      type,
      category: type === "expense" ? category : null,
      holdingId: type === "investment_debit" ? holdingId : null,
    });
  };

  const { run: save, pending: saving } = useAsyncAction(async () => {
    const body: CorrectionInput = {
      type: value.type as SavedType,
      categoryId: categories.find((c) => c.name === value.category)?.id ?? null,
      holdingId: value.holdingId,
      remember: mode !== "once",
      mode: pickedMode === "once" ? null : pickedMode,
      otherIds: alsoChange && typeof others === "object" ? others.ids : [],
    };
    setError(null);
    try {
      const res = await fetch(`/api/saved-payments/${payment.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        setError((json as ErrorBody).error?.message ?? "Could not change this payment.");
        return;
      }
      toast.success(correctionResultText(json as Parameters<typeof correctionResultText>[0]));
      onSaved();
    } catch {
      setError("Could not change this payment. Check your connection and try again.");
    }
  });

  const othersText =
    others === "loading"
      ? "Looking for other payments to the same payee…"
      : others === "failed"
        ? "Could not check for other payments to the same payee."
        : alsoChangeText({ open: others.ids.length, closed: others.closed });

  return (
    <form
      className="space-y-3 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <SortFields
        name={payment.name}
        direction="debit"
        value={value}
        categories={categories}
        holdings={holdings}
        disabled={saving}
        onChange={change}
      />

      {hasMode ? (
        <>
          <ModeChoices
            name={payment.name}
            options={["always", "once", "ask"]}
            value={mode}
            disabled={saving}
            onChange={setPickedMode}
          />
          {typeof others === "object" && others.ids.length ? (
            <label htmlFor={`${id}-others`} className="flex w-fit items-start gap-2 text-zinc-700">
              <input
                id={`${id}-others`}
                type="checkbox"
                className="size-4 shrink-0"
                checked={alsoChange}
                disabled={saving}
                onChange={(e) => setPickedAlso(e.target.checked)}
              />
              {othersText}
            </label>
          ) : othersText ? (
            <p className="text-zinc-600">{othersText}</p>
          ) : null}
        </>
      ) : (
        <p className="text-zinc-600">Only this payment changes.</p>
      )}

      {error ? <InlineAlert variant="error">{error}</InlineAlert> : null}

      <div className="flex gap-2">
        {/* Not before the others are known: a save would leave them as they were without a word. */}
        <Button type="submit" size="sm" disabled={saving || (hasMode && others === "loading") || isUnfinished(value)}>
          {saving ? "Saving…" : "Save"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
