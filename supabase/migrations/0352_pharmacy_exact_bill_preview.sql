-- ============================================================================
-- 0352 — The pharmacy counter shows the real total before the bill is made
-- ============================================================================
-- AFTER 0351. Safe to re-run.
--
-- Reported 5 and 8 Dec 2026: the counter said "About ₹1,048 to pay", the bill
-- came to ₹1,013, and the payments (1,000 UPI + 48 cash) were refused as more
-- than the bill. The screen estimated with the HIGHEST MRP among a medicine's
-- batches; the bill takes the earliest-expiring batches first, each at its own
-- MRP. 0347 let one untouched payment settle at the real total, but a split
-- payment — or a customer who was told ₹1,048 and paid it — still hit the gap.
--
-- sehat_pharmacy_bill_preview prices the lines exactly as sehat_pharmacy_issue_bill
-- does (same batch order, same per-batch rounding, same final round) but writes
-- nothing. The screen shows its total as the amount to pay, so the number the
-- customer is told is the number on the bill. A test keeps the two in step.
-- ============================================================================

create or replace function sehat_pharmacy_bill_preview(p_business uuid, p_lines jsonb, p_discount_pct numeric default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  l jsonb;
  it record;
  bt record;
  v_pct numeric := least(greatest(coalesce(p_discount_pct, 0), 0), 100);
  v_need integer;
  v_take integer;
  v_gross numeric(12,2);
  v_amount numeric(12,2);
  v_line numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_net_lines numeric(12,2) := 0;
  v_out jsonb := '[]'::jsonb;
  v_short boolean := false;
begin
  perform sehat_pharmacy_check(p_business, false);
  if jsonb_typeof(p_lines) is distinct from 'array' then
    return jsonb_build_object('net', 0, 'subtotal', 0, 'short', false, 'lines', v_out);
  end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    select * into it from pharmacy_items where id = (l->>'item_id')::uuid and business_id = p_business;
    if not found then continue; end if;
    v_need := coalesce(nullif(l->>'qty', '')::integer, 0);
    if v_need <= 0 then continue; end if;
    v_line := 0;
    for bt in
      select * from pharmacy_batches
       where item_id = it.id and qty_in_hand > 0 and expiry_date >= current_date
         and (nullif(l->>'batch_id', '') is null or id = (l->>'batch_id')::uuid)
       order by expiry_date, created_at
    loop
      exit when v_need = 0;
      v_take := least(v_need, bt.qty_in_hand);
      v_gross := round(v_take * bt.unit_mrp, 2);
      v_amount := round(v_gross * (100 - v_pct) / 100, 2);
      v_subtotal := v_subtotal + v_gross;
      v_net_lines := v_net_lines + v_amount;
      v_line := v_line + v_amount;
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then v_short := true; end if;
    v_out := v_out || jsonb_build_object('item_id', it.id, 'amount', v_line, 'short', v_need);
  end loop;
  return jsonb_build_object('net', round(v_net_lines), 'subtotal', v_subtotal, 'short', v_short, 'lines', v_out);
end $$;
revoke all on function sehat_pharmacy_bill_preview(uuid, jsonb, numeric) from public, anon;
grant execute on function sehat_pharmacy_bill_preview(uuid, jsonb, numeric) to authenticated;

notify pgrst, 'reload schema';
