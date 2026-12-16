import { createClient } from "@/lib/supabase/server";
import { closedMonthMessage } from "@/lib/domain/monthLock";
import { commitStatementImportBatch, type CommitOutcome } from "@/lib/domain/statementImportCommit";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { apiError, badRequest, serverError, unauthorized } from "@/lib/http/error";

const idSchema = z.string().uuid();

const bodySchema = z.object({
  transactionIds: z.array(z.string().uuid()).min(1),
  /** Answers to `salary_choice_needed`, by row id. */
  salaryChoices: z.record(z.string().uuid(), z.enum(["keep", "use_statement"])).optional(),
});

function refusal(outcome: Exclude<CommitOutcome, { status: "saved" }>) {
  const code = outcome.status;
  switch (outcome.status) {
    case "salary_choice_needed":
      return apiError("Choose which salary to keep.", 409, { code, details: { rows: outcome.rows } });
    case "month_closed":
      return apiError(outcome.months.map(closedMonthMessage).join(" "), 409, {
        code,
        details: { months: outcome.months },
      });
    case "fund_name_needed":
      return badRequest("Enter the fund name for each investment.", { code, details: { ids: outcome.ids } });
    case "rows_not_found":
      return apiError("Some rows are no longer in this upload. Reload and try again.", 404, {
        code,
        details: { ids: outcome.ids },
      });
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await ctx.params;
  const parsedId = idSchema.safeParse(batchId);
  if (!parsedId.success) {
    return badRequest("Invalid batch id", { code: "invalid_id" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  const parsedBody = bodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsedBody.success) {
    return badRequest("Invalid commit body", {
      code: "invalid_body",
      details: parsedBody.error.flatten(),
    });
  }

  let outcome: CommitOutcome;
  try {
    outcome = await commitStatementImportBatch(supabase, { batchId: parsedId.data, ...parsedBody.data });
  } catch (e) {
    return serverError(e instanceof Error ? e.message : "Save failed", { code: "commit_failed" });
  }
  if (outcome.status !== "saved") {
    return refusal(outcome);
  }

  revalidatePath("/dashboard");
  revalidatePath("/monthly");
  revalidatePath("/imports");
  revalidatePath("/portfolio");

  return NextResponse.json(outcome);
}
