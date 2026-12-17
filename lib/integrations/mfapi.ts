import { z } from "zod";

const DEFAULT_BASE = "https://api.mfapi.in";

export interface MfNavQuote {
  schemeCode: string;
  nav: number;
  date: string;
}

export async function fetchLatestNav(params: {
  schemeCode: string;
  baseUrl?: string;
}): Promise<MfNavQuote> {
  const base = params.baseUrl ?? process.env.MFAPI_BASE_URL ?? DEFAULT_BASE;
  const url = `${base}/mf/${encodeURIComponent(params.schemeCode)}`;

  const res = await fetch(url, { next: { revalidate: 60 * 60 } });
  if (!res.ok) {
    throw new Error(`mfapi.in request failed: ${res.status}`);
  }
  const body = (await res.json()) as {
    data?: { nav?: string; date?: string }[];
    meta?: { scheme_code?: string };
  };
  const latest = body.data?.[0];
  if (!latest?.nav) {
    throw new Error("mfapi.in response missing NAV");
  }

  return {
    schemeCode: body.meta?.scheme_code ?? params.schemeCode,
    nav: Number(latest.nav),
    date: latest.date ?? "",
  };
}

const TIMEOUT_MS = 8_000;

/** Answers are kept for an hour. `fresh` skips them, because Next.js can serve a much older one once. */
async function getJson(path: string, fresh = false): Promise<unknown> {
  const res = await fetch(`${process.env.MFAPI_BASE_URL || DEFAULT_BASE}${path}`, {
    ...(fresh ? { cache: "no-store" } : { next: { revalidate: 60 * 60 } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`mfapi.in request failed: ${res.status}`);
  }
  return res.json();
}

const searchSchema = z.array(z.object({ schemeCode: z.number(), schemeName: z.string() }));
const priceSchema = z.object({
  data: z.array(z.object({ date: z.string().regex(/^\d{2}-\d{2}-\d{4}$/), nav: z.coerce.number().positive() })),
});

export async function searchFunds(q: string): Promise<{ schemeCode: string; name: string }[]> {
  const funds = searchSchema.parse(await getJson(`/mf/search?q=${encodeURIComponent(q)}`));
  return funds.map((f) => ({ schemeCode: String(f.schemeCode), name: f.schemeName }));
}

/** The last published price, or null when the code has none. Throws when the service is down. */
export async function latestPrice(
  schemeCode: string,
  options: { fresh?: boolean } = {},
): Promise<{ price: number; date: string } | null> {
  const { data } = priceSchema.parse(await getJson(`/mf/${encodeURIComponent(schemeCode)}/latest`, options.fresh));
  const latest = data[0];
  if (!latest) return null;
  return { price: latest.nav, date: latest.date.split("-").reverse().join("-") };
}
