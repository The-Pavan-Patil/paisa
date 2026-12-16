"use client";

import { useActionState, type ReactNode } from "react";
import type { FormResult } from "@/app/actions/ledger";
import { InlineAlert } from "@/components/feedback/inline-alert";

/** A form on the Monthly page. Shows why a save was refused, under its button. */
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
  return (
    <form action={submit} className={className}>
      {children}
      {result.error ? <InlineAlert variant="error">{result.error}</InlineAlert> : null}
    </form>
  );
}
