-- ============================================================================
-- 0367 — Doctors' meet: registrations and the survey (one row per doctor)
-- ============================================================================
-- AFTER 0366. Safe to re-run. SANDBOX FIRST.
-- A doctor registers (and answers a short survey) on /meet. The row is written by the event-register
-- edge function with the service key; nobody can read the table directly. The admin dashboard reads
-- it through admin-only functions. A doctor who fills the form again with the same mobile updates
-- their row (one row per mobile per event).
-- ============================================================================
create table if not exists event_leads (
  id uuid primary key default gen_random_uuid(),
  event text not null default 'doctors-meet',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  name text not null,
  phone text not null,                 -- 91XXXXXXXXXX
  email text,
  speciality text,
  clinic_name text,
  city text,
  doctors int check (doctors is null or doctors between 0 and 500),
  staff int check (staff is null or staff between 0 and 5000),
  beds int check (beds is null or beds between 0 and 5000),
  current_system text check (current_system is null or current_system in ('none', 'paper', 'software')),
  system_name text,
  years_using int check (years_using is null or years_using between 0 and 60),
  rate_ease int check (rate_ease is null or rate_ease between 1 and 5),
  rate_speed int check (rate_speed is null or rate_speed between 1 and 5),
  rate_support int check (rate_support is null or rate_support between 1 and 5),
  rate_price int check (rate_price is null or rate_price between 1 and 5),
  gaps text[] not null default '{}',
  gaps_other text,
  wishes text,
  interests text[] not null default '{}',
  question text,
  consent boolean not null default false,
  lang text,
  ip_hash text,
  status text not null default 'new' check (status in ('new', 'contacted', 'demo_booked', 'setup_ready', 'trial_started', 'not_interested')),
  notes text,
  constraint event_leads_one_per_phone unique (event, phone)
);
create index if not exists event_leads_event_idx on event_leads (event, created_at desc);
alter table event_leads enable row level security;
revoke all on event_leads from anon, authenticated;

create or replace function sehat_admin_event_leads(p_event text default 'doctors-meet')
returns setof event_leads language plpgsql stable security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  return query select * from event_leads where event = p_event order by created_at desc limit 2000;
end $$;
revoke all on function sehat_admin_event_leads(text) from public, anon;
grant execute on function sehat_admin_event_leads(text) to authenticated;

create or replace function sehat_admin_event_lead_update(p_id uuid, p_status text, p_notes text default null)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  if p_status not in ('new', 'contacted', 'demo_booked', 'setup_ready', 'trial_started', 'not_interested') then
    raise exception 'Unknown status.' using errcode = '22023';
  end if;
  update event_leads set status = p_status, notes = coalesce(left(p_notes, 2000), notes), updated_at = now() where id = p_id;
end $$;
revoke all on function sehat_admin_event_lead_update(uuid, text, text) from public, anon;
grant execute on function sehat_admin_event_lead_update(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
