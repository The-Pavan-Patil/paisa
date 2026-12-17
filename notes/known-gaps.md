# Known gaps

| Gap | Why deferred | Impact | Planned phase |
|-----|----------------|--------|----------------|
| Live Setu AA OAuth and webhooks | Requires Setu org credentials and documented consent flow in a deployed environment | Import fetch uses stub batch until wired | Phase 3+ hardening |
| PDF / Markdown annual export | PRD future export | Users have CSV only | Future |
| E2E Playwright suite | Timeboxed bootstrap; API + unit coverage first | Less full-browser regression signal | Add when auth flows stabilize |
| Email / push reminders | No provider chosen | In-app notification flags only | Phase 4+ |
| PDF bank statements not supported | Requires Gemini multimodal call; adds latency and API dependency | Users must export XLS/CSV from bank for v1 import | Phase 3 |
| Only HDFC Bank XLS format supported | Each bank uses different column layout and headers | Other banks need dedicated parsers | Phase 2 (add Axis, ICICI, Kotak) |
| Every account shares one key for AI sorting, and its daily limit | One owner uses the app today. The free model allows 50 questions a day | One account can use up the day's questions. The others' new payees then wait for them, as without AI | Before other people use AI sorting: a limit per account. Before a paid model: a spending limit on the key as well, because without one it is an open bill |
| Yearly charts, the export and month totals read at most 1,000 entries | Supabase returns 1,000 rows per request, and these queries ask once | Totals are too low once one query has more entries than that | Page them as `lib/queries/all-rows.ts` does, before a year has 1,000 entries |
