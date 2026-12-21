# The live database

The Supabase CLI (`brew install supabase`) applies the files in `migrations/`. Without `--remote` it never touches the
live database. Log in once with `supabase login`, then run `supabase link --project-ref <ref>` from the repo root.

| Task | Command |
|---|---|
| What has run | `supabase migration list --remote` |
| What would run | `supabase db push --remote --dry-run` |
| Apply it | `supabase db push --remote` |
| Read something | `supabase db query --remote --read-only --file supabase/checks/<file>.sql` |

Take a backup before every push, and push before merging: Vercel deploys `main` to production.

## Backup

`supabase db dump` needs Docker. With `--dry-run` it prints its script instead, and that runs with Postgres's own
`pg_dump` (the same version as the server or newer). The script holds a password, so send it to `bash` and never to
the screen. The backup holds personal data, so keep it outside this repo.

```bash
(
  set -euo pipefail; umask 077
  to=~/paisa-backups/$(date +%Y-%m-%d-%H%M); mkdir -p "$to"
  supabase db dump --remote --dry-run | bash > "$to/schema.sql"
  supabase db dump --remote --data-only --dry-run | bash > "$to/data.sql"
  ls -l "$to"
)
```

## Sign-in settings

Sign-in is Google only, through Supabase Auth. These live settings matter (dashboard > Authentication):

| Setting | Value |
|---|---|
| Google provider | on, with the Client ID and Secret of the Google Cloud OAuth client |
| Site URL | the live address |
| Redirect URLs | `<live address>/auth/callback**` and `http://localhost:3000/auth/callback**` |
| Allow new users to sign up | off, once the owner has signed in with Google |
| Email provider | off, once the owner has signed in with Google |

The Google client's only redirect URI is `https://<ref>.supabase.co/auth/v1/callback`. The Client Secret lives in Supabase
and nowhere in this repo.

On 21 December 2026 the first three were set with a one-time `supabase config push`, agreed with the owner, from a
separate file that named only those settings. The rule below still holds for `config.jsonc`.

## Never

- `supabase config push`: `config.jsonc` holds defaults for a local copy. It would replace the live sign-in settings.
- `supabase db reset --remote`: it empties the database.

## The first push

Most migrations of May 2026 were run by hand, so the CLI does not know about them and would start again at `init`. A
comparison of the live structure with these files on 17 December 2026 showed that five had run and that
`20260519120000_profile_user_name` and `20260528160000_audit_followups` had not. So mark only the five, once:

```bash
supabase migration repair --remote --status applied 20260513000000 20260514120000 20260518120000 20260528120000 \
  20260528130000
```

The two others are older than the last one marked, so the first push needs `--include-all`.

`checks/stage2a-preflight.sql` belongs between `20261216130000` and `20261217100000`. A push applies everything that is
waiting, so the first one runs from a copy of this folder that ends at `20261216130000` (`--workdir`).
