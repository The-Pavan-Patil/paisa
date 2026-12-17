-- Closed months are enforced here, not in the app: nothing the month shows can be added, changed or
-- removed until it is reopened. This covers imports, hand entry, undo and anything added later.

begin;

-- region trigger: refuse changes to a closed month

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

create trigger monthly_salary_month_open
  before insert or update or delete on public.monthly_salary
  for each row execute function public.assert_month_open();

create trigger additional_credit_entries_month_open
  before insert or update or delete on public.additional_credit_entries
  for each row execute function public.assert_month_open();

create trigger expense_entries_month_open
  before insert or update or delete on public.expense_entries
  for each row execute function public.assert_month_open();

create trigger investment_entries_month_open
  before insert or update or delete on public.investment_entries
  for each row execute function public.assert_month_open();

create trigger carry_forward_entries_month_open
  before insert or update or delete on public.carry_forward_entries
  for each row execute function public.assert_month_open();

-- endregion

-- region reopen: a month and every later closed month, because their carry-forward depends on it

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

commit;
