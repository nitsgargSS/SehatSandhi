-- ============================================================================
-- 0365 — Security audit batch 2 (10 Dec 2026)
-- ============================================================================
-- AFTER 0364. Safe to re-run. SANDBOX FIRST.
--  H4   the "business email = my email" ownership route required nothing to prove the email.
--       It now needs a CONFIRMED email on the login (auth.users.email_confirmed_at).
--  H5   attaching an existing doctor to a new business gave that business's owner the power to edit
--       the doctor's profile. Only an ACTIVE affiliation does now (a pending attach is admin-reviewed).
--  DB-04/07  anonymous visitors no longer read a clinic's login email, auth id, billing, tax or
--       renewal/mandate columns. (Signed-in roles are unchanged; see the report for the rest.)
--  DB-05 the opt-out list (phone numbers) is no longer readable or writable by anonymous visitors.
--  DB-06 ratings no longer expose the phone hash or appointment id.
--  DB-09 a clinic cannot re-home a patient member under another phone, nor edit ABHA verification
--       directly (the functions that do it run as the database).
--  DB-16 increment_code_usage gets a fixed search_path.
-- ============================================================================

-- H4 ─ a confirmed email on the login.
create or replace function sehat_caller_email_confirmed()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null);
$$;
revoke all on function sehat_caller_email_confirmed() from public, anon;
grant execute on function sehat_caller_email_confirmed() to authenticated, service_role;

create or replace function sehat_caller_role(p_business uuid)
returns text language sql stable security definer set search_path to 'public' as $$
  select case when sehat_caller_password_expired() then null else (
    select case
      when exists (
        select 1 from businesses b
         where b.id = p_business
           and ((b.auth_uid is not null and b.auth_uid = auth.uid())
             or (b.email is not null and b.email <> '' and b.email = auth.jwt() ->> 'email' and sehat_caller_email_confirmed()))
      ) then 'owner'
      else (
        select bp.role
          from business_practitioners bp
          join practitioners p on p.id = bp.practitioner_id
         where bp.business_id = p_business
           and p.auth_uid = auth.uid()
           and bp.status <> 'suspended'
           and not coalesce(bp.awaiting_payment, false)
           and bp.can_login_web
         order by case bp.role when 'owner' then 0 when 'doctor' then 1 when 'manager' then 2 else 3 end
         limit 1
      )
    end
  ) end;
$$;

create or replace function sehat_caller_business_ids()
returns setof uuid language sql stable security definer set search_path to 'public' as $$
  select b.id from businesses b
   where not sehat_caller_password_expired()
     and b.auth_uid is not null and b.auth_uid = auth.uid()
  union
  select b.id from businesses b
   where not sehat_caller_password_expired()
     and b.email is not null and b.email <> '' and b.email = auth.jwt() ->> 'email'
     and sehat_caller_email_confirmed()
  union
  select bp.business_id
    from business_practitioners bp
    join practitioners p on p.id = bp.practitioner_id
   where not sehat_caller_password_expired()
     and p.auth_uid = auth.uid()
     and bp.status <> 'suspended'
     and not coalesce(bp.awaiting_payment, false)
     and bp.can_login_web;
$$;

-- H5 ─ only an ACTIVE affiliation lets a clinic's owner or manager edit a doctor.
create or replace function sehat_caller_may_edit_practitioner(p_practitioner uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from practitioners p where p.id = p_practitioner and p.auth_uid is not null and p.auth_uid = auth.uid())
      or exists (select 1 from business_practitioners bp
                  where bp.practitioner_id = p_practitioner and bp.status = 'active'
                    and sehat_caller_role(bp.business_id) in ('owner', 'manager'));
$$;

-- DB-04/07 ─ anonymous visitors see a clinic's public listing, not its private columns.
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'businesses'
     and column_name not in ('email', 'auth_uid', 'razorpay_customer_id', 'razorpay_subscription_id', 'mandate_status', 'mandate_max_amount',
                             'renewal_term_months', 'renewal_price', 'renewal_addons', 'renewal_plan_addons', 'renewal_whatsapp',
                             'renewal_whatsapp_plan', 'next_addons', 'next_addons_from', 'verification_notes', 'discount_code',
                             'discount_applied', 'gstin', 'gst_legal_name', 'billing_address', 'pharmacy_gstin', 'pharmacy_drug_licence',
                             'first_source_type', 'first_source_detail', 'first_seen_at', 'plan_notice_at', 'pharmacy_module_set_by', 'lab_module_set_by');
  execute 'revoke select on businesses from anon';
  execute format('grant select (%s) on businesses to anon', v_cols);
end $$;

-- DB-05 ─ the opt-out list is for the database's own functions.
drop policy if exists allow_read_optouts on opt_outs;
drop policy if exists allow_insert_optouts on opt_outs;
revoke all on opt_outs from anon;

-- DB-06 ─ ratings without the phone hash and appointment id.
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'ratings' and column_name not in ('patient_phone_hash', 'appointment_id');
  execute 'revoke select on ratings from anon, authenticated';
  execute format('grant select (%s) on ratings to anon, authenticated', v_cols);
end $$;

-- DB-09 ─ a clinic's direct edit cannot move a member to another phone or fake ABHA verification.
create or replace function sehat_member_claims_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if sehat_is_admin() then return new; end if;
  if new.patient_id is distinct from old.patient_id
     or new.abha_verified_at is distinct from old.abha_verified_at
     or (new.abha_number is distinct from old.abha_number and new.abha_verified_at is not null) then
    raise exception 'That detail is changed through the patient screens, not directly.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists a_member_claims_guard on patient_members;
create trigger a_member_claims_guard before update on patient_members for each row execute function sehat_member_claims_guard();

-- DB-16 ─ the one definer function without a fixed search_path.
alter function increment_code_usage() set search_path = public;

notify pgrst, 'reload schema';
