"use client";

import { useActionState, type ReactNode } from "react";
import type { FormResult } from "@/app/actions/ledger";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { useKeepTypedValues } from "@/components/forms/useKeepTypedValues";

/**
 * A form on the Monthly page. Shows why a save was refused, under its button.
 * When the save was refused the fields keep what was typed. The server action is the form's own action, not wrapped
 * in a closure, so the form also works before hydration and without JavaScript.
 */
export function LedgerForm({
  action,
  className,
  children,
}: {
  action: (previous: FormResult, formData: FormData) => Promise<FormResult>;
  className?: string;
  children: ReactNode;
}) {
  const [result, submit] = useActionState(action, { error: null });
  const { formRef, onSubmit } = useKeepTypedValues(result, Boolean(result.error));

  return (
    <form ref={formRef} action={submit} onSubmit={onSubmit} className={className}>
      {children}
      {result.error ? <InlineAlert variant="error">{result.error}</InlineAlert> : null}
    </form>
  );
}
