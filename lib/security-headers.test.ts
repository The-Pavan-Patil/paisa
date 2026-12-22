import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, securityHeaders } from "./security-headers";

const supabaseUrl = "https://abc.supabase.co";

describe("security headers", () => {
  it("sends the five headers on every route", () => {
    const keys = securityHeaders({ supabaseUrl, development: false }).map((h) => h.key);
    expect(keys).toEqual([
      "Content-Security-Policy",
      "X-Content-Type-Options",
      "Referrer-Policy",
      "X-Frame-Options",
      "Permissions-Policy",
    ]);
  });

  it("lets the page talk to Supabase over https and wss, and nothing else outside the app", () => {
    const csp = contentSecurityPolicy({ supabaseUrl, development: false });
    expect(csp).toContain("connect-src 'self' https://abc.supabase.co wss://abc.supabase.co;");
  });

  it("never allows eval in production, only in development", () => {
    expect(contentSecurityPolicy({ supabaseUrl, development: false })).not.toContain("unsafe-eval");
    expect(contentSecurityPolicy({ supabaseUrl, development: true })).toContain("'unsafe-eval'");
  });

  it("refuses to be framed, and to load plugins", () => {
    const csp = contentSecurityPolicy({ supabaseUrl, development: false });
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  it("lets the Vercel toolbar load on a preview deployment, and only there", () => {
    const preview = contentSecurityPolicy({ supabaseUrl, development: false, preview: true });
    expect(preview).toMatch(/script-src [^;]*https:\/\/vercel\.live/);
    expect(preview).toMatch(/connect-src [^;]*https:\/\/vercel\.live/);
    expect(preview).toMatch(/frame-src https:\/\/vercel\.live/);
    const production = contentSecurityPolicy({ supabaseUrl, development: false });
    expect(production).not.toContain("vercel.live");
    expect(production).not.toContain("frame-src");
    // Our own pages still cannot be framed by anyone.
    expect(preview).toContain("frame-ancestors 'none'");
  });

  it("copes with a missing or unreadable Supabase URL", () => {
    expect(contentSecurityPolicy({ development: false })).toContain("connect-src 'self';");
    expect(contentSecurityPolicy({ supabaseUrl: "nonsense", development: false })).toContain("connect-src 'self';");
  });
});
