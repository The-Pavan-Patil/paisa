-- Uploading a statement, in parts or twice, stores every bank row exactly once. The whole upload is one
-- transaction, so a failure leaves no batch behind.

begin;

alter table public.imported_transactions add column bank_ref text;
alter table public.import_batches
  add column statement_check jsonb not null default '{"status":"unknown"}'::jsonb;

create or replace function public.stage_statement_import(p_batch jsonb, p_rows jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_batch_id uuid;
  v_row      record;
  v_old_id   uuid;
  v_keys     text[] := '{}';
  v_total    int := 0;
  v_new      int := 0;
  v_waiting  jsonb;
begin
  -- Uploads, saves, undos and deletes of one user run one after the other, so none can miss another's rows.
  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  insert into public.import_batches (
    user_id, source_provider, source_filename, statement_from, statement_to,
    opening_balance_paise, closing_balance_paise, statement_check
  )
  values (
    v_uid, 'hdfc_xls', p_batch ->> 'source_filename',
    (p_batch ->> 'statement_from')::date, (p_batch ->> 'statement_to')::date,
    (p_batch ->> 'opening_balance_paise')::bigint, (p_batch ->> 'closing_balance_paise')::bigint,
    coalesce(p_batch -> 'statement_check', '{"status":"unknown"}'::jsonb)
  )
  returning id into v_batch_id;

  for v_row in
    select r.*
    from jsonb_array_elements(p_rows) with ordinality as e (item, position)
    cross join lateral jsonb_to_record(e.item) as r (
      txn_date date, amount_paise bigint, direction text, bank_ref text, dedup_key text,
      narration_raw text, normalized_merchant text, detected_type text, confidence_score numeric,
      resolution_type public.import_resolution_type, resolved_category_name text,
      suggested_category_id uuid, closing_balance_paise bigint, staging_meta jsonb
    )
    order by e.position
  loop
    v_total := v_total + 1;
    v_keys := array_append(v_keys, v_row.dedup_key);

    continue when exists (
      select 1 from public.imported_transactions
      where user_id = v_uid and dedup_key = v_row.dedup_key
    );

    -- Rows saved before keys used the bank reference are known by their running balance instead. Taking
    -- over the new key means an old row can be matched only once.
    select id into v_old_id
    from public.imported_transactions
    where user_id = v_uid
      and txn_date = v_row.txn_date
      and amount_paise = v_row.amount_paise
      and direction = v_row.direction
      and closing_balance_paise = v_row.closing_balance_paise
      and (dedup_key is null or dedup_key not like 'v2|%')
    order by (review_status = 'duplicate'), created_at, id
    limit 1;

    if v_old_id is not null then
      update public.imported_transactions
      set dedup_key = v_row.dedup_key, bank_ref = v_row.bank_ref
      where id = v_old_id;
      continue;
    end if;

    insert into public.imported_transactions (
      user_id, batch_id, upstream_txn_id, txn_date, amount_paise, direction,
      merchant_raw, description_raw, narration_raw, normalized_merchant,
      detected_type, confidence_score, suggested_category_id, closing_balance_paise,
      review_status, resolution_type, resolved_category_name, staging_meta, dedup_key, bank_ref
    )
    values (
      v_uid, v_batch_id, v_row.dedup_key, v_row.txn_date, v_row.amount_paise, v_row.direction,
      v_row.normalized_merchant, v_row.narration_raw, v_row.narration_raw, v_row.normalized_merchant,
      v_row.detected_type, v_row.confidence_score, v_row.suggested_category_id, v_row.closing_balance_paise,
      'pending', v_row.resolution_type, v_row.resolved_category_name,
      coalesce(v_row.staging_meta, '{}'::jsonb), v_row.dedup_key, v_row.bank_ref
    );
    v_new := v_new + 1;
  end loop;

  update public.import_batches
  set raw_count       = v_total,
      duplicate_count = v_total - v_new,
      status          = case when v_new = 0 then 'committed' else 'reviewing' end::public.import_batch_status
  where id = v_batch_id;

  select coalesce(jsonb_agg(jsonb_build_object('batch_id', w.batch_id, 'rows', w.rows) order by w.created_at), '[]')
  into v_waiting
  from (
    select t.batch_id, b.created_at, count(*) as rows
    from public.imported_transactions t
    join public.import_batches b on b.id = t.batch_id
    where t.user_id = v_uid
      and t.batch_id <> v_batch_id
      and t.review_status = 'pending'
      and t.dedup_key = any (v_keys)
    group by t.batch_id, b.created_at
  ) w;

  return jsonb_build_object(
    'batch_id', v_batch_id,
    'total',    v_total,
    'new',      v_new,
    'repeats',  v_total - v_new,
    'waiting',  v_waiting
  );
end;
$$;

revoke all on function public.stage_statement_import(jsonb, jsonb) from public, anon;
grant execute on function public.stage_statement_import(jsonb, jsonb) to authenticated;

commit;
