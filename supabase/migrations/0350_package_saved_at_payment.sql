-- ============================================================================
-- 0350 — The package a business paid for is kept, so renewals price it right
-- ============================================================================
-- AFTER 0349. Safe to re-run. SANDBOX FIRST.
--
-- On the simple price list (0348) a payment records its tier as 'pkg_clinic',
-- 'pkg_clinic_plus' or 'pkg_hospital' (payments.plan_tier). When the payment
-- is fulfilled, the business now keeps that as businesses.plan_package, which
-- the quote reads at renewal. Without it a Clinic Plus clinic with a fifth
-- doctor would be quoted as a Hospital.
--
-- This is 0273's sehat_fulfil_plan_addons with that one step added.
-- ============================================================================

create or replace function sehat_fulfil_plan_addons(p_payment uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare p payments;
begin
  select * into p from payments where id = p_payment and status = 'paid';
  if p.id is null or p.plan_addons is null or p.business_id is null then return; end if;
  -- 0350: the package this payment is for.
  if p.plan_tier like 'pkg\_%' and substr(p.plan_tier, 5) in ('clinic', 'clinic_plus', 'hospital') then
    update businesses set plan_package = substr(p.plan_tier, 5) where id = p.business_id and pricing_model = 'packages';
  end if;
  perform sehat_apply_plan_addons(p.business_id, p.plan_addons, true);
  update businesses set next_addons = p.plan_addons, next_addons_from = coalesce(p.term_start, current_date),
                        renewal_plan_addons = p.plan_addons
   where id = p.business_id;
  if coalesce(p.term_start, current_date) <= (now() at time zone 'Asia/Kolkata')::date then
    perform sehat_apply_plan_addons(p.business_id, p.plan_addons, false);
    update businesses set next_addons = null, next_addons_from = null where id = p.business_id;
  end if;
end $$;
revoke all on function sehat_fulfil_plan_addons(uuid) from public, anon, authenticated;
grant execute on function sehat_fulfil_plan_addons(uuid) to service_role;
