"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import type { CategoryRow } from "@/components/import/SortFields";
import { ChangePayment } from "@/components/month/ChangePayment";
import type { HoldingRow } from "@/lib/domain/holdings";
import { sortedAsText } from "@/lib/domain/importMessages";
import type { SavedPayment } from "@/lib/domain/savedPayments";
import { formatPaise } from "@/lib/money";
import { formatDay } from "@/lib/month";

type Choices = { categories: CategoryRow[]; holdings: HoldingRow[] };

/** The month's payments from statements, also those left out, with how each is sorted. */
export function StatementPayments({
  payments,
  categories,
  holdings,
  closed,
}: Choices & { payments: SavedPayment[]; closed: boolean }) {
  if (!payments.length) {
    return (
      <p className="text-xs text-zinc-600">
        No payments from a statement in this month.{" "}
        <Link className="underline" href="/imports">
          Go to Imports
        </Link>
      </p>
    );
  }
  return (
    <ul className="divide-y divide-zinc-100 rounded-md border border-zinc-200">
      {payments.map((p) => (
        <PaymentRow key={p.id} payment={p} categories={categories} holdings={holdings} closed={closed} />
      ))}
    </ul>
  );
}

function PaymentRow({
  payment,
  categories,
  holdings,
  closed,
}: Choices & { payment: SavedPayment; closed: boolean }) {
  const router = useRouter();
  const formId = useId();
  const changeButton = useRef<HTMLButtonElement>(null);
  const [changing, setChanging] = useState(false);

  const detail =
    categories.find((c) => c.id === payment.categoryId)?.name ??
    holdings.find((h) => h.id === payment.holdingId)?.name;
  const close = () => {
    setChanging(false);
    changeButton.current?.focus();
  };

  return (
    <li className="p-3 text-xs">
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0 break-words">
            <span className="text-zinc-600">{formatDay(payment.date)}</span>{" "}
            <span className="font-medium text-zinc-900">{payment.name}</span>
          </div>
          <div className="shrink-0 font-semibold tabular-nums">{formatPaise(payment.amountPaise)}</div>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-zinc-600">
          <span>{sortedAsText(payment.type, detail)}</span>
          {closed ? null : (
            <button
              ref={changeButton}
              type="button"
              className="rounded-sm underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
              aria-label={`Change ${payment.name}, ${formatPaise(payment.amountPaise)}`}
              aria-expanded={changing}
              aria-controls={formId}
              onClick={() => setChanging(!changing)}
            >
              Change
            </button>
          )}
        </div>
      </div>
      <div id={formId} hidden={!changing}>
        {changing ? (
          <ChangePayment
            payment={payment}
            categories={categories}
            holdings={holdings}
            onSaved={() => {
              close();
              router.refresh();
            }}
            onCancel={close}
          />
        ) : null}
      </div>
    </li>
  );
}
