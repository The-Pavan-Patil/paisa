-- Saving an import review is one call, and a fund can be held once.
--
-- Before, the review saved each row with its own request: 5.5 seconds for 10 rows and 23.7 for 80.
-- And `holdings` had no uniqueness rule, so four identical "add holding" requests made four holdings.
--
-- Before this is applied to a database that already holds duplicate funds, merge them by hand:
--   select user_id, trim(scheme_code), count(*) from public.holdings
--   where type = 'fund' group by 1, 2 having count(*) > 1;

begin;

-- region save the whole review in one call

create or replace function public.save_import_review(p_batch_id uuid, p_patches jsonb)
returns setof public.imported_transactions
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_missing uuid[];
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  -- Uploads, saves, undos and deletes of one user run one after the other, so none can miss another's rows.
  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  -- Only waiting rows of this upload can change. Any other row refuses the whole request.
  select coalesce(array_agg(distinct p.id), '{}') into v_missing
  from jsonb_to_recordset(p_patches) as p (id uuid)
  where not exists (
    select 1
    from public.imported_transactions t
    where t.id = p.id
      and t.batch_id = p_batch_id
      and t.user_id = v_uid
      and t.review_status = 'pending'
  );
  if cardinality(v_missing) > 0 then
    raise exception 'row_not_editable:%', array_to_string(v_missing, ',');
  end if;

  return query
  with last_patch as (
    -- A row named twice takes its last patch.
    select distinct on (r.id) r.*
    from jsonb_array_elements(p_patches) with ordinality as e (item, position)
    cross join lateral jsonb_to_record(e.item) as r (
      id uuid, resolution_type text, resolved_category_name text, holding_id uuid, payee_key text, staging_meta jsonb
    )
    order by r.id, e.position desc
  ),
  updated as (
    update public.imported_transactions t
    set resolution_type       = p.resolution_type::public.import_resolution_type,
        resolved_category_name = p.resolved_category_name,
        holding_id            = p.holding_id,
        payee_key             = p.payee_key,
        staging_meta          = coalesce(p.staging_meta, '{}'::jsonb)
    from last_patch p
    where t.id = p.id
      and t.batch_id = p_batch_id
      and t.user_id = v_uid
      and t.review_status = 'pending'
    returning t.*
  )
  select * from updated;
end;
$$;

revoke all on function public.save_import_review(uuid, jsonb) from public, anon;
grant execute on function public.save_import_review(uuid, jsonb) to authenticated;

-- endregion
-- region a fund is held once

-- Scheme codes are digits, but one typed with spaces is the same fund.
create unique index holdings_user_fund_unique
  on public.holdings (user_id, (trim(scheme_code)))
  where type = 'fund';

-- endregion

commit;
