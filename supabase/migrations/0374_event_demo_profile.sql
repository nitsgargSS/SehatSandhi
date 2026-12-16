-- ============================================================================
-- 0374 — Doctors' meet demo: the doctor adds more about their clinic on their own page
-- ============================================================================
-- AFTER 0373. Safe to re-run. SANDBOX FIRST.
-- The short RSVP form leaves the rest to the doctor's personal demo page: hours, fees, services, how they
-- run today, marketing, what they want. They save it from there (event-profile function, the demo link is the
-- key); the demo then shows their own hours, fee and services. sehat_event_demo hands back their own answers,
-- never a mobile or email.
-- ============================================================================
alter table event_leads add column if not exists profile jsonb not null default '{}'::jsonb;

drop function if exists sehat_event_demo(text);
create or replace function sehat_event_demo(p_token text)
returns table (doctor text, clinic text, speciality text, city text, beds int, vertical text, gaps text[], profile jsonb)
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
           else 'clinic' end,
         l.gaps,
         l.profile || jsonb_strip_nulls(jsonb_build_object(
           'doctors', l.doctors, 'staff', l.staff, 'system', l.current_system, 'system_name', l.system_name, 'years', l.years_using,
           'rate_ease', l.rate_ease, 'rate_speed', l.rate_speed, 'rate_support', l.rate_support, 'rate_price', l.rate_price,
           'marketing_channels', to_jsonb(l.marketing_channels), 'marketing_tool', l.marketing_tool, 'marketing_wish', l.marketing_wish,
           'wishes', l.wishes, 'interests', to_jsonb(l.interests), 'question', l.question))
    from event_leads l
   where length(coalesce(p_token, '')) >= 16 and l.demo_token = p_token
   limit 1;
$$;
revoke all on function sehat_event_demo(text) from public;
grant execute on function sehat_event_demo(text) to anon, authenticated;
notify pgrst, 'reload schema';
