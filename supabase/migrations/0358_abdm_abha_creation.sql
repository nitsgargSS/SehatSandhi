-- ============================================================================
-- 0358 — ABDM M1: creating an ABHA for a patient (Aadhaar OTP)
-- ============================================================================
-- AFTER 0357. Safe to re-run. SANDBOX FIRST.
--
--   abdm_abha_events  an audit of every step, for the clinic and for ABDM's data
--                     policy: who agreed to the terms and when, OTP requested,
--                     ABHA created or found, address claimed, linked to a patient.
--                     NEVER holds an Aadhaar number, an OTP or a token.
--   abdm_flows        one row per ABHA being created, kept up to 30 minutes so the
--                     steps (OTP → profile → address → link) can finish. Holds the
--                     user's ABDM token SERVER-SIDE; the browser never sees it.
--                     No policy: only the gateway function (service key) reads it.
--   sehat_abdm_staff_check     any staff member of a clinic ABDM is switched on for.
--   sehat_abdm_save_abha       service key only: links the ABHA ABDM confirmed to the
--                     patient and marks it VERIFIED (typed-in ABHAs never are, 0287).
-- ============================================================================

create table if not exists abdm_abha_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  patient_member_id uuid references patient_members(id) on delete set null,
  kind text not null check (kind in ('consent', 'otp_requested', 'abha_created', 'abha_existing', 'address_claimed', 'linked', 'failed')),
  consent_code text,
  consent_version text,
  detail text,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists abdm_abha_events_business_idx on abdm_abha_events (business_id, created_at desc);
alter table abdm_abha_events enable row level security;
revoke all on abdm_abha_events from anon, authenticated;
grant select on abdm_abha_events to authenticated;
drop policy if exists abdm_abha_events_read on abdm_abha_events;
create policy abdm_abha_events_read on abdm_abha_events for select to authenticated
  using (sehat_is_admin() or sehat_caller_is_business(business_id));

create table if not exists abdm_flows (
  txn_id text primary key,
  business_id uuid not null references businesses(id) on delete cascade,
  created_by uuid not null,
  x_token text,
  abha_number text,
  abha_address text,
  profile jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 minutes'
);
alter table abdm_flows enable row level security;
revoke all on abdm_flows from anon, authenticated;

create or replace function sehat_abdm_staff_check(p_business uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not sehat_caller_owns_business(p_business) then
    raise exception 'Not your clinic.' using errcode = '42501';
  end if;
  if not coalesce((select abdm_enabled from businesses where id = p_business), false) then
    raise exception 'ABDM is not switched on for this clinic.' using errcode = 'P0001';
  end if;
end $$;
revoke all on function sehat_abdm_staff_check(uuid) from public, anon;
grant execute on function sehat_abdm_staff_check(uuid) to authenticated;

create or replace function sehat_abdm_save_abha(p_business uuid, p_member uuid, p_number text, p_address text, p_by uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  m patient_members;
  v_digits text := regexp_replace(coalesce(p_number, ''), '[^0-9]', '', 'g');
  v_number text;
  v_address text := nullif(lower(btrim(coalesce(p_address, ''))), '');
begin
  if length(v_digits) <> 14 then raise exception 'An ABHA number has 14 digits.' using errcode = '22023'; end if;
  v_number := substr(v_digits, 1, 2) || '-' || substr(v_digits, 3, 4) || '-' || substr(v_digits, 7, 4) || '-' || substr(v_digits, 11, 4);
  if not exists (select 1 from business_patients where business_id = p_business and patient_member_id = p_member) then
    raise exception 'That patient is not registered here.' using errcode = 'P0002';
  end if;
  if v_address is not null and v_address !~ '^[a-z0-9][a-z0-9._]{2,31}@(abdm|sbx)$' then
    raise exception 'An ABHA address looks like name@abdm.' using errcode = '22023';
  end if;
  select * into m from patient_members where id = p_member for update;
  if exists (select 1 from patient_members where abha_number = v_number and status = 'active' and id <> p_member) then
    raise exception 'This ABHA number is already on another patient''s record. Merge the two records, or check the number.' using errcode = '23505';
  end if;
  if v_address is not null and exists (select 1 from patient_members where abha_address = v_address and status = 'active' and id <> p_member) then
    raise exception 'This ABHA address is already on another patient''s record.' using errcode = '23505';
  end if;
  update patient_members set abha_number = v_number, abha_address = coalesce(v_address, abha_address),
         abha_verified_at = now(), updated_at = now() where id = p_member;
  if m.abha_number is distinct from v_number then
    insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
    values (p_business, p_member, 'ABHA number', m.abha_number, v_number, p_by, 'ABDM (confirmed with the patient''s OTP)');
  end if;
  if v_address is not null and m.abha_address is distinct from v_address then
    insert into patient_detail_changes (business_id, patient_member_id, field, old_value, new_value, changed_by, changed_by_name)
    values (p_business, p_member, 'ABHA address', m.abha_address, v_address, p_by, 'ABDM (confirmed with the patient''s OTP)');
  end if;
  return jsonb_build_object('abha_number', v_number, 'abha_address', coalesce(v_address, m.abha_address));
end $$;
revoke all on function sehat_abdm_save_abha(uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function sehat_abdm_save_abha(uuid, uuid, text, text, uuid) to service_role;

notify pgrst, 'reload schema';
