-- Saving reviewed statement rows. Everything is checked first; then the ledger entries, the rows, the
-- batch and the audit event are written together, or nothing is. Rows go to the month of their own date,
-- an upload can be saved in parts, and a salary row confirms a salary that is already set.

begin;

drop function if exists public.commit_statement_import_batch(uuid, uuid, date, uuid[]);

create function public.commit_statement_import_batch(
  p_batch_id       uuid,
  p_ids            uuid[],
  p_salary_choices jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid            uuid := auth.uid();
  v_missing        jsonb;
  v_closed         jsonb;
  v_no_fund        jsonb;
  v_undecided      jsonb;
  v_result         jsonb;
  v_row            record;
  v_outcome        text;
  v_month          date;
  v_has_salary     boolean;
  v_plan           jsonb := '{}';  -- salary row id → outcome, or 'undecided'
  v_salary         jsonb := '[]';
  v_saved          int := 0;
  v_left_out       int := 0;
  v_waiting        int;
  v_fund           text;
  v_category       text;
  v_category_id    uuid;
  v_type           public.import_resolution_type;
  v_table          text;
  v_entry_id       uuid;
  v_previous       bigint;
  v_meta           jsonb;
begin
  -- region checks: nothing is written until all of them pass

  -- A second save of the same upload waits here, then finds its rows already saved.
  perform 1 from public.import_batches where id = p_batch_id and user_id = v_uid for update;

  select jsonb_agg(x.id) into v_missing
  from (select distinct unnest(p_ids) as id) x
  where not exists (
    select 1 from public.imported_transactions t
    where t.id = x.id and t.batch_id = p_batch_id and t.user_id = v_uid
  );
  if v_missing is not null then
    return jsonb_build_object('status', 'rows_not_found', 'ids', v_missing);
  end if;

  -- One salary per month. The row that equals the set salary is taken first, then the largest; any other
  -- salary row of that month is extra credit.
  for v_row in
    select t.id, t.amount_paise, m.month, s.amount_paise as set_paise
    from public.imported_transactions t
    cross join lateral (select date_trunc('month', t.txn_date::timestamp)::date as month) m
    left join public.monthly_salary s on s.user_id = v_uid and s.month = m.month
    where t.batch_id = p_batch_id and t.user_id = v_uid and t.id = any (p_ids)
      and t.review_status = 'pending' and t.resolution_type = 'salary_credit' and t.direction = 'credit'
    order by m.month, (t.amount_paise is not distinct from s.amount_paise) desc, t.amount_paise desc, t.txn_date, t.id
  loop
    if v_month is distinct from v_row.month then
      v_month := v_row.month;
      select exists (
        select 1
        from public.imported_transactions t
        left join public.monthly_salary s
          on t.linked_table = 'monthly_salary' and s.id = t.linked_row_id and s.user_id = v_uid
        where t.user_id = v_uid and t.review_status = 'imported'
          and (
            (t.staging_meta ->> 'salary_outcome' in ('set', 'confirmed', 'kept', 'updated')
             and date_trunc('month', t.txn_date::timestamp)::date = v_month)
            -- Saved before outcomes were stored, and perhaps filed under another month than its date.
            or (t.staging_meta ->> 'salary_outcome' is null and s.month = v_month)
          )
      ) into v_has_salary;
    end if;

    v_outcome := case
      when v_has_salary then 'extra_credit'
      when v_row.set_paise is null then 'set'
      when v_row.set_paise = v_row.amount_paise then 'confirmed'
      when p_salary_choices ->> v_row.id::text = 'keep' then 'kept'
      when p_salary_choices ->> v_row.id::text = 'use_statement' then 'updated'
      else 'undecided'
    end;
    v_has_salary := true;
    v_plan := v_plan || jsonb_build_object(v_row.id::text, v_outcome);
  end loop;

  -- Only rows that would write an entry. The trigger would refuse them too, but it names one month only.
  select jsonb_agg(distinct to_char(l.month, 'YYYY-MM')) into v_closed
  from public.imported_transactions t
  join public.month_locks l
    on l.user_id = v_uid and l.month = date_trunc('month', t.txn_date::timestamp)::date
  where t.batch_id = p_batch_id and t.user_id = v_uid and t.id = any (p_ids)
    and t.review_status = 'pending'
    and (
      (t.direction = 'debit' and t.resolution_type in ('expense', 'investment_debit', 'investment'))
      or (t.direction = 'credit' and t.resolution_type in ('additional_credit', 'credit'))
      or (v_plan ->> t.id::text) not in ('confirmed', 'kept')
    );
  if v_closed is not null then
    return jsonb_build_object('status', 'month_closed', 'months', v_closed);
  end if;

  select jsonb_agg(t.id order by t.txn_date, t.id) into v_no_fund
  from public.imported_transactions t
  where t.batch_id = p_batch_id and t.user_id = v_uid and t.id = any (p_ids)
    and t.review_status = 'pending' and t.direction = 'debit'
    and t.resolution_type in ('investment_debit', 'investment')
    and coalesce((t.staging_meta ->> 'requires_fund_name')::boolean, false)
    and nullif(trim(coalesce(t.staging_meta ->> 'fund_name', '')), '') is null;
  if v_no_fund is not null then
    return jsonb_build_object('status', 'fund_name_needed', 'ids', v_no_fund);
  end if;

  select jsonb_agg(
    jsonb_build_object(
      'id', t.id,
      'month', to_char(s.month, 'YYYY-MM'),
      'current_paise', s.amount_paise,
      'statement_paise', t.amount_paise
    ) order by t.txn_date, t.id
  ) into v_undecided
  from public.imported_transactions t
  join public.monthly_salary s
    on s.user_id = v_uid and s.month = date_trunc('month', t.txn_date::timestamp)::date
  where t.batch_id = p_batch_id and t.user_id = v_uid and v_plan ->> t.id::text = 'undecided';
  if v_undecided is not null then
    return jsonb_build_object('status', 'salary_choice_needed', 'rows', v_undecided);
  end if;

  -- endregion
  -- region writes

  for v_row in
    select t.*, date_trunc('month', t.txn_date::timestamp)::date as entry_month
    from public.imported_transactions t
    where t.batch_id = p_batch_id and t.user_id = v_uid and t.id = any (p_ids)
      and t.review_status = 'pending'
    order by t.txn_date, t.id
  loop
    v_type     := v_row.resolution_type;
    v_outcome  := v_plan ->> v_row.id::text;
    v_meta     := coalesce(v_row.staging_meta, '{}'::jsonb);
    v_table    := null;
    v_entry_id := null;

    if v_type in ('ignore', 'own_transfer') then
      update public.imported_transactions set review_status = 'skipped' where id = v_row.id;
      v_left_out := v_left_out + 1;
      continue;

    elsif v_type in ('investment_debit', 'investment') and v_row.direction = 'debit' then
      v_type := 'investment_debit';
      v_fund := nullif(trim(coalesce(v_meta ->> 'fund_name', '')), '');
      insert into public.investment_entries (
        user_id, month, kind, amount_paise, notes, account_source, source, imported_transaction_id
      )
      values (
        v_uid, v_row.entry_month, 'other', v_row.amount_paise,
        'Imported: ' || coalesce(v_fund, 'ACH Auto-Debit'), v_fund, 'import', v_row.id
      )
      returning id into v_entry_id;
      v_table := 'investment_entries';

    elsif v_type = 'expense' and v_row.direction = 'debit' then
      v_category := coalesce(nullif(trim(coalesce(v_row.resolved_category_name, '')), ''), 'Other Expense');
      select id into v_category_id
      from public.categories
      where user_id = v_uid and lower(name) = lower(v_category) and is_expense
      limit 1;
      if v_category_id is null then
        insert into public.categories (user_id, name, is_expense)
        values (v_uid, v_category, true)
        returning id into v_category_id;
      end if;
      insert into public.expense_entries (
        user_id, month, category_id, amount_paise, merchant_name, source, imported_transaction_id
      )
      values (
        v_uid, v_row.entry_month, v_category_id, v_row.amount_paise,
        coalesce(v_row.normalized_merchant, v_row.description_raw, v_row.narration_raw), 'import', v_row.id
      )
      returning id into v_entry_id;
      v_table := 'expense_entries';

    elsif v_type in ('additional_credit', 'credit') and v_row.direction = 'credit' then
      v_type := 'additional_credit';
      insert into public.additional_credit_entries (
        user_id, month, amount_paise, description, source, imported_transaction_id
      )
      values (
        v_uid, v_row.entry_month, v_row.amount_paise,
        coalesce(v_row.normalized_merchant, v_row.narration_raw, v_row.description_raw),
        'statement_import', v_row.id
      )
      returning id into v_entry_id;
      v_table := 'additional_credit_entries';

    elsif v_outcome is not null then
      -- The type stays salary_credit, so an undo and a new save decide the same way again.
      v_meta   := v_meta || jsonb_build_object('salary_outcome', v_outcome);
      v_salary := v_salary || jsonb_build_object('month', to_char(v_row.entry_month, 'YYYY-MM'), 'outcome', v_outcome);

      if v_outcome = 'extra_credit' then
        insert into public.additional_credit_entries (
          user_id, month, amount_paise, description, source, imported_transaction_id
        )
        values (
          v_uid, v_row.entry_month, v_row.amount_paise,
          left('Salary (import): ' || coalesce(v_row.normalized_merchant, v_row.narration_raw, ''), 500),
          'statement_import', v_row.id
        )
        returning id into v_entry_id;
        v_table := 'additional_credit_entries';

      elsif v_outcome = 'set' then
        insert into public.monthly_salary (user_id, month, amount_paise)
        values (v_uid, v_row.entry_month, v_row.amount_paise)
        returning id into v_entry_id;
        v_table := 'monthly_salary';

      elsif v_outcome = 'updated' then
        select id, amount_paise into v_entry_id, v_previous
        from public.monthly_salary
        where user_id = v_uid and month = v_row.entry_month
        for update;
        update public.monthly_salary
        set amount_paise = v_row.amount_paise, updated_at = now()
        where id = v_entry_id;
        v_table := 'monthly_salary';
        v_meta  := v_meta || jsonb_build_object('previous_salary_paise', v_previous);
      end if;

    else
      -- Not typed yet, or a type that does not fit the direction. It stays waiting.
      continue;
    end if;

    update public.imported_transactions
    set review_status        = 'imported',
        resolution_type      = v_type,
        staging_meta         = v_meta,
        linked_table         = v_table,
        linked_row_id        = v_entry_id,
        linked_expense_id    = case when v_table = 'expense_entries' then v_entry_id end,
        linked_credit_id     = case when v_table = 'additional_credit_entries' then v_entry_id end,
        linked_investment_id = case when v_table = 'investment_entries' then v_entry_id end
    where id = v_row.id;
    v_saved := v_saved + 1;
  end loop;

  select count(*) into v_waiting
  from public.imported_transactions
  where batch_id = p_batch_id and user_id = v_uid and review_status = 'pending';

  v_result := jsonb_build_object(
    'status',   'saved',
    'saved',    v_saved,
    'left_out', v_left_out,
    'waiting',  v_waiting,
    'salary',   v_salary
  );

  -- A repeated save changed nothing, so it must not restart the 7 days for undo or add an audit event.
  if v_saved + v_left_out > 0 then
    update public.import_batches b
    set status         = case when v_waiting = 0 then 'committed' else 'reviewing' end::public.import_batch_status,
        committed_at   = now(),
        imported_count = c.imported,
        skipped_count  = c.skipped
    from (
      select count(*) filter (where review_status = 'imported') as imported,
             count(*) filter (where review_status = 'skipped')  as skipped
      from public.imported_transactions
      where batch_id = p_batch_id and user_id = v_uid
    ) c
    where b.id = p_batch_id and b.user_id = v_uid;

    insert into public.audit_events (user_id, entity_type, entity_id, action, new_value_json)
    values (v_uid, 'import_batches', p_batch_id, 'statement_import_commit', v_result);
  end if;

  -- endregion

  return v_result;
end;
$$;

revoke all on function public.commit_statement_import_batch(uuid, uuid[], jsonb) from public, anon;
grant execute on function public.commit_statement_import_batch(uuid, uuid[], jsonb) to authenticated;

commit;
