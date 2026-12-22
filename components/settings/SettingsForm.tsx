"use client";

import { useActionState, type ReactNode } from "react";
import type { SettingsResult } from "@/app/actions/profile";
import { InlineAlert } from "@/components/feedback/inline-alert";

/** A form on Settings. Says "Saved", or why the save was refused, under its button. */
export function SettingsForm({
  action,
  className,
  children,
}: {
  action: (previous: SettingsResult | null, formData: FormData) => Promise<SettingsResult>;
  className?: string;
  children: ReactNode;
}) {
  const [result, submit] = useActionState(action, null as SettingsResult | null);
  return (
    <form action={submit} className={className}>
      {children}
      <div aria-live="polite">
        {result?.ok === true ? <p className="text-emerald-700">Saved</p> : null}
        {result?.ok === false ? <InlineAlert variant="error">{result.message}</InlineAlert> : null}
      </div>
    </form>
  );
}
