/** Response headers for every route. Kept apart from next.config.ts so a test can read them. */

/**
 * The policy is fixed when the app is built, so a change to `NEXT_PUBLIC_SUPABASE_URL` needs a new deployment.
 * `preview` is true on a Vercel preview deployment, where the Vercel toolbar needs `vercel.live`.
 */
type Options = { supabaseUrl?: string; development: boolean; preview?: boolean };

/** `https://x.supabase.co` becomes the https and wss origins the browser talks to. */
function supabaseOrigins(supabaseUrl: string | undefined): string[] {
  if (!supabaseUrl || !URL.canParse(supabaseUrl)) return [];
  const { host } = new URL(supabaseUrl);
  return [`https://${host}`, `wss://${host}`];
}

const VERCEL_LIVE = "https://vercel.live";

export function contentSecurityPolicy({ supabaseUrl, development, preview = false }: Options): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Next.js puts small inline scripts in every page, so 'unsafe-inline' stays until nonces are used.
    // 'unsafe-eval' is for the development server only.
    "script-src": ["'self'", "'unsafe-inline'", ...(development ? ["'unsafe-eval'"] : []), ...(preview ? [VERCEL_LIVE] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:"],
    // The browser talks to Supabase for sign-in and data. Hot reload needs a local websocket in development.
    "connect-src": ["'self'", ...supabaseOrigins(supabaseUrl), ...(development ? ["ws:", "http:"] : []), ...(preview ? [VERCEL_LIVE] : [])],
    ...(preview ? { "frame-src": [VERCEL_LIVE] } : {}),
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

export function securityHeaders(options: Options): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(options) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ];
}
