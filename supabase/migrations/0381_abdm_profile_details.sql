-- 0381: what ABDM M1 expects us to keep from a verified ABHA, and the rules around it.
--   • photo, address, email, mobile, state, district, city kept per clinic (VRFY_ABHA_101/201/305/306);
--   • name, date of birth and gender come from ABDM and cannot be edited afterwards;
--   • returning patients are matched by file number and age too (CRT_ABHA_116);
--   • the address shared by Scan & Share is kept (SHARE_PATIENT_PROFILE_701).

create table if not exists abdm_patient_profiles (
  business_id uuid not null references businesses(id) on delete cascade,
  patient_member_id uuid not null references patient_members(id) on delete cascade,
  photo text check (photo is null or length(photo) <= 200000),   -- base64, as ABDM sends it
  address text, pin_code text, email text, mobile text, state text, district text, city text,
  updated_at timestamptz not null default now(),
  primary key (business_id, patient_member_id)
);
alter table abdm_patient_profiles enable row level security;
revoke all on abdm_patient_profiles from anon, authenticated;

create or replace function sehat_abdm_patient_profile(p_business uuid, p_member uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform sehat_abdm_staff_check(p_business);
  return (select to_jsonb(x) - 'business_id' - 'patient_member_id' from abdm_patient_profiles x
           where x.business_id = p_business and x.patient_member_id = p_member);
end $$;
revoke all on function sehat_abdm_patient_profile(uuid, uuid) from public, anon;
grant execute on function sehat_abdm_patient_profile(uuid, uuid) to authenticated;

-- Called by the gateway after sehat_abdm_save_abha. p_name/p_gender/p_dob are ABDM's own (never the
-- browser's); p_details are the editable fields as staff left them.
create or replace function sehat_abdm_save_profile(
  p_business uuid, p_member uuid, p_name text, p_gender text, p_dob date, p_photo text, p_details jsonb, p_by uuid
) returns void language plpgsql volatile security definer set search_path = public as $$
declare
  m patient_members;
  v_name text := nullif(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), '');
  v_gender text := case upper(left(coalesce(p_gender, ''), 1)) when 'M' then 'male' when 'F' then 'female' when 'O' then 'other' end;
  v_by text := 'ABDM (confirmed with the patient''s OTP)';
  d jsonb := coalesce(p_details, '{}'::jsonb);
begin
  if not exists (select 1 from business_patients where business_id = p_business and patient_member_id = p_member) then
    raise exception 'That patient is not registered here.' using errcode = 'P0002';
  end if;
  select * into m from patient_members where id = p_member for update;

  if v_name is not null and v_name is distinct from m.full_name and length(v_name) between 2 and 80 then
    begin
      update patient_members set full_name = v_name,
             also_known_as = case when coalesce(btrim(also_known_as), '') = '' and lower(m.full_name) <> lower(v_name)
                                  then left(m.full_name, 80) else also_known_as end,
             updated_at = now() where id = p_member;
      if m.is_self then update patients set name = v_name, updated_at = now() where id = m.patient_id; end if;
      insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
      values (p_business, p_member, 'name', m.full_name, v_name, p_by, v_by);
    exception when unique_violation then null;   -- another family member has this name: keep ours
    end;
  end if;
  if v_gender is not null and v_gender is distinct from m.gender then
    update patient_members set gender = v_gender, updated_at = now() where id = p_member;
    insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
    values (p_business, p_member, 'gender', m.gender, v_gender, p_by, v_by);
  end if;
  if p_dob is not null and p_dob is distinct from m.date_of_birth then
    update patient_members set date_of_birth = p_dob,
           age_years = date_part('year', age((now() at time zone 'Asia/Kolkata')::date, p_dob))::integer,
           updated_at = now() where id = p_member;
    insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
    values (p_business, p_member, 'date_of_birth', m.date_of_birth::text, p_dob::text, p_by, v_by);
  end if;

  insert into abdm_patient_profiles (business_id, patient_member_id, photo, address, pin_code, email, mobile, state, district, city)
  values (p_business, p_member, nullif(p_photo, ''),
          left(nullif(btrim(d->>'address'), ''), 300), left(nullif(btrim(d->>'pinCode'), ''), 10),
          left(nullif(btrim(d->>'email'), ''), 120), left(nullif(btrim(d->>'mobile'), ''), 15),
          left(nullif(btrim(d->>'state'), ''), 60), left(nullif(btrim(d->>'district'), ''), 60),
          left(nullif(btrim(d->>'city'), ''), 80))
  on conflict (business_id, patient_member_id) do update set
    photo = coalesce(excluded.photo, abdm_patient_profiles.photo),
    address = excluded.address, pin_code = excluded.pin_code, email = excluded.email, mobile = excluded.mobile,
    state = excluded.state, district = excluded.district, city = excluded.city, updated_at = now();
end $$;
revoke all on function sehat_abdm_save_profile(uuid, uuid, text, text, date, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function sehat_abdm_save_profile(uuid, uuid, text, text, date, text, jsonb, uuid) to service_role;

-- Verified identity is locked. A blank may still be filled; a Sehatsandhi admin may repair.
create or replace function sehat_abdm_lock_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.abha_verified_at is not null and auth.uid() is not null and not coalesce(sehat_is_admin(), false)
     and coalesce(current_setting('sehat.merging', true), '') = ''
     and ((new.full_name is distinct from old.full_name)
       or (old.gender is not null and new.gender is distinct from old.gender)
       or (old.date_of_birth is not null and new.date_of_birth is distinct from old.date_of_birth)) then
    raise exception 'Name, date of birth and gender are confirmed by ABDM (ABHA) and cannot be edited.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists abdm_lock_verified on patient_members;
create trigger abdm_lock_verified before update of full_name, gender, date_of_birth on patient_members
  for each row execute function sehat_abdm_lock_verified();

-- Returning patient: also by file number (MRD/UHID) and, where there is no date of birth, by age.
drop function if exists sehat_abdm_match_patient(uuid, text, text, text, date, text);
create or replace function sehat_abdm_match_patient(
  p_business uuid, p_abha text, p_name text, p_gender text, p_dob date, p_mobile text, p_mrn text default null
) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_phone text := right(regexp_replace(coalesce(p_mobile, ''), '\D', '', 'g'), 10);
  v_g text := lower(left(coalesce(p_gender, ''), 1));
  v_mrn text := upper(btrim(coalesce(p_mrn, '')));
  v_age integer := case when p_dob is null then null else date_part('year', age((now() at time zone 'Asia/Kolkata')::date, p_dob))::integer end;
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

  select coalesce(jsonb_agg(jsonb_build_object('member_id', y.id, 'name', y.full_name, 'phone', y.phone, 'age_years', y.age_years,
                                               'gender', y.gender, 'same_mobile', y.mob = 1, 'same_dob', y.dobm = 1,
                                               'same_age', y.agem = 1, 'same_mrn', y.mrnm = 1)
                            order by (y.mrnm * 8 + y.mob * 4 + y.dobm * 4 + y.agem) desc, y.full_name), '[]'::jsonb)
    into v_cands
    from (
      select * from (
        select m.id, m.full_name, p.phone, m.age_years, m.gender,
               (case when v_phone <> '' and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 10) = v_phone then 1 else 0 end) mob,
               (case when m.date_of_birth is not null and m.date_of_birth = p_dob then 1 else 0 end) dobm,
               (case when m.date_of_birth is null and abs(m.age_years - v_age) <= 1 then 1 else 0 end) agem,
               (case when v_mrn <> '' and upper(btrim(coalesce(bp.mrn, ''))) = v_mrn then 1 else 0 end) mrnm,
               (sehat_name_matches(m.full_name, coalesce(p_name, ''))
                and not (v_g <> '' and m.gender is not null and lower(left(m.gender, 1)) <> v_g)) namem
          from business_patients bp
          join patient_members m on m.id = bp.patient_member_id and m.status = 'active'
          join patients p on p.id = m.patient_id
         where bp.business_id = p_business and m.abha_number is null
      ) x
      where x.mrnm = 1 or (x.namem and (x.mob = 1 or x.dobm = 1 or x.agem = 1))
      order by (x.mrnm * 8 + x.mob * 4 + x.dobm * 4 + x.agem) desc
      limit 10
    ) y;

  return jsonb_build_object('exact', v_exact, 'candidates', v_cands);
end $$;
revoke all on function sehat_abdm_match_patient(uuid, text, text, text, date, text, text) from public, anon;
grant execute on function sehat_abdm_match_patient(uuid, text, text, text, date, text, text) to authenticated;

-- Scan & Share: keep the address the patient shared, and copy it to the record once the scan is on one.
alter table abdm_shares add column if not exists details jsonb;
create or replace function sehat_abdm_share_details()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.patient_member_id is not null and new.details is not null then
    insert into abdm_patient_profiles (business_id, patient_member_id, address, pin_code, state, district, mobile)
    values (new.business_id, new.patient_member_id,
            left(new.details->>'address', 300), left(new.details->>'pinCode', 10),
            left(new.details->>'state', 60), left(new.details->>'district', 60), left(new.phone, 15))
    on conflict (business_id, patient_member_id) do update set   -- only fill what is empty
      address = coalesce(abdm_patient_profiles.address, excluded.address),
      pin_code = coalesce(abdm_patient_profiles.pin_code, excluded.pin_code),
      state = coalesce(abdm_patient_profiles.state, excluded.state),
      district = coalesce(abdm_patient_profiles.district, excluded.district),
      mobile = coalesce(abdm_patient_profiles.mobile, excluded.mobile);
  end if;
  return null;
end $$;
drop trigger if exists abdm_share_details on abdm_shares;
create trigger abdm_share_details after insert or update of details, patient_member_id on abdm_shares
  for each row execute function sehat_abdm_share_details();

notify pgrst, 'reload schema';
