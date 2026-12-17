-- Holdings (what the owner has invested in) and remembered payees (how the owner sorted them before).
-- Both are reference data. Money still lives only in the ledger tables.

begin;

-- region holdings

create table public.holdings (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null references public.profiles (id) on delete cascade,
  type                   text not null check (type in ('fund', 'fd', 'gold', 'other')),
  name                   text not null check (trim(name) <> ''),
  scheme_code            text,
  -- A SIP is an amount and a day. Stopping it clears both.
  sip_amount_paise       bigint check (sip_amount_paise > 0),
  sip_day                smallint check (sip_day between 1 and 31),
  -- Who the bank says is paid for this SIP, learned when the owner saves the first one.
  sip_payee_key          text,
  principal_paise        bigint check (principal_paise > 0),
  rate_bps               integer check (rate_bps > 0),
  start_date             date,
  maturity_date          date,
  interest_paid_out      boolean not null default false,
  purity                 text check (purity in ('24K', '22K', '18K')),
  -- What the owner already had. Entries dated on or before `opening_as_of` are part of it.
  opening_units          numeric(18, 3) check (opening_units >= 0),
  opening_grams          numeric(12, 4) check (opening_grams >= 0),
  opening_invested_paise bigint check (opening_invested_paise >= 0),
  opening_as_of          date,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (user_id, id),
  constraint holdings_fund_code_chk check (type <> 'fund' or nullif(trim(scheme_code), '') is not null),
  constraint holdings_fd_terms_chk check (
    type <> 'fd'
    or (principal_paise is not null and rate_bps is not null and start_date is not null and maturity_date is not null
        and maturity_date > start_date)
  ),
  constraint holdings_sip_chk check (
    (sip_amount_paise is null) = (sip_day is null) and (sip_amount_paise is null or type = 'fund')
  ),
  constraint holdings_opening_chk check (
    opening_as_of is not null
    or (opening_units is null and opening_grams is null and opening_invested_paise is null)
  )
);

alter table public.holdings enable row level security;
create policy "holdings_all_own" on public.holdings for all using (auth.uid() = user_id);

-- endregion
-- region remembered payees

alter table public.categories add constraint categories_user_id_id_key unique (user_id, id);

create table public.payee_choices (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles (id) on delete cascade,
  direction       text not null check (direction in ('credit', 'debit')),
  payee_key       text not null check (payee_key <> ''),
  label           text not null,
  resolution_type public.import_resolution_type not null,
  category_id     uuid,
  holding_id      uuid,
  updated_at      timestamptz not null default now(),
  unique (user_id, direction, payee_key),
  foreign key (user_id, category_id) references public.categories (user_id, id) on delete cascade,
  foreign key (user_id, holding_id) references public.holdings (user_id, id) on delete cascade,
  constraint payee_choices_type_chk check (resolution_type not in ('pending', 'salary_credit')),
  constraint payee_choices_category_chk check ((resolution_type = 'expense') = (category_id is not null)),
  constraint payee_choices_holding_chk check (
    holding_id is null or resolution_type in ('investment_debit', 'investment')
  )
);

alter table public.payee_choices enable row level security;
create policy "payee_choices_all_own" on public.payee_choices for all using (auth.uid() = user_id);

-- endregion
-- region links from entries and statement rows

-- No `on delete`: a holding in use cannot go, and `delete_holding` clears the statement rows itself.
alter table public.investment_entries
  add column holding_id uuid,
  add constraint investment_entries_holding_fk
    foreign key (user_id, holding_id) references public.holdings (user_id, id);

alter table public.imported_transactions
  add column holding_id uuid,
  add column payee_key text,
  add constraint imported_transactions_holding_fk
    foreign key (user_id, holding_id) references public.holdings (user_id, id);

create index investment_entries_holding_idx
  on public.investment_entries (user_id, holding_id) where holding_id is not null;
create index imported_transactions_holding_idx
  on public.imported_transactions (user_id, holding_id) where holding_id is not null;

-- endregion
-- region delete functions

create function public.delete_holding(p_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_holding public.holdings;
  v_entries int;
begin
  -- A save may be linking entries to this holding right now.
  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  select * into v_holding from public.holdings where id = p_id and user_id = v_uid for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  select count(*) into v_entries from public.investment_entries where user_id = v_uid and holding_id = p_id;
  if v_entries > 0 then
    return jsonb_build_object('status', 'in_use', 'entries', v_entries);
  end if;

  update public.imported_transactions set holding_id = null where user_id = v_uid and holding_id = p_id;
  delete from public.payee_choices where user_id = v_uid and holding_id = p_id;
  delete from public.holdings where id = p_id and user_id = v_uid;

  insert into public.audit_events (user_id, entity_type, entity_id, action, old_value_json)
  values (v_uid, 'holdings', p_id, 'holding_deleted', to_jsonb(v_holding));

  return jsonb_build_object('status', 'deleted');
end;
$$;

revoke all on function public.delete_holding(uuid) from public, anon;
grant execute on function public.delete_holding(uuid) to authenticated;

create function public.delete_payee_choice(p_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_choice public.payee_choices;
begin
  delete from public.payee_choices where id = p_id and user_id = v_uid returning * into v_choice;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  insert into public.audit_events (user_id, entity_type, entity_id, action, old_value_json)
  values (v_uid, 'payee_choices', p_id, 'payee_choice_deleted', to_jsonb(v_choice));

  return jsonb_build_object('status', 'deleted');
end;
$$;

revoke all on function public.delete_payee_choice(uuid) from public, anon;
grant execute on function public.delete_payee_choice(uuid) to authenticated;

-- endregion
-- region categories

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  display_name text;
begin
  display_name := coalesce(
    nullif(trim(new.raw_user_meta_data->>'user_name'), ''),
    nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
    null
  );

  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, display_name)
  on conflict (id) do update
    set
      email = excluded.email,
      full_name = coalesce(public.profiles.full_name, excluded.full_name),
      updated_at = now();

  insert into public.categories (user_id, name, is_expense)
  select new.id, c.name, true
  from unnest(array[
    'Food', 'Travel', 'Rent', 'Utilities', 'Shopping', 'Health', 'Entertainment', 'Subscriptions', 'Insurance',
    'Loan EMI', 'Credit card', 'Cash', 'Bank charges', 'Other'
  ]) as c (name)
  on conflict (user_id, name) do nothing;

  return new;
end;
$$;

-- "Transport" becomes "Travel" and keeps its expenses, unless the user already has a Travel.
update public.categories c
set name = 'Travel'
where c.id = (
    select t.id from public.categories t
    where t.user_id = c.user_id and lower(t.name) = 'transport'
    order by (t.name = 'Transport') desc, t.created_at, t.id
    limit 1
  )
  and not exists (select 1 from public.categories t where t.user_id = c.user_id and lower(t.name) = 'travel');

insert into public.categories (user_id, name, is_expense)
select p.id, c.name, true
from public.profiles p
cross join unnest(array[
  'Food', 'Travel', 'Rent', 'Utilities', 'Shopping', 'Health', 'Entertainment', 'Subscriptions', 'Insurance',
  'Loan EMI', 'Credit card', 'Cash', 'Bank charges', 'Other'
]) as c (name)
where not exists (
  select 1 from public.categories x where x.user_id = p.id and lower(x.name) = lower(c.name)
);

-- endregion

commit;
