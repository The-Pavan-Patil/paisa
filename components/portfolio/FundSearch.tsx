"use client";

import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type Fund = { schemeCode: string; name: string };
type Result = { funds: Fund[]; more: boolean; error: string | null };

const MIN_LENGTH = 3;

/** Find a fund by name. Arrow keys move through the list, Enter picks, Escape closes it. */
export function FundSearch({
  id,
  disabled,
  autoFocus,
  onPick,
}: {
  id: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onPick: (fund: Fund) => void;
}) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    setResult(null);
    setActive(0);
    const q = query.trim();
    if (q.length < MIN_LENGTH) return;
    const stale = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/funds/search?q=${encodeURIComponent(q)}`, { signal: stale.signal });
        const json = (await res.json()) as Partial<Result> & { error?: { message?: string } };
        if (stale.signal.aborted) return;
        setResult({
          funds: json.funds ?? [],
          more: json.more === true,
          error: res.ok ? null : (json.error?.message ?? "Fund search failed"),
        });
      } catch {
        if (!stale.signal.aborted) setResult({ funds: [], more: false, error: "Fund search failed. Check your connection." });
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      stale.abort();
    };
  }, [query]);

  const funds = result?.funds ?? [];
  const open = funds.length > 0;

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault(); // never saves the form from here
      const fund = funds[active];
      if (fund) onPick(fund);
    } else if (open && e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % funds.length);
    } else if (open && e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i - 1 + funds.length) % funds.length);
    } else if (open && e.key === "Escape") {
      setResult(null);
    }
  };

  const typed = query.trim().length;
  const status =
    result?.error ??
    (typed === 0
      ? null
      : typed < MIN_LENGTH
        ? "Type at least 3 letters."
        : !result
          ? null
          : !open
            ? "No fund has this name."
            : result.more
              ? "Only the first 50 are listed. Type more of the name."
              : null);

  return (
    <div className="space-y-1">
      <Input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        autoComplete="off"
        autoFocus={autoFocus}
        placeholder="Search by name"
        value={query}
        disabled={disabled}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Funds"
        className={cn("max-h-56 overflow-y-auto rounded-md border border-zinc-200 bg-white p-1", !open && "hidden")}
      >
        {funds.map((fund, i) => (
          <li
            key={fund.schemeCode}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            className={cn("cursor-default rounded-sm px-2 py-1.5 text-xs", i === active && "bg-zinc-100")}
            onMouseMove={() => setActive(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(fund)}
          >
            {fund.name}
          </li>
        ))}
      </ul>
      <p role="status" className="text-xs text-zinc-600">
        {status}
      </p>
    </div>
  );
}
