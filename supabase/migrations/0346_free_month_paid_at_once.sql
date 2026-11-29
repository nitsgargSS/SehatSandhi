-- ============================================================================
-- 0346 — A payment during the free month counts at once
-- ============================================================================
-- AFTER 0345. Safe to re-run.
--
-- 0345 marked a free month 'paid' only in the nightly job, so until then the
-- owner who had just paid still saw "Free month: N days left" and a Pay button
-- for the same plan. Now the payment itself marks it.
-- ============================================================================

create or replace function sehat_trial_on_payment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'paid' and new.type in ('listing', 'subscription') then
    update free_trials set status = 'paid'
     where business_id = new.business_id and status in ('approved', 'ended', 'requested');
  end if;
  return new;
exception when others then
  -- Never in the way of recording a payment; the nightly job catches up.
  raise warning 'free trial not marked paid for %: %', new.business_id, sqlerrm;
  return new;
end $$;
drop trigger if exists trial_on_payment on payments;
create trigger trial_on_payment after insert or update of status on payments
  for each row execute function sehat_trial_on_payment();

update free_trials t set status = 'paid'
 where t.status in ('approved', 'ended', 'requested')
   and exists (select 1 from payments p where p.business_id = t.business_id and p.status = 'paid'
                 and p.type in ('listing', 'subscription'));
