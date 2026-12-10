-- ============================================================================
-- 0364 — Scan & Share: refuse a flood of shares (audit F-04)
-- ============================================================================
-- AFTER 0363. Safe to re-run. SANDBOX FIRST. Same function as 0361 with a per-clinic hourly cap (200).
-- (The gateway still verifies ABDM's signature; ABDM documents no issuer/audience to check, so the
-- cap limits what a token from another ABDM client could do. Residual risk is in the audit report.)
-- ============================================================================

create or replace function sehat_abdm_receive_share(p_hip text, p_counter text, p_request text, p_address text, p_number text,
  p_name text, p_gender text, p_year text, p_month text, p_day text, p_phone text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_biz uuid;
  v_owner uuid;
  v_digits text := regexp_replace(coalesce(p_number, ''), '[^0-9]', '', 'g');
  v_num text;
  v_row abdm_shares;
  v_member uuid;
  v_token int;
  v_phone10 text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  v_dob date;
  v_g text;
  v_auto text := 'none';
begin
  select id, auth_uid into v_biz, v_owner from businesses where hfr_id = upper(btrim(coalesce(p_hip, ''))) and abdm_enabled limit 1;
  if v_biz is null then return null; end if;
  -- SECURITY (audit F-04): a flood of shares to one clinic is refused (a forged or runaway caller).
  if (select count(*) from abdm_shares where business_id = v_biz and created_at > now() - interval '1 hour') >= 200 then return null; end if;
  select * into v_row from abdm_shares where request_id = p_request;
  if found then
    return jsonb_build_object('business_id', v_row.business_id, 'share_id', v_row.id, 'token_number', v_row.token_number, 'repeat', true);
  end if;
  if length(v_digits) = 14 then
    v_num := substr(v_digits, 1, 2) || '-' || substr(v_digits, 3, 4) || '-' || substr(v_digits, 7, 4) || '-' || substr(v_digits, 11, 4);
  end if;
  perform pg_advisory_xact_lock(hashtext(v_biz::text || '/' || p_counter));
  select count(*) + 1 into v_token from abdm_shares
   where business_id = v_biz and counter_id = p_counter
     and (created_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date;

  -- 1. This ABHA is already on a record here.
  select m.id into v_member from patient_members m
    join business_patients bp on bp.patient_member_id = m.id and bp.business_id = v_biz
   where m.status = 'active' and ((v_num is not null and m.abha_number = v_num) or m.abha_address = lower(p_address))
   limit 1;
  if v_member is not null then v_auto := 'matched'; end if;

  -- 2. Same mobile and a matching name, with no ABHA of their own yet.
  if v_member is null and v_phone10 ~ '^[6-9][0-9]{9}$' and btrim(coalesce(p_name, '')) <> '' then
    select m.id into v_member from business_patients bp
      join patient_members m on m.id = bp.patient_member_id and m.status = 'active' and m.abha_number is null
      join patients p on p.id = m.patient_id
     where bp.business_id = v_biz and right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 10) = v_phone10
       and sehat_name_matches(m.full_name, p_name)
       and not (p_gender <> '' and m.gender is not null and lower(left(m.gender, 1)) <> lower(left(p_gender, 1)))
     limit 1;
    if v_member is not null then v_auto := 'matched'; end if;
  end if;

  insert into abdm_shares (business_id, counter_id, request_id, abha_address, abha_number, name, gender, birth_year, birth_month, birth_day, phone,
                           token_number, status, patient_member_id)
  values (v_biz, p_counter, p_request, lower(p_address), v_num, left(p_name, 120), left(p_gender, 1), left(p_year, 4), left(p_month, 2), left(p_day, 2), left(p_phone, 20),
          v_token, 'new', null)
  returning * into v_row;

  -- 3. Nobody: register from the share, acting as the clinic owner for this one step.
  if v_member is null and v_owner is not null and v_phone10 ~ '^[6-9][0-9]{9}$' and btrim(coalesce(p_name, '')) <> '' then
    begin
      v_g := case upper(left(coalesce(p_gender, ''), 1)) when 'M' then 'male' when 'F' then 'female' when 'O' then 'other' else null end;
      if coalesce(p_year, '') ~ '^[0-9]{4}$' and coalesce(p_month, '') ~ '^[0-9]{1,2}$' and coalesce(p_day, '') ~ '^[0-9]{1,2}$' then
        v_dob := make_date(p_year::int, p_month::int, p_day::int);
      end if;
      perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
      v_member := sehat_register_patient(p_business := v_biz, p_phone := v_phone10, p_full_name := p_name, p_relation := 'self',
                                         p_gender := v_g, p_date_of_birth := v_dob, p_source := 'qr_reception');
      v_auto := 'registered';
    exception when others then
      v_member := null; v_auto := 'none';
    end;
    perform set_config('request.jwt.claims', '', true);
  end if;

  -- Link the ABHA (number and address) to the record found or made. If that fails, the inbox takes it.
  if v_member is not null then
    begin
      perform sehat_abdm_link_share(v_biz, v_row.id, v_member, v_owner);
    exception when others then
      update abdm_shares set status = 'new', patient_member_id = null where id = v_row.id;
      v_auto := 'none';
    end;
  end if;
  return jsonb_build_object('business_id', v_biz, 'share_id', v_row.id, 'token_number', v_token, 'repeat', false,
                            'auto', v_auto, 'recognised', v_auto = 'matched');
end $$;
revoke all on function sehat_abdm_receive_share(text, text, text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function sehat_abdm_receive_share(text, text, text, text, text, text, text, text, text, text, text) to service_role;

revoke all on function sehat_abdm_receive_share(text, text, text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function sehat_abdm_receive_share(text, text, text, text, text, text, text, text, text, text, text) to service_role;

notify pgrst, 'reload schema';
