-- ============================================================================
-- 0371 — Doctors' meet: prepare a registered doctor's clinic setup
-- ============================================================================
-- AFTER 0370. Safe to re-run. SANDBOX FIRST.
--
-- An admin presses "Prepare setup" on a registration. That creates the doctor's business as PENDING (hidden
-- from the public until an admin approves it) with the doctor attached, and links it to the registration.
-- Nothing is sent and nothing is public. The doctor claims it by signing in with the mobile they registered
-- (the existing phone login attaches their login to every business and doctor row with that mobile); an admin
-- then approves it in the usual Pending list, which is when its page and QR code go live.
--
-- Not a duplicate maker: running it again returns the same business; a business with the same mobile AND the
-- same name is linked instead of creating a second one. A business with the same mobile but another name is
-- left alone (one mobile may own several businesses).
-- ============================================================================
alter table event_leads add column if not exists business_id uuid references businesses(id) on delete set null;
alter table event_leads add column if not exists setup_at timestamptz;

create or replace function sehat_admin_event_prepare_setup(p_id uuid)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  l event_leads;
  v_ten text;
  v_name text;
  v_doctor text;
  v_vertical text;
  v_text text;
  v_biz uuid;
  v_pid uuid;
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  select * into l from event_leads where id = p_id for update;
  if not found then raise exception 'No such registration.' using errcode = '22023'; end if;
  if not l.consent then raise exception 'This doctor has not agreed to be contacted.' using errcode = '22023'; end if;
  if l.business_id is not null and exists (select 1 from businesses where id = l.business_id) then return l.business_id; end if;

  v_ten := sehat_norm_phone(l.phone);
  if v_ten is null then raise exception 'The mobile number is not valid.' using errcode = '22023'; end if;
  v_doctor := 'Dr. ' || regexp_replace(btrim(l.name), '^dr\.?\s+', '', 'i');
  v_name := coalesce(nullif(btrim(l.clinic_name), ''), v_doctor || '''s Clinic');
  v_text := lower(coalesce(l.clinic_name, '') || ' ' || coalesce(l.speciality, ''));
  v_vertical := case
    when v_text ~ '(pharm|medical store|chemist)' then 'pharmacy'
    when v_text ~ '(lab|patholog|diagnos|imaging)' then 'lab'
    when coalesce(l.beds, 0) > 0 or v_text ~ 'hospital' then 'hospital'
    else 'clinic' end;

  select id into v_biz from businesses
   where phone = v_ten and lower(btrim(name)) = lower(btrim(v_name)) order by created_at limit 1;
  if v_biz is null then
    insert into businesses (name, vertical, address, phone, status)
    values (v_name, v_vertical, nullif(btrim(coalesce(l.city, '')), ''), v_ten, 'pending')
    returning id into v_biz;
  end if;

  select id into v_pid from practitioners where phone = v_ten and lower(btrim(full_name)) = lower(v_doctor) order by created_at limit 1;
  if v_pid is null then
    insert into practitioners (full_name, speciality, phone, status)
    values (v_doctor, nullif(btrim(coalesce(l.speciality, '')), ''), v_ten, 'pending')
    returning id into v_pid;
  end if;
  insert into business_practitioners (business_id, practitioner_id, role, is_primary, status)
  values (v_biz, v_pid, 'doctor', not exists (select 1 from business_practitioners x where x.practitioner_id = v_pid and x.is_primary), 'pending')
  on conflict (business_id, practitioner_id) do nothing;

  update event_leads set business_id = v_biz, setup_at = now(), updated_at = now(),
         status = case when status in ('new', 'contacted') then 'setup_ready' else status end
   where id = p_id;
  return v_biz;
end $$;

revoke all on function sehat_admin_event_prepare_setup(uuid) from public, anon;
grant execute on function sehat_admin_event_prepare_setup(uuid) to authenticated;
notify pgrst, 'reload schema';
