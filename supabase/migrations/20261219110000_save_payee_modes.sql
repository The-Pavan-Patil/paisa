-- Saving and correcting store the mode the owner picked with the payee they remember, and an upload stores
-- the account holder's name. A choice without a mode keeps the one the payee already has.
--
-- A choice is remembered once (`staging_meta.remembered`). Undoing an upload and saving it again is no news about
-- its payees, and the owner may have decided something else since.
--
-- A payment that is left out keeps the month it counted in (`staging_meta.month`), so putting it back does not
-- move it to the month of its date.
--
-- The rest of these functions is as in 20261216110000, 20261217110000 and 20261218100000.

begin;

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
    opening_balance_paise, closing_balance_paise, statement_check, account_holder
  )
  values (
    v_uid, 'hdfc_xls', p_batch ->> 'source_filename',
    (p_batch ->> 'statement_from')::date, (p_batch ->> 'statement_to')::date,
    (p_batch ->> 'opening_balance_paise')::bigint, (p_batch ->> 'closing_balance_paise')::bigint,
    coalesce(p_batch -> 'statement_check', '{"status":"unknown"}'::jsonb), p_batch ->> 'account_holder'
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

create or replace function public.commit_statement_import_batch(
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
  v_no_category    jsonb;
  v_no_holding     jsonb;
  v_undecided      jsonb;
  v_result         jsonb;
  v_row            record;
  v_outcome        text;
  v_month          date;
  v_choice         text;
  v_held_id        uuid;           -- the saved row that is this month's salary, if a save before this one has it
  v_held_paise     bigint;         -- its amount, or that of the row this save has picked so far
  v_plan           jsonb := '{}';  -- salary row id → outcome, or 'undecided'
  v_moves          jsonb := '{}';  -- salary row id → the saved row it replaces, which becomes extra credit
  v_salary         jsonb := '[]';
  v_saved          int := 0;
  v_left_out       int := 0;
  v_waiting        int;
  v_type           public.import_resolution_type;
  v_table          text;
  v_entry_id       uuid;
  v_previous       bigint;
  v_moved          bigint;
  v_meta           jsonb;
  v_invested       uuid[] := '{}';
  v_is_news        boolean;
  v_news           uuid[] := '{}';
begin
  -- region checks: nothing is written until all of them pass

  -- Saves, uploads, undos and deletes of one user run one after the other: a salary row depends on every
  -- other upload. A second save of the same upload waits here, then finds its rows already saved.
  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));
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

  -- One bank row per month is the salary, and every other salary row is extra credit, however many uploads
  -- they come in. The row that equals the owner's own figure wins, then the largest. A figure that only came
  -- from a statement row is not the owner's own, so a larger row can still replace it.
  for v_row in
    select t.id, t.amount_paise, m.month, s.amount_paise as set_paise,
           h.id as held_id, h.amount_paise as held_paise, o.own_paise
    from public.imported_transactions t
    cross join lateral (select date_trunc('month', t.txn_date::timestamp)::date as month) m
    left join public.monthly_salary s on s.user_id = v_uid and s.month = m.month
    left join lateral (
      select x.id, x.amount_paise, coalesce(x.staging_meta ->> 'salary_outcome', 'set') = 'set' as set_it
      from public.imported_transactions x
      left join public.monthly_salary xs
        on x.linked_table = 'monthly_salary' and xs.id = x.linked_row_id and xs.user_id = v_uid
      where x.user_id = v_uid and x.review_status = 'imported'
        and (
          (x.staging_meta ->> 'salary_outcome' in ('set', 'confirmed', 'kept', 'updated')
           and date_trunc('month', x.txn_date::timestamp)::date = m.month)
          -- Saved before outcomes were stored, and perhaps filed under another month than its date.
          or (x.staging_meta ->> 'salary_outcome' is null and xs.month = m.month)
        )
      order by x.amount_paise desc
      limit 1
    ) h on true
    cross join lateral (
      select case when h.set_it and h.amount_paise = s.amount_paise then null else s.amount_paise end as own_paise
    ) o
    where t.batch_id = p_batch_id and t.user_id = v_uid and t.id = any (p_ids)
      and t.review_status = 'pending' and t.resolution_type = 'salary_credit' and t.direction = 'credit'
    order by m.month, (t.amount_paise is not distinct from o.own_paise) desc, t.amount_paise desc, t.txn_date, t.id
  loop
    if v_month is distinct from v_row.month then
      v_month      := v_row.month;
      v_held_id    := v_row.held_id;
      v_held_paise := v_row.held_paise;
    end if;

    v_choice  := p_salary_choices ->> v_row.id::text;
    v_outcome := case
      when v_held_paise is not null
        and (v_held_paise is not distinct from v_row.own_paise, v_held_paise)
            >= (v_row.amount_paise is not distinct from v_row.own_paise, v_row.amount_paise) then 'extra_credit'
      when v_row.set_paise is null then 'set'
      when v_row.set_paise = v_row.amount_paise then 'confirmed'
      when v_choice = 'extra_credit' then 'extra_credit'
      when v_choice = 'use_statement' then case when v_row.own_paise is null then 'set' else 'updated' end
      -- The figure to keep is itself a saved bank row, so this one is a second credit.
      when v_choice = 'keep' then case when v_row.own_paise is null then 'extra_credit' else 'kept' end
      else 'undecided'
    end;
    v_plan := v_plan || jsonb_build_object(v_row.id::text, v_outcome);

    if v_outcome <> 'extra_credit' then
      if v_held_id is not null then
        v_moves := v_moves || jsonb_build_object(v_row.id::text, v_held_id);
      end if;
      v_held_id    := null;
      v_held_paise := v_row.amount_paise;
    end if;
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
      or v_moves ? t.id::text
    );
  if v_closed is not null then
    return jsonb_build_object('status', 'month_closed', 'months', v_closed);
  end if;

  select jsonb_agg(t.id order by t.txn_date, t.id) into v_no_category
  from public.imported_transactions t
  where t.batch_id = p_batch_id and t.user_id = v_uid and t.id = any (p_ids)
    and t.review_status = 'pending' and t.direction = 'debit' and t.resolution_type = 'expense'
    and not exists (
      select 1 from public.categories c
      where c.user_id = v_uid and c.is_expense and lower(c.name) = lower(trim(t.resolved_category_name))
    );
  if v_no_category is not null then
    return jsonb_build_object('status', 'category_needed', 'ids', v_no_category);
  end if;

  select jsonb_agg(t.id order by t.txn_date, t.id) into v_no_holding
  from public.imported_transactions t
  where t.batch_id = p_batch_id and t.user_id = v_uid and t.id = any (p_ids)
    and t.review_status = 'pending' and t.direction = 'debit'
    and t.resolution_type in ('investment_debit', 'investment')
    and not exists (select 1 from public.holdings h where h.user_id = v_uid and h.id = t.holding_id);
  if v_no_holding is not null then
    return jsonb_build_object('status', 'holding_needed', 'ids', v_no_holding);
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
    select t.*, date_trunc('month', t.txn_date::timestamp)::date as entry_month,
           c.id as category_id, h.type as holding_type, h.name as holding_name, h.scheme_code
    from public.imported_transactions t
    left join lateral (
      select x.id from public.categories x
      where x.user_id = v_uid and x.is_expense and lower(x.name) = lower(trim(t.resolved_category_name))
      order by (x.name = trim(t.resolved_category_name)) desc, x.created_at, x.id
      limit 1
    ) c on true
    left join public.holdings h on h.user_id = v_uid and h.id = t.holding_id
    where t.batch_id = p_batch_id and t.user_id = v_uid and t.id = any (p_ids)
      and t.review_status = 'pending'
    order by t.txn_date, t.id
  loop
    v_type     := v_row.resolution_type;
    v_outcome  := v_plan ->> v_row.id::text;
    v_meta     := coalesce(v_row.staging_meta, '{}'::jsonb) - 'month';
    v_table    := null;
    v_entry_id := null;

    -- The owner chose this, wants the same next time, and no save has remembered it yet.
    v_is_news := v_meta -> 'remember' = 'true'::jsonb and v_meta -> 'remembered' is distinct from 'true'::jsonb
      and v_type <> 'salary_credit' and v_row.payee_key <> '';
    if v_is_news then
      v_meta := v_meta || jsonb_build_object('remembered', true);
    end if;

    if v_type in ('ignore', 'own_transfer') then
      update public.imported_transactions set review_status = 'skipped', staging_meta = v_meta where id = v_row.id;

    elsif v_type in ('investment_debit', 'investment') and v_row.direction = 'debit'
      and v_row.holding_type is not null then
      v_type := 'investment_debit';
      insert into public.investment_entries (
        user_id, month, kind, amount_paise, notes, account_source, scheme_code, holding_id, source,
        imported_transaction_id
      )
      values (
        v_uid, v_row.entry_month,
        case v_row.holding_type when 'fund' then 'mutual_fund' else v_row.holding_type end::public.investment_kind,
        v_row.amount_paise, 'Imported: ' || v_row.holding_name, v_row.holding_name, v_row.scheme_code,
        v_row.holding_id, 'import', v_row.id
      )
      returning id into v_entry_id;
      v_table    := 'investment_entries';
      v_invested := v_invested || v_row.id;

    elsif v_type = 'expense' and v_row.direction = 'debit' and v_row.category_id is not null then
      insert into public.expense_entries (
        user_id, month, category_id, amount_paise, merchant_name, source, imported_transaction_id
      )
      values (
        v_uid, v_row.entry_month, v_row.category_id, v_row.amount_paise,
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
      v_meta  := v_meta || jsonb_build_object('salary_outcome', v_outcome);
      v_moved := null;

      if v_moves ? v_row.id::text then
        insert into public.additional_credit_entries (
          user_id, month, amount_paise, description, source, imported_transaction_id
        )
        select v_uid, v_row.entry_month, x.amount_paise,
               left('Salary (import): ' || coalesce(x.normalized_merchant, x.narration_raw, ''), 500),
               'statement_import', x.id
        from public.imported_transactions x
        where x.id = (v_moves ->> v_row.id::text)::uuid and x.user_id = v_uid
        returning id, amount_paise into v_entry_id, v_moved;

        update public.imported_transactions
        set staging_meta     = (coalesce(staging_meta, '{}'::jsonb) - 'previous_salary_paise')
                               || jsonb_build_object('salary_outcome', 'extra_credit'),
            linked_table     = 'additional_credit_entries',
            linked_row_id    = v_entry_id,
            linked_credit_id = v_entry_id
        where id = (v_moves ->> v_row.id::text)::uuid and user_id = v_uid;
        v_entry_id := null;
      end if;

      v_salary := v_salary || jsonb_strip_nulls(jsonb_build_object(
        'month', to_char(v_row.entry_month, 'YYYY-MM'), 'outcome', v_outcome, 'moved_paise', v_moved
      ));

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
        -- Only replaces a figure that the moved row set. One typed by hand a moment ago makes the insert fail.
        update public.monthly_salary
        set amount_paise = v_row.amount_paise, updated_at = now()
        where user_id = v_uid and month = v_row.entry_month and amount_paise = v_moved
        returning id into v_entry_id;
        if v_entry_id is null then
          insert into public.monthly_salary (user_id, month, amount_paise)
          values (v_uid, v_row.entry_month, v_row.amount_paise)
          returning id into v_entry_id;
        end if;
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

    if v_type in ('ignore', 'own_transfer') then
      v_left_out := v_left_out + 1;
    else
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
    end if;

    if v_is_news then
      v_news := v_news || v_row.id;
    end if;
  end loop;

  -- One payment decides for its payee: the latest with a mode the owner picked, or else the latest. A category
  -- from one and a mode from another would be a choice the owner never made.
  insert into public.payee_choices as c (
    user_id, direction, payee_key, label, resolution_type, category_id, holding_id, mode
  )
  select distinct on (t.direction, t.payee_key)
         v_uid, t.direction, t.payee_key, coalesce(nullif(trim(t.normalized_merchant), ''), t.payee_key),
         t.resolution_type, e.category_id, case when t.resolution_type = 'investment_debit' then t.holding_id end,
         t.staging_meta ->> 'mode'
  from public.imported_transactions t
  left join public.expense_entries e on t.linked_table = 'expense_entries' and e.id = t.linked_row_id
  where t.user_id = v_uid and t.id = any (v_news)
  order by t.direction, t.payee_key, (t.staging_meta ->> 'mode' is null), t.txn_date desc, t.id desc
  on conflict (user_id, direction, payee_key) do update
  set label = excluded.label, resolution_type = excluded.resolution_type, category_id = excluded.category_id,
      holding_id = excluded.holding_id, mode = coalesce(excluded.mode, c.mode), updated_at = now();

  -- Each SIP learns its payee from the latest of its dates saved now. A date has one SIP debit, as in
  -- `matchSips`, and a top-up of the same amount a few days later is not it. So of all the saved debits on
  -- that date: the payee already known, then the closest to the date, then the earlier one.
  update public.holdings h
  set sip_payee_key = learned.payee_key, updated_at = now()
  from (
    select distinct on (s.id) s.id, t.payee_key
    from public.imported_transactions n
    join public.holdings s on s.user_id = v_uid and s.id = n.holding_id and s.sip_amount_paise = n.amount_paise
    cross join lateral (select public.sip_due(s.sip_day, n.txn_date) as due) d
    join public.imported_transactions t
      on t.user_id = v_uid and t.holding_id = s.id and t.review_status = 'imported'
      and t.amount_paise = s.sip_amount_paise and public.sip_due(s.sip_day, t.txn_date) = d.due
    where n.user_id = v_uid and n.id = any (v_invested) and t.payee_key is not null
    order by s.id, d.due desc, (t.payee_key is not distinct from s.sip_payee_key) desc,
             abs(t.txn_date - d.due), t.txn_date, t.id
  ) learned
  where h.id = learned.id and h.user_id = v_uid and h.sip_payee_key is distinct from learned.payee_key;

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

-- One more argument makes it another function, so the old one has to go.
drop function public.correct_saved_payments(
  uuid, uuid[], public.import_resolution_type, uuid, uuid, text, boolean
);

create function public.correct_saved_payments(
  p_id          uuid,
  p_other_ids   uuid[],
  p_type        public.import_resolution_type,
  p_category_id uuid,
  p_holding_id  uuid,
  p_payee_key   text,
  p_remember    boolean,
  p_mode        text default null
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
    on l.user_id = v_uid
    and l.month = coalesce(e.month, i.month, to_date(t.staging_meta ->> 'month', 'YYYY-MM'),
                           date_trunc('month', t.txn_date::timestamp)::date)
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
      select coalesce(e.month, i.month, to_date(t.staging_meta ->> 'month', 'YYYY-MM'),
                      date_trunc('month', t.txn_date::timestamp)::date) as month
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

    -- Already exactly this, and by the owner's own choice. A mode picked now is what a save after an undo repeats.
    if v_row.staging_meta -> 'chosen' = 'true'::jsonb
      and v_row.resolution_type = p_type
      and v_row.entry_table is not distinct from v_table
      and (p_type <> 'expense' or v_row.entry_category_id = p_category_id)
      and (p_type <> 'investment_debit' or v_row.holding_id = p_holding_id)
    then
      if p_remember and p_mode is not null then
        update public.imported_transactions
        set staging_meta = staging_meta || jsonb_build_object('remember', true, 'remembered', true, 'mode', p_mode)
        where id = v_row.id and user_id = v_uid;
      end if;
      continue;
    end if;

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
        staging_meta           = (coalesce(staging_meta, '{}'::jsonb) - 'month')
                                 || jsonb_build_object('chosen', true, 'remember', p_remember,
                                                       'remembered', p_remember, 'mode', p_mode)
                                 || case when v_table is null
                                      then jsonb_build_object('month', to_char(v_row.entry_month, 'YYYY-MM'))
                                      else '{}'::jsonb end,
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
      user_id, direction, payee_key, label, resolution_type, category_id, holding_id, mode
    )
    values (
      v_uid, 'debit', p_payee_key, v_label, p_type, case when p_type = 'expense' then p_category_id end, v_holding.id,
      p_mode
    )
    on conflict (user_id, direction, payee_key) do update
    set label = excluded.label, resolution_type = excluded.resolution_type, category_id = excluded.category_id,
        holding_id = excluded.holding_id, mode = coalesce(excluded.mode, c.mode), updated_at = now()
    where (c.resolution_type, c.category_id, c.holding_id, c.mode) is distinct from
          (excluded.resolution_type, excluded.category_id, excluded.holding_id, coalesce(excluded.mode, c.mode));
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
  uuid, uuid[], public.import_resolution_type, uuid, uuid, text, boolean, text
) from public, anon;
grant execute on function public.correct_saved_payments(
  uuid, uuid[], public.import_resolution_type, uuid, uuid, text, boolean, text
) to authenticated;

commit;
