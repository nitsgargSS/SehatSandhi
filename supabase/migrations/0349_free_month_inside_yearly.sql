-- ============================================================================
-- 0349 — The free first month counts inside the yearly price
-- ============================================================================
-- AFTER 0348. Safe to re-run. SANDBOX FIRST.
--
-- Decided with Nitin, 8 Dec 2026: yearly means 12 months for the price of 9,
-- and the free first month is one of the 3 free months, not a fourth. So a
-- business that pays yearly during its free month (or up to 7 days after it)
-- gets a term that ends 12 months after the free month STARTED — it pays 9
-- months' price for the 11 months that follow the free one. Monthly buyers
-- are unchanged: free month, then month by month.
--
-- Only the first payment counts: a business that has paid before, or that
-- never had a free month, gets the plain 12 months from its term start.
--
-- sehat_trial_yearly_end gives the end date, or null when none of this applies.
-- razorpay-order uses it when it sets the term a payment buys.
-- ============================================================================

create or replace function sehat_trial_yearly_end(p_business uuid, p_months integer, p_term_start date)
returns date language plpgsql stable security definer set search_path = public as $$
declare
  t free_trials;
  v_end date;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if p_months is distinct from 12 or p_business is null then return null; end if;
  select * into t from free_trials where business_id = p_business;
  if t.business_id is null or t.starts_on is null or t.ends_on is null then return null; end if;
  -- A month already paid for (status 'paid') or refused is not in play.
  if t.status not in ('approved', 'ended') then return null; end if;
  -- Only the first payment shares the year with the free month.
  if exists (select 1 from payments p where p.business_id = p_business and p.status = 'paid' and p.type in ('listing', 'subscription')) then
    return null;
  end if;
  -- During the free month, or within 7 days after it.
  if v_today > t.ends_on + 7 then return null; end if;
  v_end := (t.starts_on + interval '12 months')::date;
  if p_term_start is not null and v_end <= p_term_start then return null; end if;
  return v_end;
end $$;
revoke all on function sehat_trial_yearly_end(uuid, integer, date) from public, anon, authenticated;
grant execute on function sehat_trial_yearly_end(uuid, integer, date) to service_role;

notify pgrst, 'reload schema';
