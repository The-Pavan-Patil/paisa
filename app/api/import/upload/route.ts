import { createClient } from "@/lib/supabase/server";
import { parseHdfcXls, type ParsedStatement } from "@/lib/parsers/hdfc-xls";
import { checkStatement, impossibleDate } from "@/lib/domain/statementCheck";
import { buildStagingRows } from "@/lib/domain/statementStaging";
import type { UploadResult } from "@/lib/domain/importMessages";
import { rupeesToPaise } from "@/lib/money";
import { toPgMonthDate } from "@/lib/month";
import { NextResponse } from "next/server";
import { badRequest, serverError, unauthorized } from "@/lib/http/error";

function extFromFilename(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i).toLowerCase() : "";
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  const ct = req.headers.get("content-type") ?? "";
  if (!ct.includes("multipart/form-data")) {
    return badRequest("Expected multipart/form-data", { code: "invalid_content_type" });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return badRequest("Invalid form data", { code: "invalid_form_data" });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return badRequest("Missing file", { code: "missing_file" });
  }

  const filename = file.name || "statement";
  const ext = extFromFilename(filename);
  if (ext === ".pdf") {
    return badRequest("PDF parsing coming soon, please export as XLS from your bank", {
      code: "unsupported_format",
    });
  }
  if (![".xls", ".xlsx", ".csv"].includes(ext)) {
    return badRequest("Only .xls, .xlsx, and .csv are accepted in v1", {
      code: "unsupported_format",
    });
  }

  const buf = Buffer.from(await file.arrayBuffer());

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("employer_name, default_salary_paise")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) {
    return serverError(profileError.message, { code: "lookup_failed" });
  }

  let parsed: ParsedStatement;
  try {
    parsed = parseHdfcXls(buf, { employerName: profile?.employer_name ?? null });
  } catch {
    return badRequest("This file could not be read. Download the statement from HDFC again as XLS.", {
      code: "unreadable_file",
    });
  }

  if (!parsed.bankName.toUpperCase().includes("HDFC BANK")) {
    return badRequest("Only HDFC Bank XLS statements are supported in v1", {
      code: "unsupported_bank",
    });
  }
  if (!parsed.transactions.length) {
    return badRequest("No transactions found in this file.", { code: "no_transactions" });
  }
  const badDate = impossibleDate(parsed.transactions);
  if (badDate) {
    return badRequest(`This file has a date that Paisa could not read (${badDate}). Nothing was stored.`, {
      code: "unreadable_dates",
    });
  }

  const months = parsed.transactions.map((t) => t.date.slice(0, 7)).sort();
  const [categories, salaries] = await Promise.all([
    supabase.from("categories").select("id, name").eq("user_id", user.id),
    supabase
      .from("monthly_salary")
      .select("month, amount_paise")
      .eq("user_id", user.id)
      .gte("month", toPgMonthDate(months[0]!))
      .lte("month", toPgMonthDate(months[months.length - 1]!)),
  ]);
  // Guessing here would stage a salary as a plain credit, and it would count twice.
  const lookupError = categories.error ?? salaries.error;
  if (lookupError) {
    return serverError(lookupError.message, { code: "lookup_failed" });
  }

  const rows = buildStagingRows(parsed, {
    salaryPaiseByMonth: Object.fromEntries((salaries.data ?? []).map((s) => [s.month.slice(0, 7), s.amount_paise])),
    defaultSalaryPaise: profile?.default_salary_paise ?? null,
    categoryIdByName: new Map((categories.data ?? []).map((c) => [c.name.toLowerCase(), c.id])),
  });
  const check = checkStatement(parsed);

  const { data: staged, error } = await supabase.rpc("stage_statement_import", {
    p_batch: {
      source_filename: filename,
      statement_from: parsed.statementFrom,
      statement_to: parsed.statementTo,
      opening_balance_paise: parsed.summary ? rupeesToPaise(parsed.summary.opening) : null,
      closing_balance_paise: parsed.summary ? rupeesToPaise(parsed.summary.closing) : null,
      statement_check: check,
    },
    p_rows: rows,
  });
  if (error || !staged) {
    return serverError(error?.message ?? "Upload failed", { code: "stage_failed" });
  }

  const result: UploadResult = {
    batchId: staged.batch_id,
    from: parsed.statementFrom,
    to: parsed.statementTo,
    total: staged.total,
    new: staged.new,
    repeats: staged.repeats,
    waiting: staged.waiting.map((w) => ({ batchId: w.batch_id, rows: w.rows })),
    check,
  };
  return NextResponse.json(result);
}
