-- Undo and delete take back everything an upload saved, in one transaction, however much of it was saved.

begin;

-- region shared work

create function public.revert_statement_import_batch(p_batch_id uuid, p_delete boolean)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_batch    public.import_batches;
  v_saved    uuid[];
  v_closed   jsonb;
  v_gone     jsonb;
  v_removed  jsonb := '[]';
  v_restored jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  select * into v_batch from public.import_batches where id = p_batch_id and user_id = v_uid for update;
  if not found or (v_batch.committed_at is null and not p_delete) then
    return jsonb_build_object('status', 'nothing_to_undo');
  end if;

  select coalesce(array_agg(id), '{}') into v_saved
  from public.imported_transactions
  where batch_id = p_batch_id and user_id = v_uid and review_status = 'imported';

  if v_batch.committed_at < now() - interval '7 days' and (cardinality(v_saved) > 0 or not p_delete) then
    return jsonb_build_object('status', 'too_late');
  end if;

  -- Checked before any write, so every closed month is named. A salary the owner has since changed by hand
  -- is left alone below, so its month does not matter here either.
  select jsonb_agg(distinct to_char(l.month, 'YYYY-MM')) into v_closed
  from public.imported_transactions t
  left join public.expense_entries e on t.linked_table = 'expense_entries' and e.id = t.linked_row_id
  left join public.investment_entries i on t.linked_table = 'investment_entries' and i.id = t.linked_row_id
  left join public.additional_credit_entries c on t.linked_table = 'additional_credit_entries' and c.id = t.linked_row_id
  left join public.monthly_salary s
    on t.linked_table = 'monthly_salary' and s.id = t.linked_row_id and s.amount_paise = t.amount_paise
  join public.month_locks l on l.user_id = v_uid and l.month = coalesce(e.month, i.month, c.month, s.month)
  where t.id = any (v_saved);
  if v_closed is not null then
    return jsonb_build_object('status', 'month_closed', 'months', v_closed);
  end if;

  with gone as (
    delete from public.expense_entries x using public.imported_transactions t
    where t.id = any (v_saved) and t.linked_table = 'expense_entries' and x.id = t.linked_row_id and x.user_id = v_uid
    returning x.id
  )
  select jsonb_agg(jsonb_build_object('table', 'expense_entries', 'id', id)) into v_gone from gone;
  v_removed := v_removed || coalesce(v_gone, '[]');

  with gone as (
    delete from public.investment_entries x using public.imported_transactions t
    where t.id = any (v_saved) and t.linked_table = 'investment_entries' and x.id = t.linked_row_id and x.user_id = v_uid
    returning x.id
  )
  select jsonb_agg(jsonb_build_object('table', 'investment_entries', 'id', id)) into v_gone from gone;
  v_removed := v_removed || coalesce(v_gone, '[]');

  with gone as (
    delete from public.additional_credit_entries x using public.imported_transactions t
    where t.id = any (v_saved) and t.linked_table = 'additional_credit_entries' and x.id = t.linked_row_id
      and x.user_id = v_uid
    returning x.id
  )
  select jsonb_agg(jsonb_build_object('table', 'additional_credit_entries', 'id', id)) into v_gone from gone;
  v_removed := v_removed || coalesce(v_gone, '[]');

  -- A salary the upload replaced goes back to what it was. One it created goes away.
  with restored as (
    update public.monthly_salary s
    set amount_paise = (t.staging_meta ->> 'previous_salary_paise')::bigint, updated_at = now()
    from public.imported_transactions t
    where t.id = any (v_saved) and t.linked_table = 'monthly_salary' and s.id = t.linked_row_id and s.user_id = v_uid
      and s.amount_paise = t.amount_paise
      and t.staging_meta ->> 'previous_salary_paise' is not null
    returning s.id, t.amount_paise as from_paise, s.amount_paise as to_paise
  )
  select jsonb_agg(jsonb_build_object('id', id, 'from_paise', from_paise, 'to_paise', to_paise))
  into v_restored from restored;

  with gone as (
    delete from public.monthly_salary s using public.imported_transactions t
    where t.id = any (v_saved) and t.linked_table = 'monthly_salary' and s.id = t.linked_row_id and s.user_id = v_uid
      and s.amount_paise = t.amount_paise
      and t.staging_meta ->> 'previous_salary_paise' is null
    returning s.id
  )
  select jsonb_agg(jsonb_build_object('table', 'monthly_salary', 'id', id)) into v_gone from gone;
  v_removed := v_removed || coalesce(v_gone, '[]');

  if p_delete then
    delete from public.import_batches where id = p_batch_id and user_id = v_uid;
  else
    update public.imported_transactions
    set review_status        = 'pending',
        staging_meta         = staging_meta - array['salary_outcome', 'previous_salary_paise'],
        linked_table         = null,
        linked_row_id        = null,
        linked_expense_id    = null,
        linked_credit_id     = null,
        linked_investment_id = null
    where batch_id = p_batch_id and user_id = v_uid and review_status in ('imported', 'skipped');

    update public.import_batches
    set status = 'reviewing', committed_at = null, imported_count = 0, skipped_count = 0
    where id = p_batch_id and user_id = v_uid;
  end if;

  insert into public.audit_events (user_id, entity_type, entity_id, action, old_value_json)
  values (
    v_uid, 'import_batches', p_batch_id,
    case when p_delete then 'statement_import_delete' else 'statement_import_undo' end,
    jsonb_build_object(
      'status',                   v_batch.status,
      'source_filename',          v_batch.source_filename,
      'imported_transaction_ids', to_jsonb(v_saved),
      'ledger_rows_removed',      v_removed,
      'salaries_restored',        coalesce(v_restored, '[]')
    )
  );

  return jsonb_build_object('status', 'done', 'removed', jsonb_array_length(v_removed));
end;
$$;

revoke all on function public.revert_statement_import_batch(uuid, boolean) from public, anon;
grant execute on function public.revert_statement_import_batch(uuid, boolean) to authenticated;

-- endregion

create function public.undo_statement_import_batch(p_batch_id uuid)
returns jsonb
language sql
security invoker
set search_path = public
as $$ select public.revert_statement_import_batch(p_batch_id, false) $$;

create function public.delete_statement_import_batch(p_batch_id uuid)
returns jsonb
language sql
security invoker
set search_path = public
as $$ select public.revert_statement_import_batch(p_batch_id, true) $$;

revoke all on function public.undo_statement_import_batch(uuid) from public, anon;
grant execute on function public.undo_statement_import_batch(uuid) to authenticated;
revoke all on function public.delete_statement_import_batch(uuid) from public, anon;
grant execute on function public.delete_statement_import_batch(uuid) to authenticated;

commit;
