-- ============================================================================
-- 0359 — ABDM M1: a returning patient is matched, not registered twice
-- ============================================================================
-- AFTER 0358. Safe to re-run. SANDBOX FIRST.
--
-- NHA's CRT_ABHA_116 (mandatory): when a patient arrives with an ABHA, the HMIS
-- looks for an existing record by ABHA number, mobile, name, gender and age, and
-- reuses it; a new record is made only when there is no valid match.
--
--   exact       a patient of THIS clinic who already carries this ABHA number.
--   candidates  patients here WITHOUT an ABHA whose name matches the ABHA's name
--               AND whose mobile or date of birth also matches, and whose gender
--               does not contradict it. Staff choose; nothing is merged on its own.
-- ============================================================================

create or replace function sehat_abdm_match_patient(p_business uuid, p_abha text, p_name text, p_gender text, p_dob date, p_mobile text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_phone text := right(regexp_replace(coalesce(p_mobile, ''), '\D', '', 'g'), 10);
  v_g text := lower(left(coalesce(p_gender, ''), 1));
  v_exact jsonb;
  v_cands jsonb;
begin
  perform sehat_abdm_staff_check(p_business);
  select jsonb_build_object('member_id', m.id, 'name', m.full_name, 'verified', m.abha_verified_at is not null)
    into v_exact
    from patient_members m
    join business_patients bp on bp.patient_member_id = m.id and bp.business_id = p_business
   where m.abha_number = p_abha and m.status = 'active'
   limit 1;

  select coalesce(jsonb_agg(jsonb_build_object('member_id', x.id, 'name', x.full_name, 'phone', x.phone,
                                               'age_years', x.age_years, 'gender', x.gender, 'same_mobile', x.mob = 1, 'same_dob', x.dobm = 1)
                            order by (x.mob * 2 + x.dobm * 2 + x.gm) desc, x.full_name), '[]'::jsonb)
    into v_cands
    from (
      select m.id, m.full_name, p.phone, m.age_years, m.gender,
             (case when v_phone <> '' and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 10) = v_phone then 1 else 0 end) mob,
             (case when m.date_of_birth is not null and m.date_of_birth = p_dob then 1 else 0 end) dobm,
             (case when v_g <> '' and lower(left(coalesce(m.gender, ''), 1)) = v_g then 1 else 0 end) gm
        from business_patients bp
        join patient_members m on m.id = bp.patient_member_id and m.status = 'active'
        join patients p on p.id = m.patient_id
       where bp.business_id = p_business
         and m.abha_number is null
         and sehat_name_matches(m.full_name, coalesce(p_name, ''))
         and not (v_g <> '' and m.gender is not null and lower(left(m.gender, 1)) <> v_g)
    ) x
   where x.mob = 1 or x.dobm = 1
   limit 10;

  return jsonb_build_object('exact', v_exact, 'candidates', v_cands);
end $$;
revoke all on function sehat_abdm_match_patient(uuid, text, text, text, date, text) from public, anon;
grant execute on function sehat_abdm_match_patient(uuid, text, text, text, date, text) to authenticated;

notify pgrst, 'reload schema';
