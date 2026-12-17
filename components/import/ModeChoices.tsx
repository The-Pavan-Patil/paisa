"use client";

import { useId } from "react";
import { MODE_LABELS, type ModeChoice } from "@/lib/domain/importMessages";

/** Asks how long a choice for a payee holds. */
export function ModeChoices({
  name,
  options,
  value,
  disabled,
  onChange,
}: {
  /** The payment or row this is about, for screen readers. */
  name: string;
  options: ModeChoice[];
  value: ModeChoice;
  disabled: boolean;
  onChange: (mode: ModeChoice) => void;
}) {
  const id = useId();
  return (
    <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-zinc-700" disabled={disabled}>
      <legend className="sr-only">How long to use this for {name}</legend>
      {options.map((option) => (
        <label key={option} htmlFor={`${id}-${option}`} className="flex items-center gap-2">
          <input
            id={`${id}-${option}`}
            type="radio"
            name={id}
            className="size-4"
            checked={value === option}
            // Clicking the one already selected is a choice too. Until then it can follow the payee.
            onClick={() => value === option && onChange(option)}
            onChange={() => onChange(option)}
          />
          {MODE_LABELS[option]}
        </label>
      ))}
    </fieldset>
  );
}
