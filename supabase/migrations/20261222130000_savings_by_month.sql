-- Savings carried over, worked out from the saved rows on every read. Nothing is stored, so an undo, a correction
-- or a new upload shows at once. It replaces month close (owner's decision, 2026-12-22).
--
-- leftover of a month = salary + additional credits − investments − expenses of that month
-- savings at the end  = starting balance + the leftovers of every finished month so far
--
-- The starting balance is the opening balance of the earliest statement still uploaded, in the month that statement
-- starts. A file without one gives the balance just before its first row. With neither, savings start at 0 from the
-- first month with ledger rows. Savings are not re-anchored to later statements: the bank check of each month says
-- why the account's own movement differs from the leftover, and these always add up:
--
--   bank in − bank out = (leftover − manual) + own transfers + left out + waiting + unaccounted
--
-- `manual` is the net of ledger rows no bank row accounts for (typed by hand). `unaccounted` should be 0; a salary
-- typed by hand that the statement disagrees with is one reason it is not. All amounts are net: credits − debits.
-- The month in progress (Asia/Kolkata) shows its leftover so far and is not added to savings until it is over.

begin;

create or replace function public.savings_by_month(p_at timestamptz default now())
returns table (
  month               date,
  money_in_paise      bigint,
  money_out_paise     bigint,
  leftover_paise      bigint,
  savings_start_paise bigint,
  savings_end_paise   bigint,
  in_progress         boolean,
  starts_on           date,
  has_statement       boolean,
  bank_in_paise       bigint,
  bank_out_paise      bigint,
  own_transfers_paise bigint,
  left_out_paise      bigint,
  waiting_paise       bigint,
  manual_paise        bigint,
  unaccounted_paise   bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  with
  today as (
    select date_trunc('month', p_at at time zone 'Asia/Kolkata')::date as month
  ),
  -- Every upload still there, with the days it covers. Older uploads may have no dates: their rows give them.
  batches as (
    select b.id, b.opening_balance_paise,
           coalesce(b.statement_from, r.first_day) as first_day,
           coalesce(b.statement_to, r.last_day, b.statement_from) as last_day
    from public.import_batches b
    left join lateral (
      select min(t.txn_date) as first_day, max(t.txn_date) as last_day
      from public.imported_transactions t
      where t.batch_id = b.id
    ) r on true
    where b.user_id = auth.uid()
  ),
  first_batch as (
    select * from batches
    where first_day is not null
    order by first_day, opening_balance_paise is null, id
    limit 1
  ),
  -- The first batch's rows on its first day, each with the balance just before it. The bank does not say which
  -- came first that day: it is the one whose "before" is not the balance after another row of the day.
  first_day_rows as (
    select t.closing_balance_paise,
           t.closing_balance_paise + case t.direction when 'credit' then -t.amount_paise else t.amount_paise end
             as before_paise
    from public.imported_transactions t
    join first_batch f on t.batch_id = f.id
    where t.closing_balance_paise is not null
      and t.txn_date = (select min(x.txn_date) from public.imported_transactions x where x.batch_id = f.id)
  ),
  balance_before_first_row as (
    select r.before_paise
    from first_day_rows r
    where not exists (select 1 from first_day_rows o where o.closing_balance_paise = r.before_paise)
    order by r.before_paise
    limit 1
  ),
  known_start as (
    select date_trunc('month', f.first_day)::date as month,
           coalesce(f.opening_balance_paise, (select before_paise from balance_before_first_row)) as balance,
           f.first_day as starts_on
    from first_batch f
  ),
  -- Ledger rows, signed. A salary is the bank's when a saved bank row set it, or confirmed or kept it.
  ledger as (
    select s.month, s.amount_paise as money_in, 0::bigint as money_out,
           not exists (
             select 1 from public.imported_transactions t
             where t.user_id = s.user_id and t.review_status = 'imported'
               and (
                 (t.linked_table = 'monthly_salary' and t.linked_row_id = s.id)
                 or (t.resolution_type = 'salary_credit'
                     and t.staging_meta ->> 'salary_outcome' in ('confirmed', 'kept')
                     and date_trunc('month', t.txn_date::timestamp)::date = s.month)
               )
           ) as manual
    from public.monthly_salary s
    where s.user_id = auth.uid()
    union all
    select c.month, c.amount_paise, 0, c.source = 'manual'
    from public.additional_credit_entries c
    where c.user_id = auth.uid()
    union all
    select i.month, 0, i.amount_paise, i.source = 'manual'
    from public.investment_entries i
    where i.user_id = auth.uid()
    union all
    select e.month, 0, e.amount_paise, e.source = 'manual'
    from public.expense_entries e
    where e.user_id = auth.uid()
  ),
  start as (
    select k.month, k.balance, k.starts_on from known_start k where k.balance is not null
    union all
    select coalesce((select min(l.month) from ledger l), (select k.month from known_start k)), 0, null::date
    where not exists (select 1 from known_start k where k.balance is not null)
  ),
  months as (
    select m::date as month
    from start s, today d, generate_series(s.month, d.month, interval '1 month') m
    where s.month is not null
  ),
  totals as (
    select m.month,
           coalesce(sum(l.money_in), 0)::bigint as money_in,
           coalesce(sum(l.money_out), 0)::bigint as money_out,
           coalesce(sum(l.money_in - l.money_out) filter (where l.manual), 0)::bigint as manual
    from months m
    left join ledger l on l.month = m.month
    group by m.month
  ),
  -- The bank's side, by the month of each row's date. A repeat of a row already uploaded is not counted twice.
  bank as (
    select date_trunc('month', t.txn_date::timestamp)::date as month,
           sum(t.amount_paise) filter (where t.direction = 'credit') as bank_in,
           sum(t.amount_paise) filter (where t.direction = 'debit') as bank_out,
           sum(n.net) filter (where t.review_status in ('skipped', 'ignored') and t.resolution_type = 'own_transfer')
             as own_transfers,
           sum(n.net) filter (where t.review_status in ('skipped', 'ignored') and t.resolution_type <> 'own_transfer')
             as left_out,
           sum(n.net) filter (where t.review_status = 'pending') as waiting
    from public.imported_transactions t
    cross join lateral (
      select case t.direction when 'credit' then t.amount_paise else -t.amount_paise end as net
    ) n
    where t.user_id = auth.uid() and t.review_status <> 'duplicate'
    group by 1
  ),
  covered as (
    select distinct m::date as month
    from batches b, generate_series(date_trunc('month', b.first_day), date_trunc('month', b.last_day), interval '1 month') m
    where b.first_day is not null
  ),
  per_month as (
    select t.month, t.money_in, t.money_out, t.money_in - t.money_out as leftover, t.manual,
           t.month = d.month as in_progress,
           coalesce(b.bank_in, 0)::bigint as bank_in,
           coalesce(b.bank_out, 0)::bigint as bank_out,
           coalesce(b.own_transfers, 0)::bigint as own_transfers,
           coalesce(b.left_out, 0)::bigint as left_out,
           coalesce(b.waiting, 0)::bigint as waiting,
           exists (select 1 from covered c where c.month = t.month) or b.month is not null as has_statement
    from totals t
    cross join today d
    left join bank b on b.month = t.month
  )
  select p.month,
         p.money_in,
         p.money_out,
         p.leftover,
         s.balance + coalesce(sum(p.leftover) over earlier, 0)::bigint,
         s.balance + coalesce(sum(p.leftover) over earlier, 0)::bigint + case when p.in_progress then 0 else p.leftover end,
         p.in_progress,
         s.starts_on,
         p.has_statement,
         p.bank_in,
         p.bank_out,
         p.own_transfers,
         p.left_out,
         p.waiting,
         p.manual,
         (p.bank_in - p.bank_out) - (p.leftover - p.manual) - p.own_transfers - p.left_out - p.waiting
  from per_month p
  cross join start s
  window earlier as (order by p.month rows between unbounded preceding and 1 preceding)
  order by p.month;
$$;

revoke all on function public.savings_by_month(timestamptz) from public, anon;
grant execute on function public.savings_by_month(timestamptz) to authenticated;

commit;
