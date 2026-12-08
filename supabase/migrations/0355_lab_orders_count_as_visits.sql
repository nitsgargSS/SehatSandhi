-- ============================================================================
-- 0355 — At a lab, every order is a visit
-- ============================================================================
-- AFTER 0354. Safe to re-run. SANDBOX FIRST.
--
-- The Patients list shows "N visits · last <date>" from business_patients.
-- visit_count / last_seen_at, which only an OPD token or slip ever moved. A lab
-- has no OPD (0353), so its patients always showed 0 visits and no date. Now
-- each order placed at a LAB counts as a visit and sets the last-seen date, so
-- the lab can tell a returning customer from a new one and who has not been
-- back. Existing orders are counted once. Clinics and hospitals are untouched:
-- a test ordered inside a clinic is part of its visit, not a new one.
-- ============================================================================

create or replace function sehat_lab_order_counts_as_visit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select vertical from businesses where id = new.business_id) = 'lab' then
    update business_patients
       set visit_count = coalesce(visit_count, 0) + 1,
           last_seen_at = greatest(coalesce(last_seen_at, 'epoch'::timestamptz), new.created_at)
     where business_id = new.business_id and patient_member_id = new.patient_member_id;
  end if;
  return new;
end $$;
drop trigger if exists lab_order_counts_as_visit on lab_orders;
create trigger lab_order_counts_as_visit after insert on lab_orders
  for each row execute function sehat_lab_order_counts_as_visit();

-- Orders that already exist: counted once (only while the lab has none counted yet).
update business_patients bp
   set visit_count = x.n, last_seen_at = greatest(coalesce(bp.last_seen_at, 'epoch'::timestamptz), x.last_at)
  from (select o.business_id, o.patient_member_id, count(*)::int n, max(o.created_at) last_at
          from lab_orders o join businesses b on b.id = o.business_id and b.vertical = 'lab'
         where o.status <> 'cancelled'
         group by 1, 2) x
 where bp.business_id = x.business_id and bp.patient_member_id = x.patient_member_id and coalesce(bp.visit_count, 0) = 0;

notify pgrst, 'reload schema';
