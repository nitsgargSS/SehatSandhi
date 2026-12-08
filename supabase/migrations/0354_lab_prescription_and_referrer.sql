-- ============================================================================
-- 0354 — A lab order keeps the prescription, and can be shared with the referring doctor
-- ============================================================================
-- AFTER 0353. Safe to re-run. SANDBOX FIRST.
--
-- Nitin, 8 Dec 2026: patients reach a lab with a doctor's prescription.
--   1. The desk can attach the prescription (a photo or PDF) to the order. It
--      is kept in the same private patient-documents folder as the patient's
--      other files, and is for the lab's staff only — it is NOT a report and
--      never goes into the patient's report list.
--   2. The order can record the referring doctor's WhatsApp number and email,
--      and whether the PATIENT agreed to the report being shared with that
--      doctor. The lab chooses to share, per order, once the report is signed;
--      the lab sends the report link itself (WhatsApp or email app), so nothing
--      is sent automatically and no new message template is needed.
--   No money is attached to a referral here: the doctor's name and contact are
--   for the report only (referral money stays business-to-business, 0291).
-- ============================================================================

alter table lab_orders add column if not exists referrer_phone text;
alter table lab_orders add column if not exists referrer_email text;
alter table lab_orders add column if not exists share_with_referrer boolean not null default false;
alter table lab_orders add column if not exists referrer_shared_at timestamptz;

create table if not exists lab_order_files (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  order_id uuid not null references lab_orders(id) on delete cascade,
  patient_member_id uuid not null,
  kind text not null default 'prescription' check (kind in ('prescription')),
  storage_path text not null,
  mime text,
  size_bytes integer,
  created_by uuid,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists lab_order_files_order_idx on lab_order_files (order_id);
alter table lab_order_files enable row level security;
revoke all on lab_order_files from anon, authenticated;

-- The referring doctor's contact and the patient's agreement, as the desk entered them.
create or replace function sehat_lab_order_referrer(p_order uuid, p_phone text, p_email text, p_consent boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_biz uuid; v_phone text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10); v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
begin
  select business_id into v_biz from lab_orders where id = p_order;
  if v_biz is null then raise exception 'No such order.' using errcode = 'P0002'; end if;
  perform sehat_lab_check(v_biz, 'staff');
  if v_phone <> '' and v_phone !~ '^[6-9][0-9]{9}$' then
    raise exception 'The doctor''s WhatsApp number must be 10 digits.' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'That email address is not valid.' using errcode = '22023';
  end if;
  update lab_orders set
         referrer_phone = nullif(v_phone, ''),
         referrer_email = v_email,
         -- Agreement counts only when there is somewhere to send it.
         share_with_referrer = coalesce(p_consent, false) and (nullif(v_phone, '') is not null or v_email is not null)
   where id = p_order;
end $$;
revoke all on function sehat_lab_order_referrer(uuid, text, text, boolean) from public, anon;
grant execute on function sehat_lab_order_referrer(uuid, text, text, boolean) to authenticated;

create or replace function sehat_lab_order_referrer_info(p_order uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_biz uuid; o lab_orders;
begin
  select * into o from lab_orders where id = p_order;
  if o.id is null then return null; end if;
  perform sehat_lab_check(o.business_id, 'staff');
  return jsonb_build_object('referred_by', o.referred_by, 'phone', o.referrer_phone, 'email', o.referrer_email,
                            'share', o.share_with_referrer, 'shared_at', o.referrer_shared_at);
end $$;
revoke all on function sehat_lab_order_referrer_info(uuid) from public, anon;
grant execute on function sehat_lab_order_referrer_info(uuid) to authenticated;

create or replace function sehat_lab_order_mark_shared(p_order uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare o lab_orders;
begin
  select * into o from lab_orders where id = p_order;
  if o.id is null then raise exception 'No such order.' using errcode = 'P0002'; end if;
  perform sehat_lab_check(o.business_id, 'staff');
  if not o.share_with_referrer then
    raise exception 'The patient has not agreed to share this report with the referring doctor.' using errcode = 'P0001';
  end if;
  update lab_orders set referrer_shared_at = now() where id = p_order;
end $$;
revoke all on function sehat_lab_order_mark_shared(uuid) from public, anon;
grant execute on function sehat_lab_order_mark_shared(uuid) to authenticated;

-- The prescription photo or PDF, already uploaded to the patient's folder.
create or replace function sehat_lab_order_attach(p_order uuid, p_storage_path text, p_mime text default null, p_size integer default null)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare o lab_orders; v_id uuid;
begin
  select * into o from lab_orders where id = p_order;
  if o.id is null then raise exception 'No such order.' using errcode = 'P0002'; end if;
  perform sehat_lab_check(o.business_id, 'staff');
  if p_storage_path is null or split_part(p_storage_path, '/', 1) <> o.business_id::text
     or split_part(p_storage_path, '/', 2) <> o.patient_member_id::text then
    raise exception 'The file is not in this patient''s folder.' using errcode = '22023';
  end if;
  if (select count(*) from lab_order_files where order_id = p_order) >= 5 then
    raise exception 'An order keeps up to 5 prescription files.' using errcode = 'P0001';
  end if;
  insert into lab_order_files (business_id, order_id, patient_member_id, storage_path, mime, size_bytes, created_by, created_by_name)
  values (o.business_id, o.id, o.patient_member_id, p_storage_path, p_mime, p_size, auth.uid(), sehat_lab_staff_name(o.business_id))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function sehat_lab_order_attach(uuid, text, text, integer) from public, anon;
grant execute on function sehat_lab_order_attach(uuid, text, text, integer) to authenticated;

create or replace function sehat_lab_order_files(p_order uuid)
returns table (id uuid, storage_path text, mime text, size_bytes integer, created_at timestamptz, created_by_name text)
language plpgsql stable security definer set search_path = public as $$
declare v_biz uuid;
begin
  select business_id into v_biz from lab_orders where lab_orders.id = p_order;
  if v_biz is null then return; end if;
  perform sehat_lab_check(v_biz, 'staff');
  return query select f.id, f.storage_path, f.mime, f.size_bytes, f.created_at, f.created_by_name
                 from lab_order_files f where f.order_id = p_order order by f.created_at;
end $$;
revoke all on function sehat_lab_order_files(uuid) from public, anon;
grant execute on function sehat_lab_order_files(uuid) to authenticated;

notify pgrst, 'reload schema';
