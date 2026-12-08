-- ============================================================================
-- 0348 — Simple pricing: three packages, two extras
-- ============================================================================
-- AFTER 0347. Safe to re-run. SANDBOX FIRST; prod only when Nitin says so.
--
-- Decided with Nitin, 8 Dec 2026 (see memory "pricing-simplification-2026-12"):
--
--   Clinic        ₹2,000  up to 2 doctors, 3 staff logins; ₹500 per extra doctor
--   Clinic Plus   ₹3,500  up to 4 doctors, 12 staff; IPD (10 beds), pharmacy, pathology
--   Hospital     ₹10,000  up to 15 doctors, 40 staff; IPD (50 beds), pharmacy, pathology
--   Extras        Diagnostics +₹1,500 (Clinic Plus / Hospital), Pharmacy +₹1,000
--                 (Clinic only), Patient Connect ₹1,500 (own WhatsApp number + full
--                 website; on any package, or alone instead of the old marketing plan)
--   Extra doctor ₹500, extra bed ₹100 (above the package's beds), extra staff
--   login ₹50 (5 for ₹250, as before). No bundle percentages.
--   Labs / stores: Pathology Lab ₹1,500, Pharmacy ₹1,500, Diagnostic Centre ₹3,000.
--   Ambulances unchanged.
--
-- NOT in this migration (later steps): the free month inside the yearly price
-- (step 2), WhatsApp included / Patient Connect fulfilment (step 3), the wizard,
-- plan screen, pricing page and admin card (step 4).
--
-- Existing businesses keep their price: every business that exists when this
-- runs is marked pricing_model = 'legacy' and is quoted by the old function
-- (renamed sehat_plan_quote_legacy), unchanged. New businesses get 'packages'.
-- ============================================================================

-- ── 1. Which price list a business is on ───────────────────────────────────
alter table businesses add column if not exists pricing_model text not null default 'legacy';
alter table businesses drop constraint if exists businesses_pricing_model_check;
alter table businesses add constraint businesses_pricing_model_check check (pricing_model in ('legacy', 'packages'));
-- Rows that exist now took 'legacy'; every business made from now on is on packages.
alter table businesses alter column pricing_model set default 'packages';

alter table businesses add column if not exists plan_package text;
alter table businesses drop constraint if exists businesses_plan_package_check;
alter table businesses add constraint businesses_plan_package_check check (plan_package is null or plan_package in ('clinic', 'clinic_plus', 'hospital'));

-- ── 2. The catalogue ───────────────────────────────────────────────────────
alter table plan_tiers drop constraint if exists plan_tiers_family_check;
alter table plan_tiers add constraint plan_tiers_family_check
  check (family in ('core', 'lab_pathology', 'lab_diagnostic', 'lab_both', 'pharmacy', 'marketing', 'package'));
-- What a package includes (module codes the apply function understands) and its beds.
alter table plan_tiers add column if not exists includes text[] not null default '{}';
alter table plan_tiers add column if not exists beds_included integer;

insert into plan_tiers (code, family, label, max_doctors, staff_included, monthly_price, extra_doctor_price, sort_order, is_enabled, includes, beds_included) values
  ('pkg_clinic',      'package', 'Clinic',      2,  3,  2000, 500, 110, true, '{}',                 null),
  ('pkg_clinic_plus', 'package', 'Clinic Plus', 4, 12,  3500, 500, 120, true, '{ipd,pathology}',    10),
  ('pkg_hospital',    'package', 'Hospital',   15, 40, 10000, 500, 130, true, '{ipd,pathology}',    50)
on conflict (code) do nothing;

-- Labs and the pharmacy store: the new prices (nobody is on them yet).
update plan_tiers set monthly_price = 1500, updated_at = now() where code = 'lab_pathology';
update plan_tiers set monthly_price = 3000, staff_included = 8, updated_at = now() where code in ('lab_diagnostic', 'lab_both');
update plan_tiers set monthly_price = 1500, updated_at = now() where code = 'pharmacy';

alter table plan_addons drop constraint if exists plan_addons_code_check;
alter table plan_addons add constraint plan_addons_code_check
  check (code in ('ipd', 'pathology', 'diagnostics', 'pharmacy', 'opd', 'social', 'connect'));
-- price_pkg / logins_pkg: what the extra costs and brings on a package. Null price = not an extra there.
alter table plan_addons add column if not exists price_pkg integer check (price_pkg is null or price_pkg >= 0);
alter table plan_addons add column if not exists logins_pkg integer not null default 0 check (logins_pkg >= 0);
-- The old pages must not list it.
alter table plan_addons add column if not exists pkg_only boolean not null default false;

insert into plan_addons (code, label, description, monthly_price, logins_included, sort_order, is_enabled, pkg_only)
values ('connect', 'Patient Connect',
        'Your own WhatsApp number with automatic messages and your booking menu, plus your full website on your own domain, with your Facebook and Instagram pages on it',
        1500, 0, 70, true, true)
on conflict (code) do nothing;
update plan_addons set price_pkg = 1500, logins_pkg = 3 where code = 'diagnostics';
update plan_addons set price_pkg = 1000, logins_pkg = 0 where code = 'pharmacy';
update plan_addons set price_pkg = 1500, logins_pkg = 0 where code = 'connect';

-- ── 3. The quote ───────────────────────────────────────────────────────────
-- The old function keeps pricing the old way, for old customers (and labs/stores).
do $$
begin
  if exists (select 1 from pg_proc where proname = 'sehat_plan_quote' and pronargs = 9)
     and not exists (select 1 from pg_proc where proname = 'sehat_plan_quote_legacy') then
    alter function sehat_plan_quote(uuid, integer, text[], text, integer, integer, integer, text, text) rename to sehat_plan_quote_legacy;
  end if;
end $$;
revoke all on function sehat_plan_quote_legacy(uuid, integer, text[], text, integer, integer, integer, text, text) from public, anon, authenticated;

create or replace function sehat_plan_quote(
  p_business uuid, p_months integer,
  p_addons text[] default null, p_vertical text default null,
  p_doctors integer default null, p_staff integer default null, p_beds integer default null,
  p_lab_kind text default null, p_kind text default null, p_package text default null
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s plan_settings;
  b businesses;
  t plan_tiers;
  a plan_addons;
  v_vertical text;
  v_kind text;
  v_code text;
  v_doctors integer;
  v_staff integer;
  v_beds integer;
  v_in text[];
  v_extras text[];
  v_modules text[];
  v_free text[] := '{}';
  v_factor numeric;
  v_lines jsonb := '[]'::jsonb;
  v_extra_doctors integer := 0;
  v_extra_beds integer := 0;
  v_allow integer;
  v_packs integer := 0;
  v_staff_cost numeric := 0;
  v_addon_sum numeric := 0;
  v_line numeric;
  v_monthly numeric;
  v_marketing boolean;
begin
  select * into s from plan_settings where id;
  if p_business is not null then select * into b from businesses where id = p_business; end if;
  v_vertical := coalesce(b.vertical, p_vertical);
  v_kind := coalesce(p_kind, b.plan_kind, 'software');

  -- Old customers, labs, stores and ambulances are priced as before.
  if coalesce(b.pricing_model, 'packages') = 'legacy' or v_vertical not in ('clinic', 'hospital') then
    return sehat_plan_quote_legacy(p_business, p_months, p_addons, p_vertical, p_doctors, p_staff, p_beds, p_lab_kind, p_kind);
  end if;

  v_marketing := v_kind = 'marketing';
  v_factor := case p_months when 1 then 1 when 6 then s.months6_factor when 12 then s.months12_factor else p_months end;
  if p_business is not null then v_free := coalesce(b.free_addons, '{}'); end if;
  if 'social' = any(v_free) then v_free := v_free || 'connect'; end if;

  v_in := coalesce(p_addons, sehat_business_addons(p_business), '{}');
  v_doctors := greatest(coalesce(p_doctors,
    (select count(*) from business_practitioners bp where bp.business_id = p_business and bp.role in ('doctor', 'owner')
        and bp.status <> 'suspended' and exists (select 1 from practitioners p where p.id = bp.practitioner_id))::integer, 0), 1);
  v_staff := coalesce(p_staff,
    (select count(*) from business_practitioners bp where bp.business_id = p_business
        and bp.role not in ('doctor', 'owner') and bp.status <> 'suspended')::integer, 0);
  v_beds := coalesce(p_beds, (select count(*) from beds x where x.business_id = p_business and x.is_active)::integer, 0);

  -- Which plan: Patient Connect alone, or a package.
  if v_marketing then
    select * into t from plan_tiers where code = 'marketing';
  else
    v_code := case
      when p_package in ('clinic', 'clinic_plus', 'hospital') then 'pkg_' || p_package
      when b.plan_package is not null then 'pkg_' || b.plan_package
      -- No package named yet (the old wizard, or a count only): from what is switched on.
      when 'ipd' = any(v_in) or 'pathology' = any(v_in) then
        case when v_vertical = 'hospital' or v_doctors > 4 then 'pkg_hospital' else 'pkg_clinic_plus' end
      when v_vertical = 'hospital' then 'pkg_hospital'
      else 'pkg_clinic' end;
    select * into t from plan_tiers where code = v_code and is_enabled;
  end if;
  if t.code is null then return null; end if;

  -- The extras this package can take ('social' from the old model is Patient Connect).
  if v_marketing then
    v_extras := array['connect'];
  else
    v_extras := array(
      select distinct x from (select case when y = 'social' then 'connect' else y end as x from unnest(v_in) y) q
       where x in ('diagnostics', 'pharmacy', 'connect')
         and (x = 'connect'
              or (x = 'diagnostics' and 'ipd' = any(t.includes))       -- Clinic Plus and Hospital
              or (x = 'pharmacy' and not ('ipd' = any(t.includes))))   -- Clinic only: the others include it
       order by x);
  end if;

  v_lines := v_lines || jsonb_build_object('kind', 'plan',
    'label', t.label || case when v_marketing then '' else ' — up to ' || t.max_doctors || ' doctors' end,
    'monthly', t.monthly_price);

  if not v_marketing then
    v_extra_doctors := greatest(0, v_doctors - t.max_doctors);
    if v_extra_doctors > 0 and t.extra_doctor_price > 0 then
      v_lines := v_lines || jsonb_build_object('kind', 'doctors',
        'label', v_extra_doctors || ' more doctor' || case when v_extra_doctors = 1 then '' else 's' end || ' × ₹' || t.extra_doctor_price,
        'monthly', v_extra_doctors * t.extra_doctor_price);
    else
      v_extra_doctors := 0;
    end if;
    if 'ipd' = any(t.includes) and v_beds > coalesce(t.beds_included, 0) then
      v_extra_beds := v_beds - coalesce(t.beds_included, 0);
      v_lines := v_lines || jsonb_build_object('kind', 'beds',
        'label', v_extra_beds || ' bed' || case when v_extra_beds = 1 then '' else 's' end || ' over the ' || t.beds_included || ' included × ₹' || s.ipd_bed_price,
        'monthly', v_extra_beds * s.ipd_bed_price);
    end if;
  end if;

  v_allow := t.staff_included;
  for a in select * from plan_addons where code = any(v_extras) and is_enabled and price_pkg is not null order by sort_order loop
    v_line := case when a.code = any(v_free) then 0 else a.price_pkg end;
    v_addon_sum := v_addon_sum + v_line;
    v_allow := v_allow + a.logins_pkg;
    v_lines := v_lines || jsonb_build_object('kind', 'addon', 'code', a.code,
      'label', a.label || case when a.code = any(v_free) then ' — free for you' else '' end,
      'free', a.code = any(v_free), 'monthly', v_line);
  end loop;

  if not v_marketing and v_staff > v_allow then
    v_packs := ceil((v_staff - v_allow)::numeric / s.staff_pack_size);
    v_staff_cost := v_packs * s.staff_pack_price;
    v_lines := v_lines || jsonb_build_object('kind', 'staff', 'label', (v_staff - v_allow) || ' staff over the ' || v_allow || ' included — '
                                             || v_packs || ' × ' || s.staff_pack_size || ' logins', 'monthly', v_staff_cost);
  end if;

  -- The modules to switch on: what the package includes plus the extras, with
  -- Patient Connect's website as the old 'social' code the apply function knows.
  v_modules := array(select distinct x from unnest(coalesce(t.includes, '{}') ||
                       array(select case when e = 'connect' then 'social' else e end from unnest(v_extras) e)) x order by x);

  v_monthly := t.monthly_price + v_extra_doctors * t.extra_doctor_price + v_extra_beds * s.ipd_bed_price + v_addon_sum + v_staff_cost;
  return jsonb_build_object(
    'model', 'packages', 'package', t.code,
    'live', s.tiered_live,
    'tiered_live', s.tiered_live, 'plans_from', b.plans_from,
    'family', case when v_marketing then 'marketing' else 'core' end,
    'plan_kind', case when v_marketing then 'marketing' else 'software' end,
    'tier', t.code, 'tier_label', t.label,
    'doctors', v_doctors, 'doctors_included', t.max_doctors, 'staff', v_staff, 'staff_included', v_allow, 'beds', v_beds,
    'beds_included', t.beds_included,
    'addons', to_jsonb(v_modules), 'extras', to_jsonb(v_extras), 'bundle_pct', 0,
    'pharmacy_included', 'ipd' = any(t.includes),
    'subscription_monthly', t.monthly_price + v_extra_doctors * t.extra_doctor_price + v_extra_beds * s.ipd_bed_price + v_staff_cost,
    'addons_monthly', v_addon_sum,
    'monthly', v_monthly, 'months', p_months, 'factor', v_factor,
    'lines', (select jsonb_agg(l || jsonb_build_object('amount', round((l->>'monthly')::numeric * v_factor))) from jsonb_array_elements(v_lines) l),
    'total', round(v_monthly * v_factor));
end $$;
revoke all on function sehat_plan_quote(uuid, integer, text[], text, integer, integer, integer, text, text, text) from public;
grant execute on function sehat_plan_quote(uuid, integer, text[], text, integer, integer, integer, text, text, text) to anon, authenticated, service_role;

-- ── 4. Admins edit the new numbers too ─────────────────────────────────────
-- (0279's function, with the package columns added — keep its go-live notice.)
create or replace function sehat_admin_set_plan_pricing(p jsonb)
returns void language plpgsql volatile security definer set search_path = public as $$
declare
  x jsonb;
  v_was boolean := (select tiered_live from plan_settings where id);
  v_who text := (select email from auth.users where id = auth.uid());
begin
  if not sehat_is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  if p ? 'settings' then
    update plan_settings set
      tiered_live = coalesce((p->'settings'->>'tiered_live')::boolean, tiered_live),
      months6_factor = coalesce((p->'settings'->>'months6_factor')::numeric, months6_factor),
      months12_factor = coalesce((p->'settings'->>'months12_factor')::numeric, months12_factor),
      staff_pack_size = coalesce((p->'settings'->>'staff_pack_size')::integer, staff_pack_size),
      staff_pack_price = coalesce((p->'settings'->>'staff_pack_price')::integer, staff_pack_price),
      bundle2_pct = coalesce((p->'settings'->>'bundle2_pct')::numeric, bundle2_pct),
      bundle3_pct = coalesce((p->'settings'->>'bundle3_pct')::numeric, bundle3_pct),
      ipd_beds_included = coalesce((p->'settings'->>'ipd_beds_included')::integer, ipd_beds_included),
      ipd_bed_price = coalesce((p->'settings'->>'ipd_bed_price')::integer, ipd_bed_price),
      updated_at = now(), updated_by = v_who
     where id;
  end if;
  if p ? 'settings' then
    update plan_settings set notice_days = coalesce((p->'settings'->>'notice_days')::integer, notice_days) where id;
  end if;
  for x in select * from jsonb_array_elements(coalesce(p->'tiers', '[]'::jsonb)) loop
    update plan_tiers set
      monthly_price = coalesce((x->>'monthly_price')::integer, monthly_price),
      max_doctors = coalesce((x->>'max_doctors')::integer, max_doctors),
      staff_included = coalesce((x->>'staff_included')::integer, staff_included),
      extra_doctor_price = coalesce((x->>'extra_doctor_price')::integer, extra_doctor_price),
      beds_included = coalesce((x->>'beds_included')::integer, beds_included),
      is_enabled = coalesce((x->>'is_enabled')::boolean, is_enabled),
      updated_at = now()
     where code = x->>'code';
  end loop;
  for x in select * from jsonb_array_elements(coalesce(p->'addons', '[]'::jsonb)) loop
    update plan_addons set
      monthly_price = coalesce((x->>'monthly_price')::integer, monthly_price),
      logins_included = coalesce((x->>'logins_included')::integer, logins_included),
      price_pkg = coalesce((x->>'price_pkg')::integer, price_pkg),
      logins_pkg = coalesce((x->>'logins_pkg')::integer, logins_pkg),
      is_enabled = coalesce((x->>'is_enabled')::boolean, is_enabled),
      updated_at = now()
     where code = x->>'code';
  end loop;
  -- 0279: going live gives every paying customer its notice (once).
  if not coalesce(v_was, false) and (select tiered_live from plan_settings where id) then
    perform sehat_plans_give_notice();
  end if;
end $$;
revoke all on function sehat_admin_set_plan_pricing(jsonb) from public, anon;
grant execute on function sehat_admin_set_plan_pricing(jsonb) to authenticated;

notify pgrst, 'reload schema';
