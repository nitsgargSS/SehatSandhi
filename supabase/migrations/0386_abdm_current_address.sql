-- 0386: two addresses for a patient with an ABHA. The one from ABDM (Aadhaar) is kept as received.
-- Where the patient has moved, the current address is kept beside it, separately for each clinic, so one
-- clinic's change does not alter another's or the family's record. No row = same as the ABHA address.
-- Replaces 0385's editing, which overwrote both the ABDM address and the shared patients.address.

create table if not exists clinic_patient_address (
  business_id uuid not null references businesses(id) on delete cascade,
  patient_member_id uuid not null references patient_members(id) on delete cascade,
  address text not null, city text, district text, state text, pin_code text,
  updated_at timestamptz not null default now(),
  primary key (business_id, patient_member_id)
);
alter table clinic_patient_address enable row level security;
revoke all on clinic_patient_address from anon, authenticated;

create or replace function sehat_abdm_patient_profile(p_business uuid, p_member uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform sehat_abdm_staff_check(p_business);
  return (select to_jsonb(x) - 'business_id' - 'patient_member_id' || jsonb_build_object('current', (
             select jsonb_build_object('address', c.address, 'city', c.city, 'district', c.district, 'state', c.state, 'pinCode', c.pin_code)
               from clinic_patient_address c where c.business_id = p_business and c.patient_member_id = p_member))
           from abdm_patient_profiles x
          where x.business_id = p_business and x.patient_member_id = p_member);
end $$;
revoke all on function sehat_abdm_patient_profile(uuid, uuid) from public, anon;
grant execute on function sehat_abdm_patient_profile(uuid, uuid) to authenticated;

-- p_details may carry 'mobile', 'email' and 'current' (an object, or null for "same as the ABHA address").
-- A key that is absent is left as it is.
create or replace function sehat_abdm_update_contact(p_business uuid, p_member uuid, p_details jsonb)
returns integer language plpgsql volatile security definer set search_path = public as $$
declare
  old abdm_patient_profiles;
  was clinic_patient_address;
  d jsonb := coalesce(p_details, '{}'::jsonb);
  c jsonb := d->'current';
  v_mobile text; v_email text; v_line text; v_pin text; v_old text; v_new text;
  v_by text;
  v_n integer := 0;
begin
  perform sehat_abdm_staff_check(p_business);
  if not exists (select 1 from business_patients where business_id = p_business and patient_member_id = p_member) then
    raise exception 'That patient is not registered here.' using errcode = 'P0002';
  end if;
  select * into old from abdm_patient_profiles where business_id = p_business and patient_member_id = p_member for update;
  if old.patient_member_id is null then raise exception 'No ABHA details are kept for this patient.' using errcode = 'P0002'; end if;
  v_by := sehat_mo_actor_name(p_business);

  v_mobile := case when d ? 'mobile' then nullif(regexp_replace(coalesce(d->>'mobile', ''), '\s', '', 'g'), '') else old.mobile end;
  v_email := case when d ? 'email' then left(nullif(btrim(d->>'email'), ''), 120) else old.email end;
  if v_mobile is distinct from old.mobile and v_mobile is not null and v_mobile !~ '^[6-9][0-9]{9}$' then
    raise exception 'Enter a 10-digit mobile number.' using errcode = '22023'; end if;
  if v_email is distinct from old.email and v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'That email address is not complete.' using errcode = '22023'; end if;
  if v_mobile is distinct from old.mobile then
    insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
    values (p_business, p_member, 'ABHA mobile', old.mobile, v_mobile, auth.uid(), v_by);
    v_n := v_n + 1;
  end if;
  if v_email is distinct from old.email then
    insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
    values (p_business, p_member, 'ABHA email', old.email, v_email, auth.uid(), v_by);
    v_n := v_n + 1;
  end if;
  if v_n > 0 then
    update abdm_patient_profiles set mobile = v_mobile, email = v_email, updated_at = now()
     where business_id = p_business and patient_member_id = p_member;
  end if;

  if d ? 'current' then
    select * into was from clinic_patient_address where business_id = p_business and patient_member_id = p_member;
    v_old := nullif(concat_ws(', ', was.address, was.city, was.district, was.state, was.pin_code), '');
    if jsonb_typeof(c) = 'object' then
      v_line := left(nullif(btrim(c->>'address'), ''), 300);
      v_pin := nullif(btrim(c->>'pinCode'), '');
      if v_line is null then raise exception 'Type the current address.' using errcode = '22023'; end if;
      if v_pin is not null and v_pin !~ '^[1-9][0-9]{5}$' then raise exception 'A PIN code has 6 digits.' using errcode = '22023'; end if;
      insert into clinic_patient_address (business_id, patient_member_id, address, city, district, state, pin_code)
      values (p_business, p_member, v_line, left(nullif(btrim(c->>'city'), ''), 80), left(nullif(btrim(c->>'district'), ''), 60),
              left(nullif(btrim(c->>'state'), ''), 60), v_pin)
      on conflict (business_id, patient_member_id) do update set address = excluded.address, city = excluded.city,
        district = excluded.district, state = excluded.state, pin_code = excluded.pin_code, updated_at = now();
      select nullif(concat_ws(', ', x.address, x.city, x.district, x.state, x.pin_code), '') into v_new
        from clinic_patient_address x where x.business_id = p_business and x.patient_member_id = p_member;
    else
      delete from clinic_patient_address where business_id = p_business and patient_member_id = p_member;
      v_new := null;
    end if;
    if v_old is distinct from v_new then
      insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
      values (p_business, p_member, 'current address', coalesce(v_old, 'same as ABHA'), coalesce(v_new, 'same as ABHA'), auth.uid(), v_by);
      v_n := v_n + 1;
    end if;
  end if;
  return v_n;
end $$;
revoke all on function sehat_abdm_update_contact(uuid, uuid, jsonb) from public, anon;
grant execute on function sehat_abdm_update_contact(uuid, uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';
