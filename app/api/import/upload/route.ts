import { createClient } from "@/lib/supabase/server";
import { parseHdfcXls, type ParsedStatement } from "@/lib/parsers/hdfc-xls";
import { checkStatement, impossibleDate } from "@/lib/domain/statementCheck";
import { buildStagingRows } from "@/lib/domain/statementStaging";
import type { UploadResult } from "@/lib/domain/importMessages";
import { rupeesToPaise } from "@/lib/money";
import { NextResponse } from "next/server";
import { apiError, badRequest, serverError, unauthorized } from "@/lib/http/error";
import { MAX_UPLOAD_BYTES, TOO_BIG_MESSAGE } from "@/lib/domain/uploadLimit";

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

  if (file.size > MAX_UPLOAD_BYTES) {
    return apiError(TOO_BIG_MESSAGE, 413, { code: "file_too_large" });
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
    .select("full_name")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) {
    console.error("reading the profile for an upload failed:", profileError.message);
    return serverError("Could not read your account. Try again.", { code: "lookup_failed" });
  }

  let parsed: ParsedStatement;
  try {
    parsed = parseHdfcXls(buf);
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

  const rows = buildStagingRows(parsed, [parsed.accountHolder, profile?.full_name ?? ""]);
  const check = checkStatement(parsed);

  const { data: staged, error } = await supabase.rpc("stage_statement_import", {
    p_batch: {
      source_filename: filename,
      statement_from: parsed.statementFrom,
      statement_to: parsed.statementTo,
      opening_balance_paise: parsed.summary ? rupeesToPaise(parsed.summary.opening) : null,
      closing_balance_paise: parsed.summary ? rupeesToPaise(parsed.summary.closing) : null,
      statement_check: check,
      account_holder: parsed.accountHolder || null,
    },
    p_rows: rows,
  });
  if (error || !staged) {
    console.error("staging a statement failed:", error?.message);
    return serverError("Could not store the statement. Try again.", { code: "stage_failed" });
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
