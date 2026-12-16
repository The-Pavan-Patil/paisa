"use client";

import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { InlineAlert } from "@/components/feedback/inline-alert";
import { FundSearch } from "@/components/portfolio/FundSearch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { HOLDING_TYPE_LABELS, holdingInput, holdingInputSchema, type HoldingRow } from "@/lib/domain/holdings";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import type { GoldPurity, HoldingType } from "@/types/database";

/** What is typed, as typed. Fields of another type keep their text while the owner switches between types. */
type Draft = {
  type: HoldingType;
  name: string;
  /** The owner typed the name here, so picking a fund does not replace it. */
  named: boolean;
  schemeCode: string;
  /** The fund's own name, once it was picked here. */
  fund: string;
  sipAmount: string;
  sipDay: string;
  units: string;
  grams: string;
  purity: GoldPurity;
  invested: string;
  asOf: string;
  principal: string;
  rate: string;
  start: string;
  maturity: string;
  paidOut: boolean;
};

const EMPTY: Draft = {
  type: "fund", name: "", named: false, schemeCode: "", fund: "", sipAmount: "", sipDay: "", units: "", grams: "", purity: "24K",
  invested: "", asOf: "", principal: "", rate: "", start: "", maturity: "", paidOut: false,
};

const text = (value: number | string | null | undefined) => (value === null || value === undefined ? "" : String(value));
const numberOrNull = (value: string) => (value.trim() === "" ? null : Number(value));
const dateOrNull = (value: string) => value || null;

function draftOf(h: HoldingRow): Draft {
  const input = holdingInput(h);
  const base = { ...EMPTY, type: input.type, name: input.name };
  if (input.type === "fd") {
    return {
      ...base,
      principal: text(input.principal),
      rate: text(input.ratePercent),
      start: input.startDate,
      maturity: input.maturityDate,
      paidOut: input.interestPaidOut,
    };
  }
  const opening = { ...base, invested: text(input.openingInvested), asOf: text(input.openingAsOf) };
  if (input.type === "fund") {
    const { schemeCode, sipAmount, sipDay, openingUnits } = input;
    return { ...opening, schemeCode, sipAmount: text(sipAmount), sipDay: text(sipDay), units: text(openingUnits) };
  }
  return input.type === "gold" ? { ...opening, purity: input.purity, grams: text(input.openingGrams) } : opening;
}

function inputOf(d: Draft): unknown {
  const opening = { openingInvested: numberOrNull(d.invested), openingAsOf: dateOrNull(d.asOf) };
  switch (d.type) {
    case "fund":
      return {
        type: d.type,
        name: d.name,
        schemeCode: d.schemeCode,
        sipAmount: numberOrNull(d.sipAmount),
        sipDay: numberOrNull(d.sipDay),
        openingUnits: numberOrNull(d.units),
        ...opening,
      };
    case "fd":
      return {
        type: d.type,
        name: d.name,
        principal: numberOrNull(d.principal),
        ratePercent: numberOrNull(d.rate),
        startDate: d.start,
        maturityDate: d.maturity,
        interestPaidOut: d.paidOut,
      };
    case "gold":
      return { type: d.type, name: d.name, purity: d.purity, openingGrams: numberOrNull(d.grams), ...opening };
    case "other":
      return { type: d.type, name: d.name, ...opening };
  }
}

const SELECT = "h-9 w-full rounded-md border border-zinc-200 bg-white px-3 text-sm shadow-sm disabled:opacity-50";

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor} className="text-xs">
        {label}
      </Label>
      {children}
    </div>
  );
}

/** Adds a holding, or edits `holding`. What was typed stays when a save is refused. */
export function HoldingForm({
  holding,
  onSaved,
  onCancel,
}: {
  holding?: HoldingRow;
  onSaved: (holding: HoldingRow) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Draft>(holding ? draftOf(holding) : EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [changingFund, setChangingFund] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));

  const { run: save, pending } = useAsyncAction(async () => {
    const parsed = holdingInputSchema.safeParse(inputOf(draft));
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check what you entered.");
      return;
    }
    setError(null);
    try {
      const res = await fetch(holding ? `/api/holdings/${holding.id}` : "/api/holdings", {
        method: holding ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const json = (await res.json()) as { holding?: HoldingRow; error?: { message?: string } };
      if (!res.ok || !json.holding) {
        setError(json.error?.message ?? "Could not save this holding");
        return;
      }
      onSaved(json.holding);
    } catch {
      setError("Could not save this holding. Check your connection and try again.");
    }
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    void save();
  };

  /** An amount, a count or a date, typed straight into the draft. */
  const field = (key: KeysOfText, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <Field label={label} htmlFor={`${id}-${key}`}>
      <Input
        id={`${id}-${key}`}
        type="number"
        inputMode="decimal"
        step="any"
        min="0"
        value={draft[key]}
        disabled={pending}
        onChange={(e) => set({ [key]: e.target.value })}
        {...props}
      />
    </Field>
  );
  const date = { type: "date", inputMode: undefined, step: undefined, min: undefined } as const;

  return (
    <form onSubmit={submit} noValidate className="space-y-4 text-xs">
      <Field label="Type" htmlFor={`${id}-type`}>
        <select
          id={`${id}-type`}
          className={SELECT}
          value={draft.type}
          disabled={pending || holding !== undefined}
          onChange={(e) => set({ type: e.target.value as HoldingType })}
        >
          {Object.entries(HOLDING_TYPE_LABELS).map(([type, label]) => (
            <option key={type} value={type}>
              {label}
            </option>
          ))}
        </select>
      </Field>

      {draft.type === "fund" ? (
        draft.schemeCode ? (
          <div className="flex items-start justify-between gap-2 rounded-md border border-zinc-200 p-2">
            <div className="min-w-0">
              {draft.fund ? <div className="text-zinc-900">{draft.fund}</div> : null}
              <div className="text-zinc-600">Fund code {draft.schemeCode}</div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setChangingFund(true);
                set({ schemeCode: "", fund: "" });
              }}
            >
              Change fund
            </Button>
          </div>
        ) : (
          <Field label="Fund" htmlFor={`${id}-fund`}>
            <FundSearch
              id={`${id}-fund`}
              autoFocus={changingFund}
              disabled={pending}
              onPick={({ schemeCode, name }) => {
                set({ schemeCode, fund: name, name: draft.named && draft.name.trim() ? draft.name : name });
                nameInput.current?.focus();
              }}
            />
          </Field>
        )
      ) : null}

      <Field label="Name" htmlFor={`${id}-name`}>
        <Input
          ref={nameInput}
          id={`${id}-name`}
          value={draft.name}
          disabled={pending}
          placeholder={{ fund: "As you want to see it", fd: "HDFC FD", gold: "Gold coins", other: "PPF" }[draft.type]}
          onChange={(e) => set({ name: e.target.value, named: true })}
        />
      </Field>

      {draft.type === "fund" ? (
        <fieldset className="space-y-2">
          <legend className="text-xs text-zinc-600">SIP. Leave both blank if there is none.</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {field("sipAmount", "SIP amount (INR)")}
            {field("sipDay", "Day of the month", { inputMode: "numeric", step: 1, min: 1, max: 31 })}
          </div>
        </fieldset>
      ) : null}

      {draft.type === "fd" ? (
        <div className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            {field("principal", "Principal (INR)")}
            {field("rate", "Yearly rate (%)")}
            {field("start", "Start date", date)}
            {field("maturity", "Maturity date", date)}
          </div>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.paidOut}
              disabled={pending}
              onChange={(e) => set({ paidOut: e.target.checked })}
            />
            Interest is paid out to my account
          </label>
        </div>
      ) : null}

      {draft.type === "gold" ? (
        <Field label="Purity" htmlFor={`${id}-purity`}>
          <select
            id={`${id}-purity`}
            className={SELECT}
            value={draft.purity}
            disabled={pending}
            onChange={(e) => set({ purity: e.target.value as GoldPurity })}
          >
            <option value="24K">24K</option>
            <option value="22K">22K</option>
            <option value="18K">18K</option>
          </select>
        </Field>
      ) : null}

      {draft.type !== "fd" ? (
        <fieldset className="space-y-2">
          <legend className="text-xs text-zinc-600">
            What you already own. Leave blank to start from your statements.
            Leave out anything Portfolio lists under “Not linked to a holding”, or it is counted twice.
          </legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {draft.type === "fund" ? field("units", "Units") : null}
            {draft.type === "gold" ? field("grams", "Grams") : null}
            {field("invested", "Amount invested (INR)")}
            {field("asOf", "As of", date)}
          </div>
        </fieldset>
      ) : null}

      {error ? <InlineAlert variant="error">{error}</InlineAlert> : null}

      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : holding ? "Save" : "Add holding"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

type KeysOfText = Exclude<keyof Draft, "type" | "named" | "purity" | "paidOut">;
