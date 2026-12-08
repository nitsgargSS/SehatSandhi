-- ============================================================================
-- 0356 — Returning customers, and patients not seen for six months
-- ============================================================================
-- AFTER 0355. Safe to re-run. SANDBOX FIRST.
--
-- Two ready-made lists for a lab's Patients tab (0355 made each order a visit):
--   'returning'  two or more visits, most visits first
--   'lapsed'     seen before, but not in the last six months, most recent first
-- Same columns as the name search, so the screen draws them the same way.
-- Names, contact and visit counts only — nothing clinical.
-- ============================================================================

create or replace function sehat_patient_segment(p_business uuid, p_segment text, p_limit integer default 100)
returns table (
  patient_member_id uuid, business_id uuid, full_name text, relation text,
  phone text, age_years integer, gender text, mrn text,
  last_seen_at timestamptz, visit_count integer, also_known_as text
)
language plpgsql stable security definer set search_path = public as $$
begin
  if p_business is null or not sehat_caller_owns_business(p_business) then
    raise exception 'Not your business.' using errcode = '42501';
  end if;
  if p_segment not in ('returning', 'lapsed') then
    raise exception 'Unknown list.' using errcode = '22023';
  end if;
  return query
  select m.id, bp.business_id, m.full_name, m.relation, p.phone, m.age_years, m.gender, bp.mrn,
         bp.last_seen_at, bp.visit_count, m.also_known_as
    from business_patients bp
    join patient_members m on m.id = bp.patient_member_id
    join patients p on p.id = m.patient_id
   where bp.business_id = p_business
     and m.status = 'active'
     and ((p_segment = 'returning' and coalesce(bp.visit_count, 0) >= 2)
          or (p_segment = 'lapsed' and coalesce(bp.visit_count, 0) >= 1
              and bp.last_seen_at is not null and bp.last_seen_at < now() - interval '6 months'))
   order by case when p_segment = 'returning' then bp.visit_count end desc nulls last,
            bp.last_seen_at desc nulls last, m.full_name
   limit least(greatest(coalesce(p_limit, 100), 1), 300);
end $$;
revoke all on function sehat_patient_segment(uuid, text, integer) from public, anon;
grant execute on function sehat_patient_segment(uuid, text, integer) to authenticated;

notify pgrst, 'reload schema';
