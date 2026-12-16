-- ============================================================================
-- 0375 — Pharmacy: choose the batch you sell, change a batch's price, and see who did what
-- ============================================================================
-- AFTER 0374. Safe to re-run. SANDBOX FIRST.
--
-- Reported 16 Dec 2026 by SN Eye's pharmacy: HYLOAID PLUS had batch SHP-27 at ₹431 and SHP-28 at ₹470. The billing
-- line showed ₹470 (the newest price) while the bill itself took the earliest-expiring batch at ₹431, so the line
-- said one price and "to pay" another. And there was no way to sell from a chosen batch, to correct a price, or to
-- see who added stock or changed a price.
--
--  1. sehat_pharmacy_bill_preview now also returns, per line, the batches it would use (batch no, expiry, quantity,
--     price, amount) so the screen shows the price that will really be billed. Same maths as before.
--  2. Issuing a bill already accepts a chosen batch (batch_id on a line); the screen now offers it.
--  3. sehat_pharmacy_set_batch_price(batch, mrp, cost, reason): the owner, a manager or a doctor corrects a batch's
--     price. A reason is required. Past bills keep the price they were issued at. Each change is written to the
--     stock history ('price', with the old and new price and who made it).
--  4. sehat_pharmacy_batch_audit(item): per batch, who added it and when, and who last changed its price and when.
-- ============================================================================

do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'pharmacy_stock_moves'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%purchase%' and pg_get_constraintdef(oid) ilike '%adjust%'
  loop execute format('alter table pharmacy_stock_moves drop constraint %I', c.conname); end loop;
end $$;
alter table pharmacy_stock_moves add constraint pharmacy_stock_moves_kind_check
  check (kind in ('purchase', 'sale', 'return', 'cancel', 'adjust', 'price'));
alter table pharmacy_stock_moves add column if not exists old_mrp numeric(12,4);
alter table pharmacy_stock_moves add column if not exists new_mrp numeric(12,4);
alter table pharmacy_stock_moves add column if not exists old_cost numeric(12,4);
alter table pharmacy_stock_moves add column if not exists new_cost numeric(12,4);

-- 1. The preview, with the batches it would use.
create or replace function sehat_pharmacy_bill_preview(p_business uuid, p_lines jsonb, p_discount_pct numeric default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  l jsonb;
  it record;
  bt record;
  v_idx integer := -1;
  v_pct numeric := least(greatest(coalesce(p_discount_pct, 0), 0), 100);
  v_need integer;
  v_take integer;
  v_gross numeric(12,2);
  v_amount numeric(12,2);
  v_line numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_net_lines numeric(12,2) := 0;
  v_out jsonb := '[]'::jsonb;
  v_bt jsonb;
  v_short boolean := false;
begin
  perform sehat_pharmacy_check(p_business, false);
  if jsonb_typeof(p_lines) is distinct from 'array' then
    return jsonb_build_object('net', 0, 'subtotal', 0, 'short', false, 'lines', v_out);
  end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    v_idx := v_idx + 1;
    select * into it from pharmacy_items where id = (l->>'item_id')::uuid and business_id = p_business;
    if not found then continue; end if;
    v_need := coalesce(nullif(l->>'qty', '')::integer, 0);
    if v_need <= 0 then continue; end if;
    v_line := 0;
    v_bt := '[]'::jsonb;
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
      v_bt := v_bt || jsonb_build_object('batch_id', bt.id, 'batch_no', bt.batch_no, 'expiry_date', bt.expiry_date,
                                          'qty', v_take, 'unit_mrp', bt.unit_mrp, 'amount', v_amount);
    end loop;
    if v_need > 0 then v_short := true; end if;
    v_out := v_out || jsonb_build_object('idx', v_idx, 'item_id', it.id, 'amount', v_line, 'short', v_need, 'batches', v_bt);
  end loop;
  return jsonb_build_object('net', round(v_net_lines), 'subtotal', v_subtotal, 'short', v_short, 'lines', v_out);
end $$;
revoke all on function sehat_pharmacy_bill_preview(uuid, jsonb, numeric) from public, anon;
grant execute on function sehat_pharmacy_bill_preview(uuid, jsonb, numeric) to authenticated;

-- 3. Change a batch's price.
create or replace function sehat_pharmacy_set_batch_price(p_batch uuid, p_mrp numeric, p_cost numeric default null, p_reason text default null)
returns void language plpgsql volatile security definer set search_path = public as $$
declare b record; v_cost numeric;
begin
  select * into b from pharmacy_batches where id = p_batch for update;
  if not found then raise exception 'No such batch.' using errcode = 'P0002'; end if;
  perform sehat_pharmacy_check(b.business_id, true);
  if not sehat_pharmacy_may_manage(b.business_id) then raise exception 'Only the owner, a manager or a doctor can change a price.' using errcode = '42501'; end if;
  if p_mrp is null or p_mrp <= 0 then raise exception 'Give the new MRP.' using errcode = '22023'; end if;
  if p_cost is not null and p_cost < 0 then raise exception 'The cost cannot be negative.' using errcode = '22023'; end if;
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'Say why the price is changing.' using errcode = '22023'; end if;
  v_cost := coalesce(p_cost, b.unit_cost);
  if p_mrp = b.unit_mrp and v_cost = b.unit_cost then return; end if;
  update pharmacy_batches set unit_mrp = p_mrp, unit_cost = v_cost where id = p_batch;
  insert into pharmacy_stock_moves (business_id, item_id, batch_id, kind, qty, reason, recorded_by, old_mrp, new_mrp, old_cost, new_cost)
  values (b.business_id, b.item_id, b.id, 'price', 0, left(btrim(p_reason), 300), auth.uid(), b.unit_mrp, p_mrp, b.unit_cost, v_cost);
end $$;
revoke all on function sehat_pharmacy_set_batch_price(uuid, numeric, numeric, text) from public, anon;
grant execute on function sehat_pharmacy_set_batch_price(uuid, numeric, numeric, text) to authenticated;

-- 4. Who added each batch, and who last changed its price.
create or replace function sehat_pharmacy_batch_audit(p_item uuid)
returns table (batch_id uuid, added_by text, added_at timestamptz, price_by text, price_at timestamptz, old_mrp numeric, new_mrp numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_biz uuid;
begin
  select business_id into v_biz from pharmacy_items where id = p_item;
  if v_biz is null then return; end if;
  perform sehat_pharmacy_check(v_biz, false);
  return query
    select b.id,
           coalesce(sehat_staff_name_of(v_biz, a.recorded_by), 'Not recorded'),
           coalesce(a.created_at, b.created_at),
           case when p.id is not null then coalesce(sehat_staff_name_of(v_biz, p.recorded_by), 'Not recorded') end,
           p.created_at, p.old_mrp, p.new_mrp
      from pharmacy_batches b
      left join lateral (select m.recorded_by, m.created_at from pharmacy_stock_moves m
                          where m.batch_id = b.id and m.kind = 'purchase' order by m.created_at limit 1) a on true
      left join lateral (select m.id, m.recorded_by, m.created_at, m.old_mrp, m.new_mrp from pharmacy_stock_moves m
                          where m.batch_id = b.id and m.kind = 'price' order by m.created_at desc limit 1) p on true
     where b.item_id = p_item;
end $$;
revoke all on function sehat_pharmacy_batch_audit(uuid) from public, anon;
grant execute on function sehat_pharmacy_batch_audit(uuid) to authenticated;

notify pgrst, 'reload schema';

-- 5. The stock history of one medicine, with who made each movement.
create or replace function sehat_pharmacy_item_moves(p_item uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_biz uuid;
begin
  select business_id into v_biz from pharmacy_items where id = p_item;
  if v_biz is null then return '[]'::jsonb; end if;
  perform sehat_pharmacy_check(v_biz, false);
  return coalesce((
    select jsonb_agg(x order by (x->>'created_at') desc) from (
      select jsonb_build_object(
        'id', m.id, 'kind', m.kind, 'qty', m.qty, 'reason', m.reason, 'created_at', m.created_at,
        'batch_no', bt.batch_no, 'bill_no', bl.bill_no, 'customer_name', bl.customer_name,
        'supplier_name', pu.supplier_name, 'invoice_no', pu.invoice_no,
        'by', sehat_staff_name_of(v_biz, m.recorded_by), 'old_mrp', m.old_mrp, 'new_mrp', m.new_mrp) as x
        from pharmacy_stock_moves m
        left join pharmacy_batches bt on bt.id = m.batch_id
        left join pharmacy_bills bl on bl.id = m.bill_id
        left join pharmacy_purchases pu on pu.id = m.purchase_id
       where m.item_id = p_item order by m.created_at desc limit 100) q), '[]'::jsonb);
end $$;
revoke all on function sehat_pharmacy_item_moves(uuid) from public, anon;
grant execute on function sehat_pharmacy_item_moves(uuid) to authenticated;
notify pgrst, 'reload schema';
