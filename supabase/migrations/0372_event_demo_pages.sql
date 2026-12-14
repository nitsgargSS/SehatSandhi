-- ============================================================================
-- 0372 — Doctors' meet: an open demo page per registered doctor
-- ============================================================================
-- AFTER 0371. Safe to re-run. SANDBOX FIRST.
--
-- Each registration gets a private link token. /demo/<token> shows that doctor's clinic as a demo with sample
-- patients: no login and no OTP, nothing saved. The page reads only what the doctor typed about their own
-- clinic (name, clinic, speciality, city, beds) through sehat_event_demo(token); never the mobile or email.
-- A real account is created only when the doctor decides to start registration ("make it live").
-- ============================================================================
alter table event_leads add column if not exists demo_token text;
update event_leads set demo_token = substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 20) where demo_token is null;
alter table event_leads alter column demo_token set default substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 20);
alter table event_leads alter column demo_token set not null;
create unique index if not exists event_leads_demo_token_idx on event_leads (demo_token);

create or replace function sehat_event_demo(p_token text)
returns table (doctor text, clinic text, speciality text, city text, beds int, vertical text)
language sql stable security definer set search_path = public as $$
  select 'Dr. ' || regexp_replace(btrim(l.name), '^dr\.?\s+', '', 'i'),
         coalesce(nullif(btrim(l.clinic_name), ''), 'Dr. ' || regexp_replace(btrim(l.name), '^dr\.?\s+', '', 'i') || '''s Clinic'),
         nullif(btrim(coalesce(l.speciality, '')), ''),
         nullif(btrim(coalesce(l.city, '')), ''),
         l.beds,
         case
           when lower(coalesce(l.clinic_name, '') || ' ' || coalesce(l.speciality, '')) ~ '(pharm|medical store|chemist)' then 'pharmacy'
           when lower(coalesce(l.clinic_name, '') || ' ' || coalesce(l.speciality, '')) ~ '(lab|patholog|diagnos|imaging)' then 'lab'
           when coalesce(l.beds, 0) > 0 or lower(coalesce(l.clinic_name, '')) ~ 'hospital' then 'hospital'
           else 'clinic' end
    from event_leads l
   where length(coalesce(p_token, '')) >= 16 and l.demo_token = p_token
   limit 1;
$$;
revoke all on function sehat_event_demo(text) from public;
grant execute on function sehat_event_demo(text) to anon, authenticated;
notify pgrst, 'reload schema';
