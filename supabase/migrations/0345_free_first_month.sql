-- ============================================================================
-- 0345 — The first month free for a new business
-- ============================================================================
-- Safe to re-run. Needs nothing from 0325–0344, so it can reach production on
-- its own.
--
-- Decided 29 Nov 2026:
--   • a new business (clinic, hospital, lab, pharmacy) that never paid may ask
--     for the first month free — once per mobile number;
--   • it starts only when an admin approves, and lasts plan_settings.free_trial_days;
--   • it covers the software plan and add-ons it picked; WhatsApp plans, the
--     social add-on and the marketing-only plan stay paid;
--   • unpaid at the end, the business goes back to 'pending' (dashboard locked,
--     listing hidden) and every record is kept. Paying brings it back.
--
-- No payments row is ever written for a free month: one would issue a ₹0 GST
-- invoice, announce a payment and use up coupons and Partner IDs. Approval only
-- sets what a payment would set — status, term_start, term_end and the modules.
-- A payment made during the month starts when the month ends (razorpay-order
-- already continues from a future term_end).
-- ============================================================================

alter table plan_settings add column if not exists free_trial_days integer not null default 0
  check (free_trial_days between 0 and 90);

create table if not exists free_trials (
  business_id   uuid primary key references businesses(id) on delete cascade,
  phone         text not null,                       -- last 10 digits
  addons        text[] not null default '{}',
  status        text not null default 'requested'
                  check (status in ('requested', 'approved', 'rejected', 'ended', 'paid')),
  requested_at  timestamptz not null default now(),
  decided_at    timestamptz,
  decided_by    uuid,
  note          text,
  starts_on     date,
  ends_on       date                                 -- the first day not covered
);
-- One free month per mobile number (a refused request does not use it up).
create unique index if not exists free_trials_phone_once on free_trials (phone) where status <> 'rejected';

alter table free_trials enable row level security;
drop policy if exists free_trials_read on free_trials;
create policy free_trials_read on free_trials for select to authenticated
  using (sehat_is_admin() or sehat_caller_role(business_id) is not null);
revoke all on free_trials from anon;
revoke insert, update, delete on free_trials from authenticated;
grant select on free_trials to authenticated;

-- Is the offer open? Public: the signup page asks before anyone logs in.
create or replace function sehat_trial_days()
returns integer language sql stable security definer set search_path = public as $$
  select coalesce((select free_trial_days from plan_settings where id), 0)
$$;
revoke all on function sehat_trial_days() from public;
grant execute on function sehat_trial_days() to anon, authenticated, service_role;

-- Why this business cannot have a free month, or null if it can.
create or replace function sehat_trial_blocker(p_business uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare b businesses; v_phone text;
begin
  select * into b from businesses where id = p_business;
  if b.id is null then return 'No such business.'; end if;
  if sehat_trial_days() <= 0 then return 'The free first month is not being offered right now.'; end if;
  if b.vertical not in ('clinic', 'hospital', 'lab', 'pharmacy') then return 'The free first month is for clinics, hospitals, labs and pharmacies.'; end if;
  if coalesce(to_jsonb(b)->>'plan_kind', 'software') = 'marketing' then return 'The marketing plan has no free month.'; end if;
  if b.status <> 'pending' or b.term_end is not null then return 'The free month is only for a new business.'; end if;
  if exists (select 1 from payments p where p.business_id = b.id and p.status = 'paid') then
    return 'The free month is only for a new business.';
  end if;
  v_phone := right(regexp_replace(coalesce(b.phone, ''), '\D', '', 'g'), 10);
  if length(v_phone) <> 10 then return 'Add a 10-digit mobile number to the business first.'; end if;
  if exists (select 1 from free_trials t where t.business_id = b.id) then return 'A free month was already asked for.'; end if;
  if exists (select 1 from free_trials t where t.phone = v_phone and t.status <> 'rejected') then
    return 'This mobile number has already had a free month.';
  end if;
  if exists (select 1 from businesses o join payments p on p.business_id = o.id and p.status = 'paid'
              where o.id <> b.id and right(regexp_replace(coalesce(o.phone, ''), '\D', '', 'g'), 10) = v_phone) then
    return 'This mobile number already has a Sehatsandhi plan.';
  end if;
  return null;
end $$;
revoke all on function sehat_trial_blocker(uuid) from public, anon, authenticated;

-- Ask for the free month: the owner, or the signup page just after registering
-- (the same 7 days in which razorpay-order takes a payment without a login).
create or replace function sehat_trial_request(p_business uuid, p_addons text[] default '{}')
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare b businesses; v_why text; v_addons text[];
begin
  select * into b from businesses where id = p_business for update;
  if b.id is null then raise exception 'No such business.' using errcode = 'P0002'; end if;
  if not (sehat_is_admin() or coalesce(sehat_caller_is_business(p_business), false)
          or b.created_at > now() - interval '7 days') then
    raise exception 'Sign in as the owner to ask for the free month.' using errcode = '42501';
  end if;
  v_why := sehat_trial_blocker(p_business);
  if v_why is not null then raise exception '%', v_why using errcode = 'P0001'; end if;
  select coalesce(array_agg(distinct a), '{}') into v_addons
    from unnest(coalesce(p_addons, '{}')) a where a in ('opd', 'ipd', 'pathology', 'diagnostics', 'pharmacy');
  insert into free_trials (business_id, phone, addons)
  values (b.id, right(regexp_replace(b.phone, '\D', '', 'g'), 10), v_addons);
  insert into email_outbox (kind, business_id, payload)
  values ('intl_notice', null, jsonb_build_object('to', 'admin',
    'subject', 'Free month requested — ' || b.name,
    'button', 'Open Admin → Free trials',
    'lines', jsonb_build_array(
      b.name || ' (' || b.vertical || ') asked for the free first month.',
      'Mobile: ' || b.phone,
      case when cardinality(v_addons) > 0 then 'Add-ons: ' || array_to_string(v_addons, ', ') else '' end,
      'Approve or refuse it in Admin → Free trials. The month starts when you approve.')));
  return jsonb_build_object('status', 'requested');
end $$;
revoke all on function sehat_trial_request(uuid, text[]) from public;
grant execute on function sehat_trial_request(uuid, text[]) to anon, authenticated, service_role;

-- Approving a business starts the free month it asked for, wherever the
-- approval is done (Admin → Free trials, or the plain Approve button on web or
-- in the app, which would otherwise leave it active with no end date).
create or replace function sehat_trial_on_activate()
returns trigger language plpgsql security definer set search_path = public as $$
declare t free_trials; v_today date := (now() at time zone 'Asia/Kolkata')::date; v_days integer; v_claims text;
begin
  if not (old.status = 'pending' and new.status = 'active' and new.term_end is null) then return new; end if;
  select * into t from free_trials where business_id = new.id and status = 'requested' for update;
  if t.business_id is null then return new; end if;
  v_days := greatest(sehat_trial_days(), 0);
  if v_days = 0 then v_days := 30; end if;      -- asked while it was on offer
  update free_trials set status = 'approved', decided_at = now(), decided_by = auth.uid(),
         starts_on = v_today, ends_on = v_today + v_days
   where business_id = new.id;
  -- Written as the database itself: a Sehatsandhi manager may approve, but the
  -- column guard (0145) lets a manager change only the status.
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '', true);
  update businesses set term_start = v_today, term_end = v_today + v_days where id = new.id;
  perform sehat_apply_plan_addons(new.id, t.addons, false);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return new;
end $$;
-- Named zz_ so it runs after the triggers that put the doctors live (0131).
drop trigger if exists zz_trial_on_activate on businesses;
create trigger zz_trial_on_activate after update of status on businesses
  for each row execute function sehat_trial_on_activate();

create or replace function sehat_admin_trial_decide(p_business uuid, p_approve boolean, p_note text default null)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  if not exists (select 1 from free_trials where business_id = p_business and status = 'requested') then
    raise exception 'No request is waiting for this business.' using errcode = 'P0001';
  end if;
  if p_approve then
    update businesses set status = 'active' where id = p_business and status = 'pending';
    if not found then raise exception 'This business is not waiting for approval.' using errcode = 'P0001'; end if;
    update free_trials set note = nullif(btrim(coalesce(p_note, '')), '') where business_id = p_business;
  else
    update free_trials set status = 'rejected', decided_at = now(), decided_by = auth.uid(),
           note = nullif(btrim(coalesce(p_note, '')), '')
     where business_id = p_business;
  end if;
end $$;
revoke all on function sehat_admin_trial_decide(uuid, boolean, text) from public, anon;
grant execute on function sehat_admin_trial_decide(uuid, boolean, text) to authenticated;

create or replace function sehat_admin_trial_days_set(p_days integer)
returns integer language plpgsql volatile security definer set search_path = public as $$
begin
  if not sehat_is_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
  update plan_settings set free_trial_days = coalesce(p_days, 0), updated_at = now() where id;
  return sehat_trial_days();
end $$;
revoke all on function sehat_admin_trial_days_set(integer) from public, anon;
grant execute on function sehat_admin_trial_days_set(integer) to authenticated;

create or replace function sehat_admin_trials()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (sehat_is_admin() or sehat_is_staff()) then raise exception 'Admins only.' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by (x->>'status' <> 'requested'), x->>'requested_at' desc) from (
    select jsonb_build_object('business_id', t.business_id, 'name', b.name, 'vertical', b.vertical, 'phone', b.phone,
             'addons', t.addons, 'status', t.status, 'requested_at', t.requested_at, 'starts_on', t.starts_on,
             'ends_on', t.ends_on, 'note', t.note) x
      from free_trials t join businesses b on b.id = t.business_id) q), '[]'::jsonb);
end $$;
revoke all on function sehat_admin_trials() from public, anon;
grant execute on function sehat_admin_trials() to authenticated;

-- What the owner's screens need: their own request, or whether they may ask.
create or replace function sehat_trial_mine(p_business uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare t free_trials;
begin
  if not (sehat_is_admin() or sehat_caller_role(p_business) is not null) then
    raise exception 'Not your business.' using errcode = '42501';
  end if;
  select * into t from free_trials where business_id = p_business;
  return jsonb_build_object(
    'status', t.status, 'starts_on', t.starts_on, 'ends_on', t.ends_on, 'note', t.note,
    'days', sehat_trial_days(),
    'can_ask', t.business_id is null and sehat_trial_blocker(p_business) is null);
end $$;
revoke all on function sehat_trial_mine(uuid) from public, anon;
grant execute on function sehat_trial_mine(uuid) to authenticated;

-- ── Reminders ───────────────────────────────────────────────────────────────
alter table billing_notifications drop constraint if exists billing_notifications_kind_check;
alter table billing_notifications add constraint billing_notifications_kind_check
  check (kind in ('renewal_reminder', 'pre_debit_notice', 'renewal_charged', 'renewal_failed', 'plan_change_notice',
                  'trial_ending', 'trial_ended')) not valid;

-- The monthly price to quote in a reminder; null if it cannot be worked out.
create or replace function sehat_trial_monthly(p_business uuid)
returns integer language plpgsql stable security definer set search_path = public as $$
declare v numeric;
begin
  begin v := (sehat_plan_quote(p_business, 1)->>'monthly')::numeric; exception when others then v := null; end;
  if coalesce(v, 0) <= 0 then
    begin v := sehat_business_renewal_price(p_business); exception when others then v := null; end;
  end if;
  return nullif(round(coalesce(v, 0)), 0);
end $$;
revoke all on function sehat_trial_monthly(uuid) from public, anon, authenticated;

-- Every night: notice who paid, end the unpaid months, queue the reminders
-- (7 and 2 days before, and on the day). They go whatever the auto-renew tick
-- says: nothing is charged by itself.
create or replace function sehat_trial_nightly()
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Kolkata')::date; r record; v_paid int; v_ended int := 0; v_queued int := 0; n int;
begin
  update free_trials t set status = 'paid'
   where t.status in ('approved', 'ended')
     and exists (select 1 from payments p where p.business_id = t.business_id and p.status = 'paid'
                   and p.type in ('listing', 'subscription'));
  get diagnostics v_paid = row_count;

  for r in
    select t.business_id, t.ends_on, b.name, b.email, b.phone
      from free_trials t join businesses b on b.id = t.business_id
     where t.status = 'approved' and t.ends_on <= v_today
       for update of t
  loop
    -- A term an admin has since extended is left alone.
    update businesses set status = 'pending'
     where id = r.business_id and status = 'active' and term_end <= v_today;
    if found then
      insert into billing_notifications (business_id, kind, term_end, days_before, amount, email, phone, payload)
      values (r.business_id, 'trial_ended', r.ends_on, 0, sehat_trial_monthly(r.business_id), r.email, r.phone,
              jsonb_build_object('business_name', r.name, 'term_end', r.ends_on))
      on conflict do nothing;
    end if;
    update free_trials set status = 'ended' where business_id = r.business_id;
    v_ended := v_ended + 1;
  end loop;

  insert into billing_notifications (business_id, kind, term_end, days_before, amount, email, phone, payload)
  select t.business_id, 'trial_ending', t.ends_on, t.ends_on - v_today, sehat_trial_monthly(t.business_id), b.email, b.phone,
         jsonb_build_object('business_name', b.name, 'term_end', t.ends_on)
    from free_trials t join businesses b on b.id = t.business_id
   where t.status = 'approved' and b.status = 'active' and b.term_end = t.ends_on
     and t.ends_on - v_today in (7, 2)
  on conflict do nothing;
  get diagnostics v_queued = row_count;

  update billing_notifications set status = 'skipped', last_error = 'out of date before it could be sent'
   where status in ('pending', 'failed') and attempts < 3 and kind in ('trial_ending', 'trial_ended')
     and created_at < now() - interval '3 days';

  return jsonb_build_object('paid', v_paid, 'ended', v_ended, 'reminders', v_queued);
end $$;
revoke all on function sehat_trial_nightly() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then return; end if;
  perform cron.unschedule(jobid) from cron.job where jobname = 'free-trials';
  perform cron.schedule('free-trials', '40 18 * * *', 'select sehat_trial_nightly()');   -- 00:10 IST
end $$;

-- ── A free month is not "paying" in the numbers (0209) ──────────────────────
create or replace view partner_plan_status as
  select b.id as business_id, b.name, b.vertical, b.status, b.pricing_plan_code, b.term_start, b.term_end,
         (b.term_end is not null and b.term_end >= (now() at time zone 'Asia/Kolkata')::date
          and not exists (select 1 from free_trials t where t.business_id = b.id and t.status = 'approved')) as paying_now,
         (select max(r.paid_on) from revenue_ledger r where r.business_id = b.id) as last_paid_on,
         sehat_pin_district_key(coalesce(b.own_pin_code, b.pin_codes[1])) as district_key
    from businesses b;

-- ── A business cannot change its own plan columns ───────────────────────────
-- businesses_update_own (0057) lets an owner update any column of their own row,
-- including status and term_end: one API call was a free plan for ever. These
-- are written by payments (service role) and by functions that run as the
-- database; a direct write needs a Sehatsandhi admin or manager. Deliberately
-- not security definer: current_user must be who is really writing.
create or replace function sehat_business_plan_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  v_cols text[] := array['status', 'term_start', 'term_end', 'months_paid', 'opd_module', 'ipd_module', 'pharmacy_module',
                         'lab_module', 'social_addon', 'free_addons', 'plan_kind', 'locked_monthly_price', 'is_demo', 'plans_from'];
  v_col text; v_old jsonb; v_new jsonb;
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if sehat_is_admin() or sehat_is_manager() then return new; end if;
  v_old := to_jsonb(old); v_new := to_jsonb(new);
  foreach v_col in array v_cols loop
    if (v_old -> v_col) is distinct from (v_new -> v_col) then
      raise exception 'Your plan (%) is changed by payment or by Sehatsandhi, not directly.', v_col using errcode = '42501';
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists b_business_plan_guard on businesses;
create trigger b_business_plan_guard before update on businesses
  for each row execute function sehat_business_plan_guard();

-- 0340 (not on every database) called the one-month term a paid trial.
update vertical_term_prices set label = 'Monthly', updated_at = now() where label = 'Paid trial (1 month)';

notify pgrst, 'reload schema';
