-- 0385: after an ABHA is linked, the contact details ABDM leaves editable (VRFY_ABHA_101/201/306:
-- address, mobile, email, state, district, city) can be corrected on the record too, not only while
-- linking. Saved to the clinic's ABHA profile and to the patient's address, and each change is logged.
-- Name, date of birth and gender stay locked (0383). The patient's main phone number is not touched.

create or replace function sehat_abdm_update_contact(p_business uuid, p_member uuid, p_details jsonb)
returns integer language plpgsql volatile security definer set search_path = public as $$
declare
  old abdm_patient_profiles;
  d jsonb := coalesce(p_details, '{}'::jsonb);
  v_address text := left(nullif(btrim(d->>'address'), ''), 300);
  v_pin text := nullif(btrim(d->>'pinCode'), '');
  v_email text := left(nullif(btrim(d->>'email'), ''), 120);
  v_mobile text := nullif(regexp_replace(coalesce(d->>'mobile', ''), '\s', '', 'g'), '');
  v_state text := left(nullif(btrim(d->>'state'), ''), 60);
  v_district text := left(nullif(btrim(d->>'district'), ''), 60);
  v_city text := left(nullif(btrim(d->>'city'), ''), 80);
  v_by text;
  v_n integer := 0;
  r record;
begin
  perform sehat_abdm_staff_check(p_business);
  if not exists (select 1 from business_patients where business_id = p_business and patient_member_id = p_member) then
    raise exception 'That patient is not registered here.' using errcode = 'P0002';
  end if;
  select * into old from abdm_patient_profiles where business_id = p_business and patient_member_id = p_member for update;
  if old.patient_member_id is null then raise exception 'No ABHA details are kept for this patient.' using errcode = 'P0002'; end if;
  if v_pin is not null and v_pin !~ '^[1-9][0-9]{5}$' then raise exception 'A PIN code has 6 digits.' using errcode = '22023'; end if;
  if v_mobile is not null and v_mobile !~ '^[6-9][0-9]{9}$' then raise exception 'Enter a 10-digit mobile number.' using errcode = '22023'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That email address is not complete.' using errcode = '22023'; end if;

  v_by := sehat_mo_actor_name(p_business);

  for r in select * from (values
      ('ABHA address line', old.address, v_address), ('ABHA PIN code', old.pin_code, v_pin), ('ABHA email', old.email, v_email),
      ('ABHA mobile', old.mobile, v_mobile), ('ABHA state', old.state, v_state), ('ABHA district', old.district, v_district),
      ('ABHA city', old.city, v_city)) as x(field, was, now_is)
    where x.was is distinct from x.now_is
  loop
    insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
    values (p_business, p_member, r.field, r.was, r.now_is, auth.uid(), v_by);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then return 0; end if;

  update abdm_patient_profiles set address = v_address, pin_code = v_pin, email = v_email, mobile = v_mobile,
         state = v_state, district = v_district, city = v_city, updated_at = now()
   where business_id = p_business and patient_member_id = p_member;
  update patients p set address = v_address, city = coalesce(v_city, v_district), pin_code = v_pin,
         district = v_district, state = v_state, updated_at = now()
    from patient_members m where m.id = p_member and p.id = m.patient_id;
  return v_n;
end $$;
revoke all on function sehat_abdm_update_contact(uuid, uuid, jsonb) from public, anon;
grant execute on function sehat_abdm_update_contact(uuid, uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';
