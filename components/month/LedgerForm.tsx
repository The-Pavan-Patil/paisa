"use client";

import { useActionState, useLayoutEffect, useRef, type ReactNode } from "react";
import type { FormResult } from "@/app/actions/ledger";
import { InlineAlert } from "@/components/feedback/inline-alert";

/**
 * A form on the Monthly page. Shows why a save was refused, under its button.
 * React clears the fields after every submit; when the save was refused they are put back, so the owner fixes one
 * field instead of typing them all again.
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
  const formRef = useRef<HTMLFormElement>(null);
  const sent = useRef<FormData | null>(null);
  const [result, submit] = useActionState(async (previous: FormResult, formData: FormData) => {
    sent.current = formData;
    return action(previous, formData);
  }, { error: null });

  // The reset runs while the result is committed, before layout effects.
  useLayoutEffect(() => {
    const form = formRef.current;
    const values = sent.current;
    sent.current = null;
    if (!result.error || !form || !values) return;
    for (const element of Array.from(form.elements)) {
      if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) continue;
      const value = element.name ? values.get(element.name) : null;
      if (typeof value === "string" && element.type !== "hidden") element.value = value;
    }
  }, [result]);

  return (
    <form ref={formRef} action={submit} className={className}>
      {children}
      {result.error ? <InlineAlert variant="error">{result.error}</InlineAlert> : null}
    </form>
  );
}
