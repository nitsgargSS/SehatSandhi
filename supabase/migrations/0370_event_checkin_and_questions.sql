-- ============================================================================
-- 0370 — Doctors' meet: check-in at the door, and the question wall
-- ============================================================================
-- AFTER 0369. Safe to re-run. SANDBOX FIRST.
--
-- CHECK-IN   event_leads.checked_in_at. Admins tick people in, or add a walk-in on the spot.
-- QUESTIONS  attendees send a question from their phone (event-question function, service key); an admin
--            decides which ones go on the big screen. The wall page reads only the ones marked shown or
--            answered, through a public function that returns the question and a first name, nothing else.
-- ============================================================================
alter table event_leads add column if not exists checked_in_at timestamptz;

create table if not exists event_questions (
  id uuid primary key default gen_random_uuid(),
  event text not null default 'doctors-meet',
  created_at timestamptz not null default now(),
  name text,
  question text not null check (char_length(question) between 3 and 400),
  status text not null default 'new' check (status in ('new', 'shown', 'answered', 'hidden')),
  ip_hash text
);
create index if not exists event_questions_event_idx on event_questions (event, created_at desc);
alter table event_questions enable row level security;
revoke all on event_questions from anon, authenticated;

create or replace function sehat_admin_event_checkin(p_id uuid, p_in boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  update event_leads set checked_in_at = case when p_in then coalesce(checked_in_at, now()) else null end,
                         attending = case when p_in then 'yes' else attending end, updated_at = now()
   where id = p_id;
end $$;

-- A walk-in who gives their details at the desk (the admin ticks that they agree to be contacted).
create or replace function sehat_admin_event_walkin(p_name text, p_phone text, p_speciality text default null,
                                                    p_clinic text default null, p_guests int default 0)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare v_ten text; v_id uuid;
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  v_ten := sehat_norm_phone(p_phone);
  if v_ten is null then raise exception 'Please give a 10-digit Indian mobile number.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'Please give a name.' using errcode = '22023'; end if;
  insert into event_leads (event, name, phone, speciality, clinic_name, guests, attending, consent, source, checked_in_at)
  values ('doctors-meet', left(btrim(p_name), 100), '91' || v_ten, nullif(left(btrim(coalesce(p_speciality, '')), 80), ''),
          nullif(left(btrim(coalesce(p_clinic, '')), 120), ''), least(greatest(coalesce(p_guests, 0), 0), 20), 'yes', true, 'walkin', now())
  on conflict (event, phone) do update set checked_in_at = coalesce(event_leads.checked_in_at, now()), attending = 'yes', updated_at = now()
  returning id into v_id;
  return v_id;
end $$;

create or replace function sehat_admin_event_questions(p_event text default 'doctors-meet')
returns setof event_questions language plpgsql stable security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  return query select * from event_questions where event = p_event order by created_at desc limit 500;
end $$;

create or replace function sehat_admin_event_question_set(p_id uuid, p_status text)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  if p_status not in ('new', 'shown', 'answered', 'hidden') then raise exception 'Unknown status.' using errcode = '22023'; end if;
  update event_questions set status = p_status where id = p_id;
end $$;

-- What the big screen reads: only questions an admin chose to show, with the asker's first name.
create or replace function sehat_event_wall(p_event text default 'doctors-meet')
returns table (id uuid, first_name text, question text, status text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select q.id, nullif(split_part(btrim(coalesce(q.name, '')), ' ', 1), ''), q.question, q.status, q.created_at
    from event_questions q
   where q.event = p_event and q.status in ('shown', 'answered')
   order by q.created_at desc limit 30;
$$;

revoke all on function sehat_admin_event_checkin(uuid, boolean) from public, anon;
revoke all on function sehat_admin_event_walkin(text, text, text, text, int) from public, anon;
revoke all on function sehat_admin_event_questions(text) from public, anon;
revoke all on function sehat_admin_event_question_set(uuid, text) from public, anon;
grant execute on function sehat_admin_event_checkin(uuid, boolean) to authenticated;
grant execute on function sehat_admin_event_walkin(text, text, text, text, int) to authenticated;
grant execute on function sehat_admin_event_questions(text) to authenticated;
grant execute on function sehat_admin_event_question_set(uuid, text) to authenticated;
grant execute on function sehat_event_wall(text) to anon, authenticated;

notify pgrst, 'reload schema';
