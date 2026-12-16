import { NextResponse } from "next/server";
import { apiError, unauthorized } from "@/lib/http/error";
import { searchFunds } from "@/lib/integrations/mfapi";
import { createClient } from "@/lib/supabase/server";

const MIN_LENGTH = 3;
const MAX_RESULTS = 50;

/** `more`: there were too many results to list, so the owner should type more of the name. */
export async function GET(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return unauthorized();
  }

  const q = new URL(req.url).searchParams.get("q")?.trim().slice(0, 100) ?? "";
  if (q.length < MIN_LENGTH) {
    return NextResponse.json({ funds: [], more: false });
  }

  try {
    const funds = await searchFunds(q);
    return NextResponse.json({ funds: funds.slice(0, MAX_RESULTS), more: funds.length > MAX_RESULTS });
  } catch {
    return apiError("Fund search is not available right now. Try again in a few minutes.", 502, {
      code: "price_service_down",
    });
  }
}
