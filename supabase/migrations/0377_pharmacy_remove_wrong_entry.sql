-- ============================================================================
-- 0377 — Pharmacy: remove a wrongly entered or duplicate stock entry (and warn before one is made)
-- ============================================================================
-- AFTER 0376. Safe to re-run. SANDBOX FIRST.
--
-- Reported 16 Dec 2026 (SN Eye pharmacy): staff keep adding the same stock twice, and the only way out was "Correct
-- count", which leaves the wrong entry in the purchase totals (a 16-bottle opening stock entered and zeroed seven
-- minutes later still shows as Purchased +110 beside Count corrected -16, when the real purchases are 94).
--
-- sehat_pharmacy_remove_batch(batch, reason): the owner, a manager or a doctor removes an entry made by mistake. A reason is
-- required. It is refused once any of the batch has been sold, returned or cancelled (use Correct count for that).
-- Nothing is deleted: the batch is marked removed (who, when, why), its stock goes to 0, and every stock movement of
-- that batch is marked 'voided' so it drops out of the stock register and the purchase list, while the stock history
-- still shows it, struck through, with who removed it and why.
-- ============================================================================
alter table pharmacy_batches add column if not exists voided_at timestamptz;
alter table pharmacy_batches add column if not exists voided_by uuid;
alter table pharmacy_batches add column if not exists void_reason text;
alter table pharmacy_stock_moves add column if not exists voided boolean not null default false;

do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'pharmacy_stock_moves'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%purchase%' and pg_get_constraintdef(oid) ilike '%adjust%'
  loop execute format('alter table pharmacy_stock_moves drop constraint %I', c.conname); end loop;
end $$;
alter table pharmacy_stock_moves add constraint pharmacy_stock_moves_kind_check
  check (kind in ('purchase', 'sale', 'return', 'cancel', 'adjust', 'price', 'void'));

create or replace function sehat_pharmacy_remove_batch(p_batch uuid, p_reason text)
returns void language plpgsql volatile security definer set search_path = public as $$
declare b record; v_bill text; v_held integer;
begin
  select * into b from pharmacy_batches where id = p_batch for update;
  if not found then raise exception 'No such batch.' using errcode = 'P0002'; end if;
  perform sehat_pharmacy_check(b.business_id, true);
  if not sehat_pharmacy_may_manage(b.business_id) then raise exception 'Only the owner, a manager or a doctor can remove an entry.' using errcode = '42501'; end if;
  if b.voided_at is not null then raise exception 'This entry is already removed.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why this entry is being removed.' using errcode = '22023'; end if;
  select bl.bill_no into v_bill from pharmacy_stock_moves m left join pharmacy_bills bl on bl.id = m.bill_id
   where m.batch_id = p_batch and m.kind in ('sale', 'return', 'cancel') limit 1;
  if found then
    raise exception 'Some of this batch has already been sold (bill %). Use Correct count for the stock that is left.', coalesce(v_bill, '') using errcode = 'P0001';
  end if;
  v_held := b.qty_in_hand;
  update pharmacy_batches set qty_in_hand = 0, voided_at = now(), voided_by = auth.uid(), void_reason = left(btrim(p_reason), 300) where id = p_batch;
  update pharmacy_stock_moves set voided = true where batch_id = p_batch;
  insert into pharmacy_stock_moves (business_id, item_id, batch_id, kind, qty, reason, recorded_by, voided)
  values (b.business_id, b.item_id, b.id, 'void', -v_held, left(btrim(p_reason), 300), auth.uid(), true);
end $$;
revoke all on function sehat_pharmacy_remove_batch(uuid, text) from public, anon;
grant execute on function sehat_pharmacy_remove_batch(uuid, text) to authenticated;

-- The history now says which movements were removed.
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
        'id', m.id, 'kind', m.kind, 'qty', m.qty, 'reason', m.reason, 'created_at', m.created_at, 'voided', m.voided,
        'batch_no', bt.batch_no, 'bill_no', bl.bill_no, 'customer_name', bl.customer_name,
        'supplier_name', pu.supplier_name, 'invoice_no', pu.invoice_no,
        'by', sehat_staff_name_of(v_biz, m.recorded_by), 'old_mrp', m.old_mrp, 'new_mrp', m.new_mrp) as x
        from pharmacy_stock_moves m
        left join pharmacy_batches bt on bt.id = m.batch_id
        left join pharmacy_bills bl on bl.id = m.bill_id
        left join pharmacy_purchases pu on pu.id = m.purchase_id
       where m.item_id = p_item order by m.created_at desc limit 100) q), '[]'::jsonb);
end $$;

-- The stock register and the purchase list leave removed entries out.
create or replace function sehat_pharmacy_stock_report(
  p_business uuid, p_from date, p_to date,
  p_item uuid default null, p_company text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_start timestamptz := p_from::timestamp at time zone 'Asia/Kolkata';
  v_end timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Kolkata';
  v_company text := nullif(lower(btrim(coalesce(p_company, ''))), '');
begin
  perform sehat_pharmacy_check(p_business, true);
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose the dates.' using errcode = '22023'; end if;
  if p_to - p_from > 366 then raise exception 'Choose at most a year.' using errcode = '22023'; end if;

  return jsonb_build_object(
    'companies', coalesce((select jsonb_agg(distinct btrim(i.manufacturer) order by btrim(i.manufacturer))
                             from pharmacy_items i
                            where i.business_id = p_business and coalesce(btrim(i.manufacturer), '') <> ''), '[]'::jsonb),

    'register', coalesce((select jsonb_agg(r order by r->>'name') from (
      select jsonb_build_object(
               'item_id', i.id, 'name', i.name, 'generic', i.generic_name, 'strength', i.strength,
               'company', i.manufacturer, 'unit', i.unit,
               'opening', coalesce(sum(m.qty) filter (where m.created_at < v_start), 0),
               'received', coalesce(sum(m.qty) filter (where m.created_at >= v_start and m.created_at < v_end and m.kind = 'purchase'), 0),
               'dispensed', -coalesce(sum(m.qty) filter (where m.created_at >= v_start and m.created_at < v_end and m.kind = 'sale'), 0),
               'returned', coalesce(sum(m.qty) filter (where m.created_at >= v_start and m.created_at < v_end and m.kind in ('return', 'cancel')), 0),
               'adjusted', coalesce(sum(m.qty) filter (where m.created_at >= v_start and m.created_at < v_end and m.kind = 'adjust'), 0),
               'closing', coalesce(sum(m.qty) filter (where m.created_at < v_end), 0),
               'in_hand', s.qty_available, 'expired', s.qty_expired, 'next_expiry', s.next_expiry,
               'value_cost', s.stock_value,
               'value_mrp', (select coalesce(sum(b.qty_in_hand * b.unit_mrp), 0)::numeric(12,2) from pharmacy_batches b
                              where b.item_id = i.id and b.expiry_date >= current_date),
               'reorder', i.reorder_level) r
        from pharmacy_items i
        join pharmacy_stock s on s.id = i.id
        left join pharmacy_stock_moves m on m.item_id = i.id and not m.voided
       where i.business_id = p_business
         and (p_item is null or i.id = p_item)
         and (v_company is null or lower(btrim(i.manufacturer)) = v_company)
       group by i.id, s.qty_available, s.qty_expired, s.next_expiry, s.stock_value
    ) x), '[]'::jsonb),

    'added', coalesce((select jsonb_agg(a order by a->>'at' desc) from (
      select jsonb_build_object(
               'at', m.created_at, 'name', i.name, 'company', i.manufacturer, 'unit', i.unit,
               'batch', b.batch_no, 'expiry', b.expiry_date, 'qty', m.qty,
               'unit_cost', b.unit_cost, 'unit_mrp', b.unit_mrp,
               'supplier', pu.supplier_name, 'invoice', pu.invoice_no, 'invoice_date', pu.invoice_date,
               'by', sehat_staff_name_of(p_business, m.recorded_by)) a
        from pharmacy_stock_moves m
        join pharmacy_items i on i.id = m.item_id
        left join pharmacy_batches b on b.id = m.batch_id
        left join pharmacy_purchases pu on pu.id = m.purchase_id
       where m.business_id = p_business and m.kind = 'purchase' and not m.voided
         and m.created_at >= v_start and m.created_at < v_end
         and (p_item is null or i.id = p_item)
         and (v_company is null or lower(btrim(i.manufacturer)) = v_company)
       limit 2000
    ) y), '[]'::jsonb),

    'dispensed', coalesce((select jsonb_agg(d order by d->>'at' desc) from (
      select jsonb_build_object(
               'at', pb.issued_at, 'bill_id', pb.id, 'bill_no', pb.bill_no, 'patient', pb.customer_name,
               'ipd', pb.admission_id is not null, 'status', pb.status,
               'name', bi.name, 'company', i.manufacturer, 'unit', i.unit, 'batch', bi.batch_no,
               'qty', bi.quantity, 'returned', bi.returned_qty, 'mrp', bi.unit_mrp,
               'amount', bi.amount,
               'net', case when pb.status = 'cancelled' then 0
                           else round(bi.amount * (bi.quantity - bi.returned_qty) / bi.quantity, 2) end,
               'by', pb.issued_by_name) d
        from pharmacy_bill_items bi
        join pharmacy_bills pb on pb.id = bi.bill_id
        left join pharmacy_items i on i.id = bi.item_id
       where pb.business_id = p_business
         and pb.issued_at >= v_start and pb.issued_at < v_end
         and (p_item is null or bi.item_id = p_item)
         and (v_company is null or lower(btrim(i.manufacturer)) = v_company)
       limit 5000
    ) z), '[]'::jsonb));
end $$;

revoke all on function sehat_pharmacy_stock_report(uuid, date, date, uuid, text) from public, anon;
grant execute on function sehat_pharmacy_stock_report(uuid, date, date, uuid, text) to authenticated;

notify pgrst, 'reload schema';
