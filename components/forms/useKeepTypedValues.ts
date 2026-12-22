"use client";

import { useLayoutEffect, useRef, type FormEvent } from "react";

/**
 * React clears a form's fields after every submit. When the save was refused, this puts back what was typed, so the
 * owner fixes one field instead of typing them all again.
 *
 * Put `onSubmit` and `formRef` on the `<form>`, and pass the action's last result as `result`, with `refused` true
 * when that result says the save was refused. The action itself stays the form's `action`, so the form still works
 * before the page has loaded its scripts.
 */
export function useKeepTypedValues(result: unknown, refused: boolean) {
  const formRef = useRef<HTMLFormElement>(null);
  const sent = useRef<FormData | null>(null);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    sent.current = new FormData(event.currentTarget);
  };

  // The reset runs while the result is committed, before layout effects.
  useLayoutEffect(() => {
    const form = formRef.current;
    const values = sent.current;
    sent.current = null;
    if (!refused || !form || !values) return;
    for (const element of Array.from(form.elements)) {
      if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) continue;
      const value = element.name ? values.get(element.name) : null;
      if (typeof value === "string" && element.type !== "hidden") element.value = value;
    }
    // `refused` only changes together with `result`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  return { formRef, onSubmit };
}
