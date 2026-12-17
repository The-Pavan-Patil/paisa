"use client";

import { useRouter } from "next/navigation";
import { useId, useOptimistic, useTransition } from "react";
import { setAiSorting } from "@/app/actions/profile";
import { showError } from "@/components/feedback/show-toast";
import { AI_SENT_TEXT } from "@/lib/domain/importMessages";

/** `ready` is false when the server has no key for the model. */
export function AiSortingSwitch({ on, ready }: { on: boolean; ready: boolean }) {
  const id = useId();
  const router = useRouter();
  // Shows the new state at once, and the stored one again if saving it fails.
  const [shown, setShown] = useOptimistic(on);
  const [, startTransition] = useTransition();

  const change = (next: boolean) =>
    startTransition(async () => {
      setShown(next);
      const { ok } = await setAiSorting(next).catch(() => ({ ok: false }));
      if (ok) router.refresh();
      else showError(`Could not turn AI sorting ${next ? "on" : "off"}. Check your connection and try again.`);
    });

  return (
    <div className="space-y-1 text-xs">
      <label htmlFor={id} className="flex w-fit items-center gap-2 font-medium">
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="size-4 shrink-0"
          aria-describedby={`${id}-about`}
          checked={shown}
          // Turning it off always works: stored answers sort rows also without a key.
          disabled={!ready && !shown}
          onChange={(e) => change(e.target.checked)}
        />
        Sort new payees with AI
      </label>
      <p id={`${id}-about`} className="text-zinc-600">
        {ready ? AI_SENT_TEXT : "Not set up on this server."}
      </p>
    </div>
  );
}
