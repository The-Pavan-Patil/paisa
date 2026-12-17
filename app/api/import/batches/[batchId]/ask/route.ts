import { NextResponse } from "next/server";
import { z } from "zod";
import { answerOptions, type Option } from "@/lib/ai/outgoing";
import { payeesToAsk, type PayeeToAsk } from "@/lib/ai/payeesToAsk";
import type { AskRound } from "@/lib/domain/askLoop";
import { badRequest, notFound, serverError, unauthorized } from "@/lib/http/error";
import { aiModel, aiReady, decide } from "@/lib/integrations/openrouter";
import { allRows } from "@/lib/queries/all-rows";
import { loadCategories, loadOwnNames, toSortable, unansweredPayees } from "@/lib/queries/importRows";
import { loadSortContext } from "@/lib/queries/sortContext";
import { sortRows } from "@/lib/sorting/sortRows";
import { createClient } from "@/lib/supabase/server";
import type { DbClient } from "@/types/supabase";

/** In seconds. One question takes at most 25. */
export const maxDuration = 60;

const AT_ONCE = 3;
const FOREIGN_KEY_VIOLATION = "23503";

const idSchema = z.string().uuid();
const bodySchema = z.object({ skip: z.array(z.string().min(1).max(1_000)).max(1_000) });

const failed = (e: unknown, code: string) => serverError(e instanceof Error ? e.message : "Something went wrong", { code });

/** One round: asks the model about a few new payees of this upload, and stores what it says. */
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

  const { data: batch, error: batchError } = await supabase
    .from("import_batches")
    .select("id, account_holder")
    .eq("id", parsedId.data)
    .eq("user_id", user.id)
    .maybeSingle();
  if (batchError) {
    return failed(new Error(batchError.message), "lookup_failed");
  }
  if (!batch) {
    return notFound();
  }

  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return badRequest("Invalid request body", { code: "invalid_body", details: body.error.flatten() });
  }

  let round: Awaited<ReturnType<typeof loadRound>>;
  try {
    round = await loadRound(supabase, user.id, batch);
  } catch (e) {
    return failed(e, "lookup_failed");
  }
  const { aiOn, ownNames, unanswered, payees, options } = round;

  const skip = new Set(body.data.skip);
  const reply = (status: AskRound["status"], answered = 0) =>
    NextResponse.json<AskRound>({
      status,
      answered,
      // Without names that no longer wait, so that `left` can come down to the number skipped.
      skip: unanswered.filter((key) => skip.has(key)),
      left: unanswered.length - answered,
    });
  if (!aiOn) return reply("off");
  if (!aiReady()) return reply("unavailable");
  if (!ownNames.length) return reply("no_name");

  const asked = payees.filter((p) => !skip.has(p.payeeKey)).slice(0, AT_ONCE);
  // All of them finish, so one that cannot be stored does not cut off the others.
  const results = await Promise.allSettled(asked.map((payee) => askAbout(supabase, user.id, payee, options)));
  const outcomes: Outcome[] = [];
  for (const [i, result] of results.entries()) {
    if (result.status === "rejected") return failed(result.reason, "store_failed");
    outcomes.push(result.value);
    if (result.value === "skipped") skip.add(asked[i]!.payeeKey);
  }
  const status = (["unavailable", "busy"] as const).find((s) => outcomes.includes(s)) ?? "ok";
  return reply(status, outcomes.filter((o) => o === "answered").length);
}

/** Worked out afresh each round, from what is stored by now. */
async function loadRound(supabase: DbClient, userId: string, batch: { id: string; account_holder: string | null }) {
  const rows = await allRows((first, last) =>
    supabase
      .from("imported_transactions")
      .select("*")
      .eq("batch_id", batch.id)
      .eq("user_id", userId)
      .eq("review_status", "pending")
      .order("txn_date", { ascending: true })
      .order("id", { ascending: true })
      .range(first, last),
  );
  const [context, categories, ownNames] = await Promise.all([
    loadSortContext(supabase, userId, [...new Set(rows.map((r) => r.txn_date.slice(0, 7)))]),
    loadCategories(supabase, userId),
    loadOwnNames(supabase, userId, batch.account_holder),
  ]);

  const waiting = rows.map(toSortable);
  const sorted = sortRows(waiting, context);
  return {
    aiOn: context.ai.on,
    ownNames,
    unanswered: await unansweredPayees(supabase, userId, waiting, sorted, context, ownNames),
    payees: payeesToAsk(waiting, sorted, context, ownNames),
    options: answerOptions(categories.filter((c) => c.is_expense), ownNames),
  };
}

type Outcome = "answered" | "skipped" | "busy" | "unavailable";

/** Throws when the answer cannot be stored, unless its category is gone. */
async function askAbout(supabase: DbClient, userId: string, payee: PayeeToAsk, options: Option[]): Promise<Outcome> {
  const decision = await decide({
    facts: payee.facts,
    criteria: Object.fromEntries(options.map((o) => [o.label, o.description])),
  });
  if (decision.status === "bad_answer") return "skipped";
  if (decision.status !== "answered") return decision.status;

  const option = options.find((o) => o.label === decision.choice);
  if (!option) return "skipped";

  // A payee that got an answer meanwhile keeps it, above all when the owner removed it.
  const { error } = await supabase.from("payee_answers").upsert(
    {
      user_id: userId,
      payee_key: payee.payeeKey,
      label: payee.label,
      kind: option.kind,
      category_id: option.categoryId,
      confidence: decision.confidence,
      model: aiModel(),
    },
    { onConflict: "user_id,payee_key", ignoreDuplicates: true },
  );
  if (error?.code === FOREIGN_KEY_VIOLATION) return "skipped";
  if (error) throw new Error(error.message);
  return "answered";
}
