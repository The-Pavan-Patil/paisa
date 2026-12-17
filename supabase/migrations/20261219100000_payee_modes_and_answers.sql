-- What AI sorting needs to store: "Always" or "Ask each time" for a remembered payee, what the model
-- answered about a payee, the owner's switch, and the account holder's name from the statement, so that it
-- can be kept out of what is sent.

begin;

alter table public.profiles add column ai_sorting boolean not null default false;
alter table public.import_batches add column account_holder text;

-- Null means the owner has not picked one. Payees remembered before this were always applied.
alter table public.payee_choices
  add column mode text constraint payee_choices_mode_check check (mode in ('always', 'ask'));
update public.payee_choices set mode = 'always';

-- region answers

-- Only for money out. 'removed' means the owner removed the payee in Settings: never ask about it again.
create table public.payee_answers (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  payee_key   text not null check (payee_key <> ''),
  label       text not null,
  kind        text not null check (kind in ('category', 'investment', 'own_transfer', 'cannot_tell', 'removed')),
  category_id uuid,
  confidence  numeric(5, 4) check (confidence between 0 and 1),
  model       text,
  created_at  timestamptz not null default now(),
  unique (user_id, payee_key),
  foreign key (user_id, category_id) references public.categories (user_id, id) on delete cascade,
  constraint payee_answers_category_chk check ((kind = 'category') = (category_id is not null))
);

alter table public.payee_answers enable row level security;
create policy "payee_answers_all_own" on public.payee_answers for all using (auth.uid() = user_id);
grant select, insert, update, delete on public.payee_answers to authenticated, service_role;

-- endregion
-- region payees in Settings

create function public.set_payee_mode(p_direction text, p_payee_key text, p_mode text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if p_mode is null or p_mode not in ('always', 'ask') then
    raise exception 'unsupported_mode';
  end if;

  -- A save may be remembering this payee right now.
  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  update public.payee_choices
  set mode = p_mode, updated_at = now()
  where user_id = v_uid and direction = p_direction and payee_key = p_payee_key;

  if not found and p_direction = 'debit' then
    -- Only the model has sorted this payee. Picking a mode makes its answer the owner's own choice.
    insert into public.payee_choices (
      user_id, direction, payee_key, label, resolution_type, category_id, mode
    )
    select v_uid, 'debit', a.payee_key, a.label,
           case a.kind when 'category' then 'expense' when 'investment' then 'investment_debit' else a.kind
             end::public.import_resolution_type,
           a.category_id, p_mode
    from public.payee_answers a
    where a.user_id = v_uid and a.payee_key = p_payee_key and a.kind in ('category', 'investment', 'own_transfer');
  end if;

  return jsonb_build_object('status', case when found then 'saved' else 'not_found' end);
end;
$$;

revoke all on function public.set_payee_mode(text, text, text) from public, anon;
grant execute on function public.set_payee_mode(text, text, text) to authenticated;

create function public.forget_payee(p_direction text, p_payee_key text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_choice public.payee_choices;
  v_answer public.payee_answers;
begin
  perform pg_advisory_xact_lock(hashtextextended('statement_import:' || v_uid::text, 0));

  delete from public.payee_choices
  where user_id = v_uid and direction = p_direction and payee_key = p_payee_key
  returning * into v_choice;

  if p_direction = 'debit' then
    delete from public.payee_answers
    where user_id = v_uid and payee_key = p_payee_key and (kind <> 'removed' or v_choice.id is not null)
    returning * into v_answer;
  end if;

  if v_choice.id is null and v_answer.id is null then
    return jsonb_build_object('status', 'not_found');
  end if;

  if p_direction = 'debit' then
    insert into public.payee_answers (user_id, payee_key, label, kind)
    values (v_uid, p_payee_key, coalesce(v_choice.label, v_answer.label), 'removed');
  end if;

  insert into public.audit_events (user_id, entity_type, entity_id, action, old_value_json)
  values (
    v_uid,
    case when v_choice.id is not null then 'payee_choices' else 'payee_answers' end,
    coalesce(v_choice.id, v_answer.id),
    'payee_forgotten',
    jsonb_build_object(
      'choice', case when v_choice.id is not null then to_jsonb(v_choice) end,
      'answer', case when v_answer.id is not null then to_jsonb(v_answer) end
    )
  );

  return jsonb_build_object('status', 'forgotten');
end;
$$;

revoke all on function public.forget_payee(text, text) from public, anon;
grant execute on function public.forget_payee(text, text) to authenticated;

-- `forget_payee` takes its place.
drop function public.delete_payee_choice(uuid);

-- endregion

commit;
