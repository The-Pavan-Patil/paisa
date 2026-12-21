const FALLBACK = "/dashboard";
const BASE = "http://app.invalid";

/** The page to open after sign-in. Anything that is not a path inside the app becomes the dashboard. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next?.startsWith("/")) return FALLBACK;
  // Browsers read "/\evil.com" and "/<tab>/evil.com" as another site, so let the URL parser decide.
  const url = URL.canParse(next, BASE) ? new URL(next, BASE) : null;
  if (url?.origin !== BASE) return FALLBACK;
  return `${url.pathname}${url.search}${url.hash}`;
}
