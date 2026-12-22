import { NextResponse } from "next/server";
import type { UndoOutcome } from "@/lib/domain/statementImportUndo";
import { badRequest } from "@/lib/http/error";
import { revalidateImportPages } from "@/lib/http/revalidate";

/** The answer to an undo or a delete of an upload. */
export function undoResponse(outcome: UndoOutcome): NextResponse {
  switch (outcome.status) {
    case "too_late":
      return badRequest("Undo is only available within 7 days of saving.", { code: "undo_window_expired" });
    case "done":
      revalidateImportPages();
      return NextResponse.json(outcome);
    case "nothing_to_undo":
      return NextResponse.json(outcome);
  }
}
