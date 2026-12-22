"use client";

import { useActionState, type ReactNode } from "react";
import type { SettingsResult } from "@/app/actions/profile";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { useKeepTypedValues } from "@/components/forms/useKeepTypedValues";

/** A form on Settings. Says "Saved", or why the save was refused, under its button. A refused save keeps what was typed. */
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
  const { formRef, onSubmit } = useKeepTypedValues(result, result?.ok === false);
  return (
    <form ref={formRef} action={submit} onSubmit={onSubmit} className={className}>
      {children}
      <div aria-live="polite">
        {result?.ok === true ? <p className="text-emerald-700">Saved</p> : null}
        {result?.ok === false ? <InlineAlert variant="error">{result.message}</InlineAlert> : null}
      </div>
    </form>
  );
}
