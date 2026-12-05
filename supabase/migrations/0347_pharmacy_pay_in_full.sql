-- ============================================================================
-- 0347 — Pharmacy bill: "pay the whole bill" no longer fails on a price mismatch
-- ============================================================================
-- AFTER 0346. Safe to re-run.
--
-- Reported 5 Dec 2026: a pharmacy bill was not created and the screen said the
-- payment was more than ₹501. The counter screen fills the payment from its own
-- estimate, which uses the HIGHEST MRP among a medicine's batches in stock; the
-- bill itself takes stock oldest-expiry-first at each batch's own MRP. With two
-- batches at different MRPs the estimate is higher than the bill, the payment
-- is refused, and the whole bill is rolled back (one transaction).
--
-- A payment may now say "full": true — it takes whatever the bill really comes
-- to, less any payments before it. The screen sends it when one payment follows
-- the total untouched. Typed amounts are checked exactly as before.
-- ============================================================================

create or replace function sehat_pharmacy_issue_bill_split(
  p_business uuid,
  p_lines jsonb,
  p_patient_member_id uuid default null,
  p_customer_name text default null,
  p_customer_phone text default null,
  p_prescription_id uuid default null,
  p_discount_pct numeric default 0,
  p_discount_reason text default null,
  p_payments jsonb default null
) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare
  v_bill uuid;
  v_net numeric;
  v_total numeric := 0;
  p jsonb;
  v_amt numeric;
begin
  if p_payments is not null and jsonb_typeof(p_payments) <> 'array' then
    raise exception 'Payments must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_payments, '[]'::jsonb)) > 6 then
    raise exception 'A bill takes up to 6 payments.' using errcode = '22023';
  end if;

  v_bill := sehat_pharmacy_issue_bill(p_business, p_lines, p_patient_member_id, p_customer_name, p_customer_phone,
                                      p_prescription_id, p_discount_pct, p_discount_reason, null);
  select net_payable into v_net from pharmacy_bills where id = v_bill;

  for p in select * from jsonb_array_elements(coalesce(p_payments, '[]'::jsonb)) loop
    if coalesce((p->>'full')::boolean, false) then
      v_amt := v_net - v_total;                       -- the rest of the bill
    else
      v_amt := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
    end if;
    continue when v_amt = 0;
    if v_amt < 0 then raise exception 'A payment cannot be below zero.' using errcode = '22023'; end if;
    v_total := v_total + v_amt;
    if v_total > v_net then
      raise exception 'The payments come to more than the bill (₹%).', v_net using errcode = '22023';
    end if;
    insert into pharmacy_payments (business_id, bill_id, amount, method, reference, received_by, received_by_name)
    values (p_business, v_bill, v_amt, coalesce(nullif(p->>'method', ''), 'cash'),
            nullif(btrim(coalesce(p->>'reference', '')), ''), auth.uid(), sehat_pharmacy_staff_name(p_business));
  end loop;

  return v_bill;
end $$;
revoke all on function sehat_pharmacy_issue_bill_split(uuid, jsonb, uuid, text, text, uuid, numeric, text, jsonb) from public, anon;
grant execute on function sehat_pharmacy_issue_bill_split(uuid, jsonb, uuid, text, text, uuid, numeric, text, jsonb) to authenticated;
