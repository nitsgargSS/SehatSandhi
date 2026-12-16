-- ============================================================================
-- 0373 — Doctors' meet demo: also return what the doctor said they want to fix
-- ============================================================================
-- AFTER 0372. Safe to re-run. SANDBOX FIRST.
-- The demo page puts the solutions that match the doctor's ticked problems first. gaps is a list of short
-- codes the doctor chose themselves (queue, billing, ...); still nothing like a mobile or email.
drop function if exists sehat_event_demo(text);
create or replace function sehat_event_demo(p_token text)
returns table (doctor text, clinic text, speciality text, city text, beds int, vertical text, gaps text[])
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
         l.gaps
    from event_leads l
   where length(coalesce(p_token, '')) >= 16 and l.demo_token = p_token
   limit 1;
$$;
revoke all on function sehat_event_demo(text) from public;
grant execute on function sehat_event_demo(text) to anon, authenticated;
notify pgrst, 'reload schema';
