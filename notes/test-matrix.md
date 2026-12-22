# Test matrix

| Feature | Unit | Integration | E2E | RLS | Status |
|---------|------|-------------|-----|-----|--------|
| Month summary / savings rate | Yes | — | — | — | Done |
| Month close / reopen | — | — | — | — | Retired 2026-12-22 (cut) |
| Savings carried over | Yes | Yes (Postgres) | — | Yes (Postgres) | Done |
| Statement parsing, completeness check, row identity | Yes | Owner's real files (`PAISA_STATEMENTS`, local only): not run yet | — | — | Invented files only |
| Upload, part saves, salary, undo, delete | Yes | Yes (Postgres) | — | Yes (Postgres) | Done |
| Review sheet and history table | Rules only | — | — | — | Needs jsdom or Playwright |
| Payees, well-known names, SIP matching, sorting | Yes | Owner's real files (`PAISA_STATEMENTS`, local only): not run yet | — | — | Invented rows only |
| Holdings, remembered payees | Yes | Yes (Postgres) | — | Yes (Postgres) | Done |
| Correct a saved payment | Yes | Yes (Postgres) | By hand, against a stubbed server | Yes (Postgres) | Done |
| What leaves the app, questions to the model | Yes | Stubbed service. Owner's real files (`PAISA_ASK_AI`, local only): not run yet | By hand, against a stubbed server | — | Invented rows only |
| AI answers, "Always" and "Ask each time" across uploads | Yes | Yes (Postgres) | By hand, against a stubbed server | Yes (Postgres) | Done |
| Migrations over old data, go-live check | — | Yes (Postgres) | — | — | Done |
| Reconciliation score | Yes | — | — | — | Done |
| CSV export | Yes | — | — | — | Done |
| Notifications | Yes | — | — | — | Done |
| API auth guards | — | Yes (Vitest) | — | — | Done |

"Postgres" means `npm run test:db`: a throwaway local server with every migration applied.
