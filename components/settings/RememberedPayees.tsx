"use client";

import { useRouter } from "next/navigation";
import { showError } from "@/components/feedback/show-toast";
import { Button } from "@/components/ui/button";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import type { RememberedPayee } from "@/lib/queries/payeeChoices";

export function RememberedPayees({ payees }: { payees: RememberedPayee[] }) {
  const router = useRouter();

  const { run: remove, pending } = useAsyncAction(async (id: string) => {
    try {
      const res = await fetch(`/api/payee-choices/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const json = (await res.json()) as { error?: { message?: string } };
        showError(json.error?.message ?? "Could not remove this payee");
        return;
      }
      router.refresh();
    } catch {
      showError("Could not remove this payee. Check your connection and try again.");
    }
  });

  if (!payees.length) {
    return <p className="text-xs text-zinc-600">None yet. Paisa remembers a payee when you sort one of their rows.</p>;
  }

  return (
    <div className="space-y-2 text-xs">
      <p className="text-zinc-600">
        New rows from these payees are sorted the same way. Removing one changes nothing you have saved.
      </p>
      <ul className="divide-y divide-zinc-100 rounded-md border border-zinc-200">
        {payees.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-2 p-2">
            <div className="min-w-0">
              <div className="break-words font-medium">{p.label}</div>
              <div className="text-zinc-600">
                {p.direction === "credit" ? "Money in" : "Money out"}: {p.sortedAs}
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Remove ${p.label}, ${p.direction === "credit" ? "money in" : "money out"}`}
              disabled={pending}
              onClick={() => void remove(p.id)}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
