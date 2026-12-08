-- ============================================================================
-- 0351 — An owner cannot change their own price list; the free month takes a package
-- ============================================================================
-- AFTER 0350. Safe to re-run. SANDBOX FIRST.
--
-- 1. pricing_model and plan_package decide what a business pays at renewal, so
--    — like term_end and the module switches — they change only by payment or
--    by Sehatsandhi, never by the owner's own API call (0345's plan guard, with
--    the two columns added).
--
-- 2. The free-month request takes the package chosen at signup, saves it on the
--    business and turns on the modules that package includes (OPD, IPD +
--    pharmacy + pathology for Clinic Plus and Hospital) plus the extras chosen.
-- ============================================================================

create or replace function sehat_business_plan_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  v_cols text[] := array['status', 'term_start', 'term_end', 'months_paid', 'opd_module', 'ipd_module', 'pharmacy_module',
                         'lab_module', 'social_addon', 'free_addons', 'plan_kind', 'locked_monthly_price', 'is_demo', 'plans_from',
                         'pricing_model', 'plan_package'];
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

drop function if exists sehat_trial_request(uuid, text[]);
create or replace function sehat_trial_request(p_business uuid, p_addons text[] default '{}', p_package text default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare b businesses; v_why text; v_addons text[]; v_inc text[];
begin
  select * into b from businesses where id = p_business for update;
  if b.id is null then raise exception 'No such business.' using errcode = 'P0002'; end if;
  if not (sehat_is_admin() or coalesce(sehat_caller_is_business(p_business), false)
          or b.created_at > now() - interval '7 days') then
    raise exception 'Sign in as the owner to ask for the free month.' using errcode = '42501';
  end if;
  v_why := sehat_trial_blocker(p_business);
  if v_why is not null then raise exception '%', v_why using errcode = 'P0001'; end if;
  -- 0351: the package chosen — what it includes is on from the first day.
  if p_package in ('clinic', 'clinic_plus', 'hospital') and b.pricing_model = 'packages' then
    select includes into v_inc from plan_tiers where code = 'pkg_' || p_package;
    update businesses set plan_package = p_package where id = b.id;
  end if;
  select coalesce(array_agg(distinct a), '{}') into v_addons
    from unnest(coalesce(v_inc, '{}') || coalesce(p_addons, '{}')) a where a in ('opd', 'ipd', 'pathology', 'diagnostics', 'pharmacy');
  insert into free_trials (business_id, phone, addons)
  values (b.id, right(regexp_replace(b.phone, '\D', '', 'g'), 10), v_addons);
  insert into email_outbox (kind, business_id, payload)
  values ('intl_notice', null, jsonb_build_object('to', 'admin',
    'subject', 'Free month requested — ' || b.name,
    'button', 'Open Admin → Free trials',
    'lines', jsonb_build_array(
      b.name || ' (' || b.vertical || ') asked for the free first month.',
      'Mobile: ' || b.phone,
      case when p_package is not null then 'Package: ' || p_package else '' end,
      case when cardinality(v_addons) > 0 then 'Modules: ' || array_to_string(v_addons, ', ') else '' end,
      'Approve or refuse it in Admin → Free trials. The month starts when you approve.')));
  return jsonb_build_object('status', 'requested');
end $$;
revoke all on function sehat_trial_request(uuid, text[], text) from public;
grant execute on function sehat_trial_request(uuid, text[], text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
