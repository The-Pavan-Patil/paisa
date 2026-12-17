-- Correcting payments that are already saved: each can become an expense, an investment, an own transfer or
-- left out. All or nothing, with an audit record. An undo of the upload brings the row back as corrected.

begin;

create function public.correct_saved_payments(
  p_id          uuid,
  p_other_ids   uuid[],
  p_type        public.import_resolution_type,
  p_category_id uuid,
  p_holding_id  uuid,
  p_payee_key   text,
  p_remember    boolean
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid           uuid := auth.uid();
  v_found         boolean;
  v_closed        date;
  v_category      text;
  v_holding       public.holdings;
  v_table         text := case p_type when 'expense' then 'expense_entries'
                                      when 'investment_debit' then 'investment_entries' end;
  v_row           record;
  v_entry_id      uuid;
  v_label         text;
  v_kind          public.investment_kind;
  v_old           jsonb := '[]';
  v_new           jsonb := '[]';
  v_batches       uuid[] := '{}';
  v_changed       int := 0;
  v_closed_others int := 0;
  v_remembered    int := 0;
begin
  -- region checks: nothing is written until all of them pass

  if p_type not in ('expense', 'investment_debit', 'own_transfer', 'ignore') then
    raise exception 'unsupported_type';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  -- The month an entry counts in, which for an old upload can be another than the row's date.
  select true, l.month, coalesce(nullif(trim(t.normalized_merchant), ''), p_payee_key)
  into v_found, v_closed, v_label
  from public.imported_transactions t
  left join public.expense_entries e on t.linked_table = 'expense_entries' and e.id = t.linked_row_id
  left join public.investment_entries i on t.linked_table = 'investment_entries' and i.id = t.linked_row_id
  left join public.month_locks l
    on l.user_id = v_uid and l.month = coalesce(e.month, i.month, date_trunc('month', t.txn_date::timestamp)::date)
  where t.id = p_id and t.user_id = v_uid and t.direction = 'debit' and t.review_status in ('imported', 'skipped');
  if v_found is null then
    return jsonb_build_object('status', 'not_found');
  end if;
  if v_closed is not null then
    return jsonb_build_object('status', 'month_closed', 'months', jsonb_build_array(to_char(v_closed, 'YYYY-MM')));
  end if;

  if p_type = 'expense' then
    select name into v_category from public.categories where id = p_category_id and user_id = v_uid and is_expense;
    if not found then
      return jsonb_build_object('status', 'category_needed');
    end if;
  elsif p_type = 'investment_debit' then
    select * into v_holding from public.holdings where id = p_holding_id and user_id = v_uid;
    if not found then
      return jsonb_build_object('status', 'holding_needed');
    end if;
    v_kind := case v_holding.type when 'fund' then 'mutual_fund' else v_holding.type end::public.investment_kind;
  end if;

  -- endregion
  -- region writes

  for v_row in
    select t.*, m.month as entry_month, coalesce(e.id, i.id) as entry_id, e.category_id as entry_category_id,
           case when e.id is not null then 'expense_entries' when i.id is not null then 'investment_entries' end
             as entry_table,
           exists (select 1 from public.month_locks l where l.user_id = v_uid and l.month = m.month) as is_closed
    from public.imported_transactions t
    left join public.expense_entries e on t.linked_table = 'expense_entries' and e.id = t.linked_row_id
    left join public.investment_entries i on t.linked_table = 'investment_entries' and i.id = t.linked_row_id
    cross join lateral (
      select coalesce(e.month, i.month, date_trunc('month', t.txn_date::timestamp)::date) as month
    ) m
    where t.user_id = v_uid and t.direction = 'debit' and t.review_status in ('imported', 'skipped')
      and (t.id = p_id or t.id = any (p_other_ids))
    order by t.txn_date, t.id
    for update of t
  loop
    if v_row.is_closed then
      v_closed_others := v_closed_others + 1;
      continue;
    end if;

    -- Already exactly this, and by the owner's own choice.
    continue when v_row.staging_meta -> 'chosen' = 'true'::jsonb
      and v_row.resolution_type = p_type
      and v_row.entry_table is not distinct from v_table
      and (p_type <> 'expense' or v_row.entry_category_id = p_category_id)
      and (p_type <> 'investment_debit' or v_row.holding_id = p_holding_id);

    v_entry_id := null;
    if v_row.entry_table = v_table then
      v_entry_id := v_row.entry_id;
      if p_type = 'expense' then
        update public.expense_entries
        set category_id = p_category_id, updated_at = now()
        where id = v_entry_id and user_id = v_uid;
      else
        update public.investment_entries
        set kind = v_kind, notes = 'Imported: ' || v_holding.name, account_source = v_holding.name,
            scheme_code = v_holding.scheme_code, holding_id = v_holding.id, updated_at = now(),
            -- A value worked out from another holding's price says nothing about this one.
            current_value_paise = case when holding_id = v_holding.id then current_value_paise end
        where id = v_entry_id and user_id = v_uid;
      end if;

    else
      delete from public.expense_entries
      where v_row.entry_table = 'expense_entries' and id = v_row.entry_id and user_id = v_uid;
      delete from public.investment_entries
      where v_row.entry_table = 'investment_entries' and id = v_row.entry_id and user_id = v_uid;

      -- The same columns as `commit_statement_import_batch` writes.
      if p_type = 'expense' then
        insert into public.expense_entries (
          user_id, month, category_id, amount_paise, merchant_name, source, imported_transaction_id
        )
        values (
          v_uid, v_row.entry_month, p_category_id, v_row.amount_paise,
          coalesce(v_row.normalized_merchant, v_row.description_raw, v_row.narration_raw), 'import', v_row.id
        )
        returning id into v_entry_id;
      elsif p_type = 'investment_debit' then
        insert into public.investment_entries (
          user_id, month, kind, amount_paise, notes, account_source, scheme_code, holding_id, source,
          imported_transaction_id
        )
        values (
          v_uid, v_row.entry_month, v_kind, v_row.amount_paise, 'Imported: ' || v_holding.name, v_holding.name,
          v_holding.scheme_code, v_holding.id, 'import', v_row.id
        )
        returning id into v_entry_id;
      end if;
    end if;

    update public.imported_transactions
    set review_status          = case when v_table is null then 'skipped' else 'imported' end::public.imported_review_status,
        resolution_type        = p_type,
        resolved_category_name = v_category,
        holding_id             = v_holding.id,
        payee_key              = coalesce(p_payee_key, payee_key),
        staging_meta           = coalesce(staging_meta, '{}'::jsonb)
                                 || jsonb_build_object('chosen', true, 'remember', p_remember),
        linked_table           = v_table,
        linked_row_id          = v_entry_id,
        linked_expense_id      = case when p_type = 'expense' then v_entry_id end,
        linked_investment_id   = case when p_type = 'investment_debit' then v_entry_id end,
        linked_credit_id       = null
    where id = v_row.id and user_id = v_uid;

    v_old := v_old || jsonb_build_object(
      'id', v_row.id, 'month', to_char(v_row.entry_month, 'YYYY-MM'), 'amount_paise', v_row.amount_paise,
      'type', v_row.resolution_type, 'category_id', v_row.entry_category_id, 'holding_id', v_row.holding_id,
      'entry_table', v_row.entry_table, 'entry_id', v_row.entry_id
    );
    v_new := v_new || jsonb_build_object(
      'id', v_row.id, 'month', to_char(v_row.entry_month, 'YYYY-MM'), 'amount_paise', v_row.amount_paise,
      'type', p_type, 'category_id', case when p_type = 'expense' then p_category_id end, 'holding_id', v_holding.id,
      'entry_table', v_table, 'entry_id', v_entry_id
    );
    v_batches := v_batches || v_row.batch_id;
    v_changed := v_changed + 1;
  end loop;

  if p_remember and p_payee_key <> '' then
    insert into public.payee_choices as c (
      user_id, direction, payee_key, label, resolution_type, category_id, holding_id
    )
    values (
      v_uid, 'debit', p_payee_key, v_label, p_type, case when p_type = 'expense' then p_category_id end, v_holding.id
    )
    on conflict (user_id, direction, payee_key) do update
    set label = excluded.label, resolution_type = excluded.resolution_type, category_id = excluded.category_id,
        holding_id = excluded.holding_id, updated_at = now()
    where (c.resolution_type, c.category_id, c.holding_id)
          is distinct from (excluded.resolution_type, excluded.category_id, excluded.holding_id);
    get diagnostics v_remembered = row_count;
  end if;

  -- `committed_at` stays: a correction does not restart the 7 days for undo.
  update public.import_batches b
  set imported_count = c.imported, skipped_count = c.skipped
  from (
    select batch_id,
           count(*) filter (where review_status = 'imported') as imported,
           count(*) filter (where review_status = 'skipped')  as skipped
    from public.imported_transactions
    where user_id = v_uid and batch_id = any (v_batches)
    group by batch_id
  ) c
  where b.id = c.batch_id and b.user_id = v_uid;

  if v_changed > 0 then
    insert into public.audit_events (user_id, entity_type, entity_id, action, old_value_json, new_value_json)
    values (v_uid, 'imported_transactions', p_id, 'saved_payment_corrected', v_old, v_new);
  end if;

  -- endregion

  return jsonb_build_object(
    'status',        'corrected',
    'changed',       v_changed,
    'closed_others', v_closed_others,
    'remembered',    v_remembered > 0
  );
end;
$$;

revoke all on function public.correct_saved_payments(
  uuid, uuid[], public.import_resolution_type, uuid, uuid, text, boolean
) from public, anon;
grant execute on function public.correct_saved_payments(
  uuid, uuid[], public.import_resolution_type, uuid, uuid, text, boolean
) to authenticated;

commit;
