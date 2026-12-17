-- Stage 2A go-live check. Run it in the Supabase SQL editor BEFORE applying the 20261217* migrations.
-- It only reads. The result has counts and one total, but no names, no dates and no bank text.
--
-- 1  Stage 1 must say "applied" and stage 2A "not applied". Anything else: stop.
-- 2  "Transport" becomes "Travel". A user who already has both keeps both, and their old Transport expenses
--    stay under Transport.
-- 3  Rows uploaded but not saved, by the type stage 1 gave them. They are sorted again when the upload is
--    opened, so many of them will ask for a category or a holding.
-- 4  Investments saved before holdings existed. They stay as they are and count in the totals. Linking them
--    to a holding comes in stage 4.

with waiting as (
  select resolution_type::text as item, count(*)::text as detail
  from public.imported_transactions
  where review_status = 'pending'
  group by resolution_type
),
report (section, sort, item, detail) as (
  select '1 database', 1, 'stage 1',
         case when to_regprocedure('public.commit_statement_import_batch(uuid,uuid[],jsonb)') is not null
               and to_regprocedure('public.stage_statement_import(jsonb,jsonb)') is not null
               and to_regprocedure('public.undo_statement_import_batch(uuid)') is not null
               and to_regprocedure('public.delete_statement_import_batch(uuid)') is not null
               and to_regprocedure('public.reopen_months_from(date)') is not null
              then 'applied' else 'MISSING' end
  union all
  select '1 database', 2, 'stage 2A',
         case when to_regclass('public.holdings') is null then 'not applied' else 'APPLIED' end

  union all
  select '2 categories', 1, 'users with both Transport and Travel', count(*)::text
  from public.profiles p
  where exists (select 1 from public.categories c where c.user_id = p.id and lower(c.name) = 'transport')
    and exists (select 1 from public.categories c where c.user_id = p.id and lower(c.name) = 'travel')

  union all select '3 waiting rows', 1, item, detail from waiting
  union all select '3 waiting rows', 1, 'none', '' where not exists (select 1 from waiting)

  union all
  -- Read through json, because the column does not exist before stage 2A.
  select '4 investments', 1, 'without a holding',
         count(*)::text || ', worth ' || to_char(coalesce(sum(e.amount_paise), 0) / 100.0, 'FM999999999990.00')
  from public.investment_entries e
  where to_jsonb(e) ->> 'holding_id' is null
)
select section, item, detail
from report
order by section, sort, item, detail;
