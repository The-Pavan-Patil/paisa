-- Closing a month happens in one transaction under the owner's lock, and every ledger write waits for that lock.
-- Before, the app read the totals, inserted the carry-forward and locked the month as separate requests, so an
-- expense saved in between was missed, and two months closed together could lose money.

begin;

-- region ledger writes wait for the per-user lock, the same one imports take

create or replace function public.assert_month_open()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_month_column text   := case when tg_table_name = 'carry_forward_entries' then 'destination_month' else 'month' end;
  -- Changing only these does not change anything the month shows.
  v_harmless     text[] := array['updated_at', 'imported_transaction_id'];
  v_old          jsonb;
  v_new          jsonb;
  v_closed       date;
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new); end if;

  if tg_table_name = 'investment_entries' then
    v_harmless := array_append(v_harmless, 'current_value_paise');
  end if;

  if tg_op = 'UPDATE' and (v_old - v_harmless) = (v_new - v_harmless) then
    return new;
  end if;

  -- Wait for a month close or an import that is running for this user. Re-entrant: a function that holds it is not held up.
  perform pg_advisory_xact_lock(
    hashtextextended('statement_import:' || (coalesce(v_new, v_old) ->> 'user_id'), 0)
  );

  select min(l.month) into v_closed
  from (
    select r.entry ->> 'user_id' as user_id, r.entry ->> v_month_column as month
    from (values (v_old), (v_new)) as r (entry)
    where r.entry is not null
  ) e
  join public.month_locks l
    on l.user_id = e.user_id::uuid
   and l.month = date_trunc('month', e.month::timestamp)::date
  -- When an account is deleted its profile goes first. Let the rest of its rows follow.
  join public.profiles p on p.id = l.user_id;

  if v_closed is not null then
    raise exception 'month_closed:%', to_char(v_closed, 'YYYY-MM');
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function public.assert_month_open() from public, anon;
grant execute on function public.assert_month_open() to authenticated;

create or replace function public.reopen_months_from(p_month date)
returns date[]
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_months   date[];
  v_month    date;
  v_carry_id uuid;
  v_amount   bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  select array_agg(month order by month) into v_months
  from public.month_locks
  where user_id = v_uid and month >= p_month;

  if v_months is null or v_months[1] <> p_month then
    return '{}';
  end if;

  -- Every lock goes first: a carry-forward sits in the next month, which may be closed too.
  delete from public.month_locks where user_id = v_uid and month = any (v_months);

  foreach v_month in array v_months loop
    delete from public.carry_forward_entries
    where user_id = v_uid and origin_month = v_month
    returning id, amount_paise into v_carry_id, v_amount;

    insert into public.audit_events (user_id, entity_type, action, old_value_json)
    values (
      v_uid, 'month', 'month_reopened',
      jsonb_build_object('month', v_month, 'carry_forward_id', v_carry_id, 'amount_paise', v_amount)
    );
  end loop;

  return v_months;
end;
$$;

revoke all on function public.reopen_months_from(date) from public, anon;
grant execute on function public.reopen_months_from(date) to authenticated;

-- endregion

-- region close a month

-- remaining = salary + additional credits + carry-forward in − investments − expenses. The carry-in may be negative.
-- If the next month is already closed, the carry-forward insert is refused with `month_closed:YYYY-MM`.
create or replace function public.close_month(p_month date)
returns table (carry_forward_id uuid, destination_month date, amount_paise bigint)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_variable
declare
  v_uid       uuid := auth.uid();
  v_month     date := date_trunc('month', p_month)::date;
  v_next      date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_carry_id  uuid;
  v_amount    bigint;
  v_remaining bigint;
begin
  if v_uid is null then
    raise exception 'not_signed_in';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  v_remaining :=
      coalesce((select s.amount_paise from public.monthly_salary s where s.user_id = v_uid and s.month = v_month), 0)
    + coalesce((select sum(c.amount_paise) from public.additional_credit_entries c where c.user_id = v_uid and c.month = v_month), 0)
    + coalesce((select f.amount_paise from public.carry_forward_entries f where f.user_id = v_uid and f.destination_month = v_month), 0)
    - coalesce((select sum(i.amount_paise) from public.investment_entries i where i.user_id = v_uid and i.month = v_month), 0)
    - coalesce((select sum(e.amount_paise) from public.expense_entries e where e.user_id = v_uid and e.month = v_month), 0);

  select f.id, f.amount_paise into v_carry_id, v_amount
  from public.carry_forward_entries f
  where f.user_id = v_uid and f.origin_month = v_month;

  if v_carry_id is not null then
    insert into public.month_locks (user_id, month, locked_by, reason)
    values (v_uid, v_month, v_uid, 'month_close')
    on conflict (user_id, month) do nothing;

    insert into public.audit_events (user_id, entity_type, entity_id, action, new_value_json)
    values (v_uid, 'carry_forward_entries', v_carry_id, 'month_close_idempotent',
            jsonb_build_object('remainingBalancePaise', v_remaining));

    return query select v_carry_id, v_next, v_amount;
    return;
  end if;

  insert into public.carry_forward_entries as cf (user_id, origin_month, destination_month, amount_paise)
  values (v_uid, v_month, v_next, v_remaining)
  returning cf.id, cf.amount_paise into v_carry_id, v_amount;

  insert into public.month_locks (user_id, month, locked_by, reason)
  values (v_uid, v_month, v_uid, 'month_close')
  on conflict (user_id, month) do update
    set locked_by = excluded.locked_by, reason = excluded.reason;

  insert into public.audit_events (user_id, entity_type, entity_id, action, new_value_json)
  values (v_uid, 'month', null, 'month_closed',
          jsonb_build_object('month', v_month, 'carry_forward_id', v_carry_id, 'amount_paise', v_amount));

  return query select v_carry_id, v_next, v_amount;
end;
$$;

revoke all on function public.close_month(date) from public, anon;
grant execute on function public.close_month(date) to authenticated;

-- endregion

commit;
