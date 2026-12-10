-- ============================================================================
-- 0362 — Security audit batch 1 (9–10 Dec 2026)
-- ============================================================================
-- AFTER 0361. Safe to re-run. SANDBOX FIRST.
--
--  H1  An owner could set their own renewal_price (and other money columns). The plan guard
--      (0351) was a denylist that missed them. Extended.
--  H2  Any signed-in user could call sehat_link_patient_to_business and so read any patient.
--      Closed (the visit trigger and register function are SECURITY DEFINER and keep working),
--      and a visit/document can no longer be written for a patient the clinic is not linked to.
--  C1  (code, not SQL) razorpay-verify / fulfilment now bind a payment row to its own order.
--      Here: a payment id can belong to one payment row only.
--  DB-08/17  Purge and invoice functions were callable by any signed-in user.
--  DB-12 sehat_patient_household answered for a patient of another clinic.
--  DB-13 a document's storage_path must sit under the clinic's own folder.
-- ============================================================================

-- H1 ─ the plan guard, with the money and identity columns added.
create or replace function sehat_business_plan_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  v_cols text[] := array['status', 'term_start', 'term_end', 'months_paid', 'opd_module', 'ipd_module', 'pharmacy_module',
                         'lab_module', 'social_addon', 'free_addons', 'plan_kind', 'locked_monthly_price', 'is_demo', 'plans_from',
                         'pricing_model', 'plan_package',
                         'renewal_price', 'renewal_term_months', 'renewal_addons', 'renewal_plan_addons', 'renewal_whatsapp',
                         'renewal_whatsapp_plan', 'next_addons', 'next_addons_from', 'pricing_plan_code', 'vertical',
                         'finance_module', 'mandate_status', 'mandate_max_amount', 'razorpay_customer_id', 'razorpay_subscription_id',
                         'phone_verified_at', 'auth_uid'];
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

-- C1 ─ one Razorpay payment id belongs to one payment row (skipped, with a notice, if old data has duplicates).
do $$ begin
  create unique index if not exists payments_razorpay_payment_id_uq on payments (razorpay_payment_id) where razorpay_payment_id is not null;
exception when others then
  raise notice 'payments_razorpay_payment_id_uq not created: %', sqlerrm;
end $$;

-- H2 ─ nobody but the database itself links a patient to a clinic.
revoke all on function sehat_link_patient_to_business(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function sehat_link_patient_to_business(uuid, uuid, text, text) to service_role;

-- A clinic writes a visit or a document only for a patient it is linked to (checked when a signed-in
-- person writes; the database's own functions are not affected).
create or replace function sehat_require_linked_patient()
returns trigger language plpgsql set search_path = public as $$   -- invoker: current_user must be the caller's role
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.patient_member_id is not null and new.business_id is not null
     and not exists (select 1 from business_patients where business_id = new.business_id and patient_member_id = new.patient_member_id) then
    raise exception 'That patient is not registered here.' using errcode = 'P0002';
  end if;
  return new;
end $$;
drop trigger if exists a_require_linked_patient on patient_visits;
create trigger a_require_linked_patient before insert on patient_visits for each row execute function sehat_require_linked_patient();
drop trigger if exists a_require_linked_patient on patient_documents;
create trigger a_require_linked_patient before insert on patient_documents for each row execute function sehat_require_linked_patient();

-- DB-13 ─ a signed-in person cannot point a document at another clinic's folder.
create or replace function sehat_document_path_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.storage_path is not null and split_part(new.storage_path, '/', 1) <> new.business_id::text then
    raise exception 'A document must be stored in your own clinic folder.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists a_document_path_guard on patient_documents;
create trigger a_document_path_guard before insert or update of storage_path on patient_documents for each row execute function sehat_document_path_guard();

-- DB-08 / DB-17 ─ housekeeping and invoice functions are for the service key only.
revoke all on function sehat_purge_old_site_events(integer) from public, anon, authenticated;
revoke all on function sehat_purge_stale_visitor_locations(integer) from public, anon, authenticated;
revoke all on function sehat_purge_login_codes() from public, anon, authenticated;
grant execute on function sehat_purge_old_site_events(integer) to service_role;
grant execute on function sehat_purge_stale_visitor_locations(integer) to service_role;
grant execute on function sehat_purge_login_codes() to service_role;
revoke all on function sehat_issue_invoice(uuid) from public, anon, authenticated;
grant execute on function sehat_issue_invoice(uuid) to service_role;

-- DB-12 ─ the household of a patient only for a clinic the patient is linked to.
create or replace function sehat_patient_household(p_business uuid, p_member uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not sehat_caller_owns_business(p_business) then raise exception 'Not your clinic.' using errcode = '42501'; end if;
  if not exists (select 1 from business_patients where business_id = p_business and patient_member_id = p_member) then
    raise exception 'That patient is not registered here.' using errcode = 'P0002';
  end if;
  return (select jsonb_build_object('phone', p.phone,
            'others', coalesce((select jsonb_agg(x.full_name order by x.full_name) from patient_members x
                                 where x.patient_id = p.id and x.id <> p_member and x.status = 'active'), '[]'))
            from patient_members m join patients p on p.id = m.patient_id where m.id = p_member);
end $$;

notify pgrst, 'reload schema';
