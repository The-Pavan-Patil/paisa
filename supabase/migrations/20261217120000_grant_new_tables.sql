-- Since 30 October 2026 Supabase gives nobody access to a new table, so the app could not reach these two.
-- Who sees which row is still decided by row level security. A signed-out visitor gets nothing.

begin;

grant select, insert, update, delete on public.holdings, public.payee_choices to authenticated, service_role;

commit;
