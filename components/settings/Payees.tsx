"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { showError } from "@/components/feedback/show-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MODE_LABELS } from "@/lib/domain/importMessages";
import { useKeepPlace } from "@/lib/hooks/use-keep-place";
import type { Payee } from "@/lib/queries/payees";
import type { PayeeMode } from "@/types/database";

const PAYEE_MODES: { mode: PayeeMode; label: string }[] = [
  { mode: "always", label: "Always" },
  { mode: "ask", label: MODE_LABELS.ask },
];

/** Whether it worked. If not, it says why. */
async function send(method: "PATCH" | "DELETE", body: object, failed: string): Promise<boolean> {
  try {
    const res = await fetch("/api/payees", {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return true;
    const json = (await res.json()) as { error?: { message?: string } };
    showError(json.error?.message ?? failed);
  } catch {
    showError(`${failed} Check your connection and try again.`);
  }
  return false;
}

/** Every payee Paisa knows how to sort. Each can be applied always, asked about each time, or removed. */
export function Payees({ payees }: { payees: Payee[] }) {
  const { listRef, keepPlace } = useKeepPlace<HTMLDivElement>(payees);

  return (
    <div ref={listRef} tabIndex={-1} className="space-y-2 text-xs focus:outline-none">
      {payees.length ? (
        <>
          <p className="text-zinc-600">
            &ldquo;Always&rdquo; sorts new payments the same way. &ldquo;Ask each time&rdquo; fills in your last choice
            and waits for you. Removing a payee changes nothing you have saved, and AI is not asked about it again.
          </p>
          <ul className="divide-y divide-zinc-100 rounded-md border border-zinc-200">
            {payees.map((p, i) => (
              <PayeeRow key={`${p.direction} ${p.payeeKey}`} payee={p} onRemoved={() => keepPlace(i)} />
            ))}
          </ul>
        </>
      ) : (
        <p className="text-zinc-600">None yet. Paisa remembers a payee when you sort one of their rows.</p>
      )}
    </div>
  );
}

function PayeeRow({ payee, onRemoved }: { payee: Payee; onRemoved: () => void }) {
  const router = useRouter();
  // Shows the new mode at once, and the stored one again if saving it fails.
  const [mode, showMode] = useOptimistic(payee.mode);
  const [pending, startTransition] = useTransition();

  const { direction, payeeKey } = payee;
  const money = direction === "credit" ? "Money in" : "Money out";
  const name = `${payee.label}, ${money.toLowerCase()}`;

  const change = (next: PayeeMode) =>
    startTransition(async () => {
      showMode(next);
      if (await send("PATCH", { direction, payeeKey, mode: next }, "Could not change this payee.")) router.refresh();
    });
  const remove = () =>
    startTransition(async () => {
      if (!(await send("DELETE", { direction, payeeKey }, "Could not remove this payee."))) return;
      onRemoved();
      router.refresh();
    });

  // A disabled control loses the keyboard focus, so a busy row only ignores its controls.
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 p-2" aria-busy={pending}>
      <div className="min-w-0 flex-1 basis-48">
        <div className="break-words font-medium">{payee.label}</div>
        <div className="flex flex-wrap items-center gap-x-2 text-zinc-600">
          <span>
            {money}: {payee.sortedAs}
          </span>
          {payee.byAi ? (
            <Badge variant="muted" className="px-1.5 py-0 text-[10px]" title="Sorted by AI">
              AI
            </Badge>
          ) : null}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Select value={mode} onValueChange={(next) => (pending ? undefined : change(next as PayeeMode))}>
          <SelectTrigger className="h-8 w-36 text-xs" aria-label={`Sort ${name}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAYEE_MODES.map((m) => (
              <SelectItem key={m.mode} value={m.mode} className="text-xs">
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-place
          aria-label={`Remove ${name}`}
          aria-disabled={pending}
          className="aria-disabled:opacity-50"
          onClick={() => (pending ? undefined : remove())}
        >
          Remove
        </Button>
      </div>
    </li>
  );
}
