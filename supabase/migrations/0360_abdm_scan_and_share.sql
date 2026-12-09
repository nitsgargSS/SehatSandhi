-- ============================================================================
-- 0360 — ABDM M1: Scan & Share (the patient scans the counter QR)
-- ============================================================================
-- AFTER 0359. Safe to re-run. SANDBOX FIRST.
--
-- ABDM calls our gateway with the profile the patient chose to share. We answer
-- at once, give a queue token for the counter, and reception then registers the
-- patient or links the share to the right record from an inbox.
--   abdm_shares                 one row per share received (idempotent on ABDM's REQUEST-ID)
--   sehat_abdm_receive_share    service key only: finds the clinic by its HFR id, issues
--                               the token, recognises a returning patient by ABHA
--   sehat_abdm_link_share       service key only: links the share to a patient record
--   sehat_abdm_dismiss_share    staff: closes a share that needs nothing
-- Holds only what ABDM sent: no Aadhaar, no token.
-- ============================================================================

create table if not exists abdm_shares (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  counter_id text not null,
  request_id text not null unique,
  abha_address text not null,
  abha_number text,
  name text,
  gender text,
  birth_year text,
  birth_month text,
  birth_day text,
  phone text,
  token_number int not null,
  status text not null default 'new' check (status in ('new', 'linked', 'dismissed')),
  patient_member_id uuid references patient_members(id) on delete set null,
  reply_status text,
  created_at timestamptz not null default now()
);
create index if not exists abdm_shares_business_idx on abdm_shares (business_id, created_at desc);
alter table abdm_shares enable row level security;
revoke all on abdm_shares from anon, authenticated;
grant select on abdm_shares to authenticated;
drop policy if exists abdm_shares_read on abdm_shares;
create policy abdm_shares_read on abdm_shares for select to authenticated
  using (sehat_is_admin() or sehat_caller_is_business(business_id));

create or replace function sehat_abdm_receive_share(p_hip text, p_counter text, p_request text, p_address text, p_number text,
  p_name text, p_gender text, p_year text, p_month text, p_day text, p_phone text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_biz uuid;
  v_digits text := regexp_replace(coalesce(p_number, ''), '[^0-9]', '', 'g');
  v_num text;
  v_row abdm_shares;
  v_member uuid;
  v_token int;
begin
  select id into v_biz from businesses where hfr_id = upper(btrim(coalesce(p_hip, ''))) and abdm_enabled limit 1;
  if v_biz is null then return null; end if;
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
  -- A returning patient: this ABHA is already on a record here.
  select m.id into v_member from patient_members m
    join business_patients bp on bp.patient_member_id = m.id and bp.business_id = v_biz
   where m.status = 'active' and ((v_num is not null and m.abha_number = v_num) or m.abha_address = lower(p_address))
   limit 1;
  insert into abdm_shares (business_id, counter_id, request_id, abha_address, abha_number, name, gender, birth_year, birth_month, birth_day, phone,
                           token_number, status, patient_member_id)
  values (v_biz, p_counter, p_request, lower(p_address), v_num, left(p_name, 120), left(p_gender, 1), left(p_year, 4), left(p_month, 2), left(p_day, 2), left(p_phone, 20),
          v_token, case when v_member is null then 'new' else 'linked' end, v_member)
  returning * into v_row;
  return jsonb_build_object('business_id', v_biz, 'share_id', v_row.id, 'token_number', v_token, 'repeat', false, 'recognised', v_member is not null);
end $$;
revoke all on function sehat_abdm_receive_share(text, text, text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function sehat_abdm_receive_share(text, text, text, text, text, text, text, text, text, text, text) to service_role;

create or replace function sehat_abdm_link_share(p_business uuid, p_share uuid, p_member uuid, p_by uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  s abdm_shares;
begin
  select * into s from abdm_shares where id = p_share and business_id = p_business for update;
  if not found then raise exception 'That share was not found.' using errcode = 'P0002'; end if;
  if not exists (select 1 from business_patients where business_id = p_business and patient_member_id = p_member) then
    raise exception 'That patient is not registered here.' using errcode = 'P0002';
  end if;
  if s.abha_number is not null then
    perform sehat_abdm_save_abha(p_business, p_member, s.abha_number, s.abha_address, p_by);
  else
    if exists (select 1 from patient_members where abha_address = s.abha_address and status = 'active' and id <> p_member) then
      raise exception 'This ABHA address is already on another patient''s record.' using errcode = '23505';
    end if;
    update patient_members set abha_address = s.abha_address, updated_at = now() where id = p_member;
  end if;
  update abdm_shares set status = 'linked', patient_member_id = p_member where id = p_share;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function sehat_abdm_link_share(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function sehat_abdm_link_share(uuid, uuid, uuid, uuid) to service_role;

create or replace function sehat_abdm_dismiss_share(p_share uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_biz uuid;
begin
  select business_id into v_biz from abdm_shares where id = p_share;
  if v_biz is null then raise exception 'That share was not found.' using errcode = 'P0002'; end if;
  perform sehat_abdm_staff_check(v_biz);
  update abdm_shares set status = 'dismissed' where id = p_share and status = 'new';
end $$;
revoke all on function sehat_abdm_dismiss_share(uuid) from public, anon;
grant execute on function sehat_abdm_dismiss_share(uuid) to authenticated;

notify pgrst, 'reload schema';
