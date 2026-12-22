import { bankCheckParts, savingsText } from "@/lib/domain/savings";
import { formatMonthLabel } from "@/lib/month";
import type { SavingsMonth } from "@/lib/queries/savings";

const amount = (paise: number) => (
  <span className={`font-semibold tabular-nums ${paise < 0 ? "text-red-700" : "text-zinc-900"}`}>{savingsText(paise)}</span>
);

/**
 * Savings for one month on Monthly Entry: where they stood at its start and end, and the bank check. `first` is
 * the first month that savings are counted in, or null when nothing is uploaded or typed yet.
 */
export function MonthSavings({ savings, first }: { savings: SavingsMonth | undefined; first: string | null }) {
  if (!savings) {
    return (
      <p className="text-xs text-zinc-600">
        {first ? `Savings are counted from ${formatMonthLabel(first)}.` : "Upload a statement to start counting savings."}
      </p>
    );
  }

  return (
    <div className="space-y-1 text-xs text-zinc-600">
      <p>
        {savings.inProgress ? (
          <>Savings available {amount(savings.savingsStartPaise)}</>
        ) : (
          <>
            Savings {amount(savings.savingsStartPaise)} at the start → {amount(savings.savingsEndPaise)} at the end
          </>
        )}
        {savings.startsOn ? null : <span> · Starting balance unknown</span>}
      </p>
      {savings.hasStatement ? (
        <p className="flex flex-wrap gap-x-3 gap-y-0.5">
          <span>Bank:</span>
          {bankCheckParts(savings.bank).map((p) => (
            <span key={p.label} className={p.warn ? "font-medium text-red-700" : undefined}>
              {p.label} <span className="tabular-nums">{p.text}</span>
            </span>
          ))}
        </p>
      ) : (
        <p>No statement for this month</p>
      )}
    </div>
  );
}
