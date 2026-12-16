-- Stage 1 go-live check. Run it in the Supabase SQL editor BEFORE applying the 20261216* migrations.
-- It only reads. The result has dates, months and amounts, but no names and no bank text.
--
-- 1  Both checks must say "present". The commit function must start with p_user_id, which is the old one.
--    Anything else means an older migration is missing, or stage 1 is already applied.
-- 2  Row counts, to compare with the backup and again after the migrations.
-- 3  Saved entries whose month is not the month of their bank row. Nothing moves them automatically.
-- 4  Closed months. After stage 1 the database refuses changes to them.
-- 5  Salary rows the old import added as extra credit in a month that already has a salary. The same amount
--    twice means the salary is counted twice. A different amount may be a real second payment.

with entries as (
  select 'monthly_salary' as tbl, id, month, amount_paise from public.monthly_salary
  union all
  select 'additional_credit_entries', id, month, amount_paise from public.additional_credit_entries
  union all
  select 'expense_entries', id, month, amount_paise from public.expense_entries
  union all
  select 'investment_entries', id, month, amount_paise from public.investment_entries
),
wrong_month as (
  select t.txn_date::text as item,
         to_char(e.amount_paise / 100.0, 'FM999999999990.00') || ' in ' || e.tbl
           || ', saved under ' || to_char(e.month, 'YYYY-MM') as detail
  from public.imported_transactions t
  join entries e on e.tbl = t.linked_table and e.id = t.linked_row_id
  where t.review_status = 'imported'
    and e.month <> date_trunc('month', t.txn_date::timestamp)::date
),
salary_twice as (
  select to_char(c.month, 'YYYY-MM') as item,
         to_char(c.amount_paise / 100.0, 'FM999999999990.00') || ' as extra credit, salary is '
           || to_char(s.amount_paise / 100.0, 'FM999999999990.00') as detail
  from public.additional_credit_entries c
  join public.monthly_salary s on s.user_id = c.user_id and s.month = c.month
  where c.source = 'statement_import' and c.description like 'Salary (import): %'
),
report (section, sort, item, detail) as (
  select '1 database', 1, 'unique index on repeated rows',
         case when to_regclass('public.imported_transactions_user_dedup_key_uniq') is null
              then 'MISSING' else 'present' end
  union all
  select '1 database', 2, 'check on linked tables',
         case when exists (select 1 from pg_constraint where conname = 'imported_transactions_linked_table_chk')
              then 'present' else 'MISSING' end
  union all
  select '1 database', 3, 'commit function',
         coalesce(string_agg(pg_get_function_identity_arguments(p.oid), ' AND '), 'MISSING')
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname = 'commit_statement_import_batch'

  union all select '2 rows', 1, 'monthly_salary', count(*)::text from public.monthly_salary
  union all select '2 rows', 2, 'additional_credit_entries', count(*)::text from public.additional_credit_entries
  union all select '2 rows', 3, 'expense_entries', count(*)::text from public.expense_entries
  union all select '2 rows', 4, 'investment_entries', count(*)::text from public.investment_entries
  union all select '2 rows', 5, 'import_batches', count(*)::text from public.import_batches
  union all select '2 rows', 6, 'imported_transactions', count(*)::text from public.imported_transactions

  union all select '3 saved under another month', 1, item, detail from wrong_month
  union all select '3 saved under another month', 1, 'none', '' where not exists (select 1 from wrong_month)

  union all select '4 closed months', 1, to_char(month, 'YYYY-MM'), '' from public.month_locks
  union all select '4 closed months', 1, 'none', '' where not exists (select 1 from public.month_locks)

  union all select '5 salary also added as extra credit', 1, item, detail from salary_twice
  union all select '5 salary also added as extra credit', 1, 'none', '' where not exists (select 1 from salary_twice)
)
select section, item, detail
from report
order by section, sort, item, detail;
