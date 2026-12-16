-- ============================================================================
-- 0376 — Pharmacy: show the next invoice number on the billing screen
-- ============================================================================
-- AFTER 0375. Safe to re-run. SANDBOX FIRST.
-- The invoice number is given when the bill is issued (so drafts never use up a number and the series has no gaps).
-- This only LOOKS at the counter; it never changes it. Another counter issuing a bill first moves the number on,
-- which is why the screen says the number is confirmed when the bill is issued.
create or replace function sehat_pharmacy_peek_bill_no(p_business uuid, p_date date default current_date)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_fy text; v_n integer;
begin
  perform sehat_pharmacy_check(p_business, false);
  v_fy := sehat_financial_year(p_date);
  select last_number into v_n from pharmacy_bill_counters where business_id = p_business and fy = v_fy;
  return 'PH/' || v_fy || '/' || lpad((coalesce(v_n, 0) + 1)::text, 4, '0');
end $$;
revoke all on function sehat_pharmacy_peek_bill_no(uuid, date) from public, anon;
grant execute on function sehat_pharmacy_peek_bill_no(uuid, date) to authenticated;
notify pgrst, 'reload schema';
