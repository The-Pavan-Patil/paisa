"use client";

import { useRef } from "react";
import { HoldingForm } from "@/components/portfolio/HoldingForm";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { HoldingRow } from "@/lib/domain/holdings";

/** The holding form in a sheet. It can open on top of another sheet. */
export function HoldingSheet({
  open,
  holding,
  onClose,
  onSaved,
}: {
  open: boolean;
  holding?: HoldingRow;
  onClose: () => void;
  onSaved: (holding: HoldingRow) => void;
}) {
  const opener = useRef<Element | null>(null);
  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent
        side="right"
        className="max-w-full sm:max-w-md"
        aria-describedby={undefined}
        onOpenAutoFocus={() => {
          opener.current = document.activeElement;
        }}
        onCloseAutoFocus={(e) => {
          // The sheet has no trigger of its own, so it has to give the focus back itself.
          e.preventDefault();
          if (opener.current instanceof HTMLElement) opener.current.focus();
        }}
        onEscapeKeyDown={(e) => {
          // The first Escape closes the list of funds, not the form.
          if (e.target instanceof HTMLElement && e.target.getAttribute("aria-expanded") === "true") e.preventDefault();
        }}
      >
        <SheetHeader>
          <SheetTitle>{holding ? `Edit ${holding.name}` : "Add a holding"}</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          <HoldingForm holding={holding} onCancel={onClose} onSaved={onSaved} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
