-- ============================================================================
-- 0353 — A lab has no OPD
-- ============================================================================
-- AFTER 0352. Safe to re-run. SANDBOX FIRST.
--
-- Nitin, 8 Dec 2026: a diagnostic centre's patients arrive with a prescription
-- from somewhere else, so the lab plans no longer include an OPD (queue, tokens,
-- doctor visits, consultation prescriptions and billing). A lab that also
-- consults registers as a Clinic. Every lab still keeps its Patients tab —
-- registration, history of orders and reports, follow-up lists (0277).
--
-- One rule instead of editing the long plan functions: a lab's opd_module is
-- on only when an admin has given OPD free (free_addons has 'opd'). The OPD
-- add-on for a pathology lab is switched off for sale. Labs already on
-- sandbox are brought into line.
-- ============================================================================

create or replace function sehat_lab_opd_rule()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.vertical = 'lab' then
    new.opd_module := 'opd' = any(coalesce(new.free_addons, '{}'));
  end if;
  return new;
end $$;
drop trigger if exists b_lab_opd_rule on businesses;
create trigger b_lab_opd_rule before insert or update on businesses
  for each row execute function sehat_lab_opd_rule();

update plan_addons set is_enabled = false, updated_at = now() where code = 'opd';

-- Bring existing labs into line (the trigger does the work).
update businesses set updated_at = now() where vertical = 'lab' and opd_module and not ('opd' = any(coalesce(free_addons, '{}')));

notify pgrst, 'reload schema';
