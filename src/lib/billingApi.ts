import { supabase } from './supabase'
import { activeConfig } from './env'

// What a patient was charged and what they have paid.
//
// Nothing here touches `invoices` or `payments`. Those bill a BUSINESS for its
// Sehatsandhi listing, under our GSTIN, on our numbering series — our revenue.
// This is a clinic charging a patient: different payer, different payee, money
// that is never ours. Keeping the two apart is the whole reason this file
// exists rather than extending invoiceApi.
//
// Amounts are numbers with paise, unlike the whole-rupee integers used for
// listing prices. A strip of tablets is ₹12.50 and a bill that cannot hold that
// is wrong by rounding on every line.

export type ChargeCategory =
  | 'consultation' | 'bed' | 'procedure' | 'medicine' | 'lab' | 'consumable' | 'product' | 'other'

/** The heads money is charged under, as shown. 'product' (0225): things sold — spectacles, lenses. */
export const HEAD_LABELS: Record<ChargeCategory | 'pharmacy', string> = {
  consultation: 'Consultation', bed: 'Bed / room', procedure: 'Procedure', medicine: 'Medicine', lab: 'Test',
  consumable: 'Consumable', product: 'Optical / products', other: 'Other', pharmacy: 'Pharmacy counter',
}

/** 0301: one part of a bill's payment — a bill can be paid in several (half UPI, half cash). */
export interface SplitPayment<M extends string = string> { amount: number; method: M; reference?: string; /** 0347: take whatever the bill really comes to. */ full?: boolean }

export type PaymentMethod =
  | 'cash' | 'upi' | 'credit_card' | 'debit_card' | 'card' | 'netbanking' | 'cheque' | 'insurance' | 'other'

/** 0159: how money came in, as offered when taking it. 'card' is only on rows
 *  from before credit and debit were told apart, so it is not offered. */
export const PAYMENT_METHOD_OPTIONS: [PaymentMethod, string][] = [
  ['cash', 'Cash'], ['upi', 'UPI'], ['credit_card', 'Credit card'], ['debit_card', 'Debit card'],
  ['netbanking', 'Net banking'], ['cheque', 'Cheque'], ['insurance', 'Insurance / TPA'], ['other', 'Other'],
]
export const methodLabel = (m: string) =>
  m === 'card' ? 'Card' : PAYMENT_METHOD_OPTIONS.find(([v]) => v === m)?.[1] ?? m

export interface Charge {
  id: string
  business_id: string
  patient_member_id: string
  visit_id: string | null
  admission_id: string | null
  category: ChargeCategory
  description: string
  quantity: number
  unit_price: number
  amount: number
  charged_on: string
  notes: string | null
  /** Set once this line was copied onto a bill. Non-null means frozen. */
  bill_id: string | null
  /** 0133: below the doctor's fee — how much, free or discount, and why. */
  discount_amount?: number | null
  discount_kind?: 'free' | 'discount' | null
  discount_reason?: string | null
}

export interface Payment {
  id: string
  business_id: string
  patient_member_id: string
  admission_id: string | null
  amount: number
  method: PaymentMethod
  reference: string | null
  received_on: string
  notes: string | null
  bill_id: string | null
  /** 0159: stamped by the database — whoever was signed in when it was taken. */
  received_by_name?: string | null
  created_at?: string
  /** 0160: a refund is a row of its own, negative, pointing at what it gives back. */
  kind?: 'payment' | 'refund'
  refund_of?: string | null
  refund_reason?: string | null
}

export interface Account {
  business_id: string
  patient_member_id: string
  patient_name: string
  charged: number
  paid: number
  /** Positive means the patient owes; negative is an unused advance. */
  balance: number
  last_charged: string | null
  last_paid: string | null
}

const oops = (e: { message: string } | null) => { if (e) throw new Error(e.message) }

export async function getCharges(memberId: string, businessId: string): Promise<Charge[]> {
  const { data, error } = await supabase.from('patient_charges').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .order('charged_on', { ascending: false }).order('created_at', { ascending: false })
  oops(error)
  return (data ?? []) as Charge[]
}

export async function getPayments(memberId: string, businessId: string): Promise<Payment[]> {
  const { data, error } = await supabase.from('patient_payments').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .order('received_on', { ascending: false }).order('created_at', { ascending: false })
  oops(error)
  return (data ?? []) as Payment[]
}

export async function getAccount(memberId: string, businessId: string): Promise<Account | null> {
  const { data, error } = await supabase.from('patient_account').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId).maybeSingle()
  oops(error)
  return (data as Account) ?? null
}

export interface NewCharge {
  category: ChargeCategory
  description: string
  quantity?: number
  unitPrice?: number
  /** Omit to take quantity × unitPrice; pass it to record a discounted line. */
  amount?: number
  visitId?: string | null
  admissionId?: string | null
  notes?: string
  /** 0121: the doctor this charge is credited to. Blank = the visit's or the admission's doctor. */
  practitionerId?: string | null
  /** 0133: the price this was charged against (the doctor's fee), and why it is lower. */
  listPrice?: number | null
  discountReason?: string | null
}

export async function addCharge(
  memberId: string, businessId: string, c: NewCharge, recordedBy?: string | null,
) {
  const qty = c.quantity ?? 1
  const unit = c.unitPrice ?? 0
  const { error } = await supabase.from('patient_charges').insert({
    business_id: businessId,
    patient_member_id: memberId,
    visit_id: c.visitId ?? null,
    admission_id: c.admissionId ?? null,
    category: c.category,
    description: c.description,
    quantity: qty,
    unit_price: unit,
    // Rounded to paise here rather than left to float drift: 3 × 12.10 must be
    // 36.30 on the bill and in the total, not 36.299999999999997.
    amount: c.amount ?? Math.round(qty * unit * 100) / 100,
    notes: c.notes || null,
    recorded_by: recordedBy ?? null,
    practitioner_id: c.practitionerId ?? null,
    list_price: c.listPrice ?? null,
    discount_reason: c.discountReason || null,
  })
  oops(error)
}

// ── The price list and the invoice at the counter (0225) ──

export interface PriceItem { id: string; business_id: string; name: string; category: ChargeCategory; price: number; gst_rate: number }

/** 0226: the GST a counter-invoice line may carry — 0 unless the biller charges it. */
export const INVOICE_GST_RATES = [0, 5, 12, 18, 28] as const

export async function listPriceItems(businessId: string): Promise<PriceItem[]> {
  const { data, error } = await supabase.from('clinic_price_items').select('id, business_id, name, category, price, gst_rate')
    .eq('business_id', businessId).eq('is_active', true).order('name')
  oops(error)
  return ((data ?? []) as PriceItem[]).map(i => ({ ...i, price: Number(i.price), gst_rate: Number(i.gst_rate ?? 0) }))
}

/** Add an item, or change one's price. Owner and manager only — the database decides. */
export async function savePriceItem(businessId: string, i: { id?: string; name: string; category: ChargeCategory; price: number; gstRate?: number }) {
  const row = { name: i.name, category: i.category, price: i.price, gst_rate: i.gstRate ?? 0, updated_at: new Date().toISOString() }
  const { data, error } = i.id
    ? await supabase.from('clinic_price_items').update(row).eq('id', i.id).select('id')
    : await supabase.from('clinic_price_items').insert({ business_id: businessId, ...row }).select('id')
  if (error?.code === '23505') throw new Error(`"${i.name}" is already on the price list.`)
  oops(error)
  if (!data?.length) throw new Error('Only the owner or a manager can change the price list.')
}

/** Take an item off the list. Invoices already made keep their lines. */
export async function retirePriceItem(id: string) {
  const { data, error } = await supabase.from('clinic_price_items').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', id).select('id')
  oops(error)
  if (!data?.length) throw new Error('Only the owner or a manager can change the price list.')
}

export interface CounterInvoiceInput {
  businessId: string
  memberId: string
  /** unitPrice is before GST; gstRate (percent) is added on top. */
  lines: { category: ChargeCategory; description: string; quantity: number; unitPrice: number; gstRate?: number }[]
  /** Unbilled charges already on the account to put on the same invoice. */
  chargeIds?: string[]
  discount?: number
  discountReason?: string
  /** 0301: money taken now, in one or more payments; none leaves the whole invoice due. */
  payments: SplitPayment<PaymentMethod>[]
  recordedBy?: string | null
}

/** Charges, a numbered bill and the payment against it, in one step. */
export async function counterInvoice(i: CounterInvoiceInput): Promise<{ bill_id: string; bill_no: string; token: string; net: number; paid: number }> {
  const { data, error } = await supabase.rpc('sehat_counter_invoice_split', {
    p_business: i.businessId, p_member: i.memberId,
    p_lines: i.lines.map(l => ({ category: l.category, description: l.description, quantity: l.quantity, unit_price: l.unitPrice, gst_rate: l.gstRate ?? 0 })),
    p_charge_ids: i.chargeIds ?? [],
    p_discount: i.discount ?? 0, p_discount_reason: i.discountReason || null, p_round_off: 0,
    p_payments: i.payments.filter(x => x.amount > 0),
    p_recorded_by: i.recordedBy ?? null, p_doctor: null,
  })
  oops(error)
  return data as { bill_id: string; bill_no: string; token: string; net: number; paid: number }
}

/** What was charged in a period, by head — for the owner and manager; empty for anyone else. */
export async function getDayHeads(businessId: string, from: string, to: string): Promise<{ head: ChargeCategory | 'pharmacy'; lines: number; amount: number }[]> {
  const { data, error } = await supabase.rpc('sehat_day_heads', { p_business: businessId, p_from: from, p_to: to })
  oops(error)
  return ((data ?? []) as { head: ChargeCategory | 'pharmacy'; lines: number; amount: number }[]).map(h => ({ ...h, amount: Number(h.amount) }))
}

export async function removeCharge(id: string) {
  const { error } = await supabase.from('patient_charges').delete().eq('id', id)
  oops(error)
}

export async function addPayment(
  memberId: string, businessId: string,
  p: { amount: number; method: PaymentMethod; reference?: string; admissionId?: string | null; notes?: string },
  recordedBy?: string | null,
) {
  if (!(p.amount > 0)) throw new Error('A payment has to be more than zero.')
  const { error } = await supabase.from('patient_payments').insert({
    business_id: businessId,
    patient_member_id: memberId,
    admission_id: p.admissionId ?? null,
    amount: p.amount,
    method: p.method,
    reference: p.reference || null,
    notes: p.notes || null,
    recorded_by: recordedBy ?? null,
  })
  oops(error)
}

/**
 * 0301: a payment taken in parts — half UPI, half cash — on the patient's
 * account. One insert, so either every part is recorded or none is.
 */
export async function addPayments(
  memberId: string, businessId: string, parts: SplitPayment<PaymentMethod>[], recordedBy?: string | null,
  admissionId?: string | null,
) {
  const rows = parts.filter(p => p.amount > 0)
  if (!rows.length) throw new Error('A payment has to be more than zero.')
  const { error } = await supabase.from('patient_payments').insert(rows.map(p => ({
    business_id: businessId,
    patient_member_id: memberId,
    admission_id: admissionId ?? null,
    amount: p.amount,
    method: p.method,
    reference: p.reference || null,
    recorded_by: recordedBy ?? null,
  })))
  oops(error)
}

export async function removePayment(id: string) {
  // 0159: only the owner or a manager may; for anyone else RLS removes nothing
  // rather than erroring, so ask for the row back to know which it was.
  const { data, error } = await supabase.from('patient_payments').delete().eq('id', id).select('id')
  if (error?.message.includes('refund_of')) throw new Error('Part of this payment was refunded, so it cannot be removed.')
  oops(error)
  if (!data?.length) throw new Error('Only the owner or a manager can remove a payment.')
}

/**
 * Give money back against a payment (0160) — owner, manager or doctor. With a
 * charge, the fee is taken off too (recorded as a discount, "Refunded: …"), so
 * the patient is not left owing it; without, it is money back only.
 */
export async function refundPayment(
  paymentId: string, amount: number, method: PaymentMethod, reason: string, chargeId: string | null,
) {
  const { error } = await supabase.rpc('sehat_refund_payment', {
    p_payment: paymentId, p_amount: amount, p_method: method, p_reason: reason, p_charge: chargeId,
  })
  oops(error)
}

/**
 * Work out the bed charge for a stay and post it.
 *
 * Idempotent server-side: it deletes the bed line it previously wrote before
 * writing a new one, so calling it again after a bed move or a late discharge
 * corrects the bill rather than doubling it. Returns 0 when the bed has no
 * daily rate, which is not an error — plenty of clinics do not charge by bed.
 */
export async function postBedCharges(admissionId: string): Promise<number> {
  const { data, error } = await supabase.rpc('sehat_post_bed_charges', {
    p_admission_id: admissionId,
  })
  oops(error)
  return Number(data ?? 0)
}

/** Everyone who owes this clinic money. The end-of-day list. */
export async function getOutstanding(businessId: string): Promise<Account[]> {
  const { data, error } = await supabase.from('business_outstanding').select('*')
    .eq('business_id', businessId).order('balance', { ascending: false })
  oops(error)
  return (data ?? []) as Account[]
}

// ── Bills ───────────────────────────────────────────────────────────────────
//
// The charges above are a ledger; a bill is a document. It is numbered, its
// lines are copied rather than read live, and it cannot be edited once issued —
// because it leaves the building, and an insurer will hold a printed copy of it
// for months.
//
// Issuing stamps every charge it took with the bill id, which freezes them: a
// mistyped line stays deletable right up to the moment it is printed on
// something somebody filed, and not after.

export type BillType = 'opd' | 'ipd' | 'account'
export type BillStatus = 'issued' | 'cancelled' | 'superseded'

export interface BillItem {
  category: string
  description: string
  quantity: number
  unit_price: number
  amount: number
  charged_on: string | null
  /** 0226: the GST in `amount`, when the line carries any. */
  gst_rate?: number | null
  tax_amount?: number | null
}

/**
 * 0226: the tax on a bill, from its lines. A discount on the whole bill is
 * spread over every line alike, so the tax comes down with it. null: no line
 * carries GST.
 */
export function billTax(b: { items: BillItem[]; subtotal: number; discount_amount: number }): { taxable: number; cgst: number; sgst: number; tax: number } | null {
  const lineTax = b.items.reduce((s, i) => s + Number(i.tax_amount ?? 0), 0)
  if (!(lineTax > 0)) return null
  const sub = Number(b.subtotal) || 0
  const factor = sub > 0 ? (sub - Number(b.discount_amount || 0)) / sub : 1
  const r2 = (n: number) => Math.round(n * 100) / 100
  const tax = r2(lineTax * factor)
  const cgst = r2(tax / 2)
  return { tax, cgst, sgst: r2(tax - cgst), taxable: r2(sub * factor - tax) }
}

export interface Bill {
  id: string
  bill_no: string
  business_id: string
  patient_member_id: string
  admission_id: string | null
  visit_id: string | null
  bill_type: BillType

  patient_name: string
  patient_age: number | null
  patient_gender: string | null
  mrn: string | null
  clinic_name: string | null
  clinic_address: string | null
  clinic_phone: string | null
  /** 0135: the clinic's banner for printing, when it has one. */
  letterhead_url?: string | null
  clinic_gstin: string | null
  admission_no: string | null
  admitted_at: string | null
  discharged_at: string | null

  subtotal: number
  discount_amount: number
  discount_reason: string | null
  round_off: number
  net_payable: number
  /** Live, not snapshotted — a patient settling next week should see it move. */
  paid: number
  balance_due: number

  issued_at: string
  status: BillStatus
  supersedes: string | null
  superseded_by: string | null
  public_token: string
  sent_at: string | null

  items: BillItem[]
}

/** Every bill for one patient at this clinic, newest first. */
export async function getBills(memberId: string, businessId: string): Promise<Bill[]> {
  const { data, error } = await supabase.from('patient_bill_detail').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .order('issued_at', { ascending: false })
  oops(error)
  return (data ?? []) as Bill[]
}

export async function getBillsForAdmission(admissionId: string): Promise<Bill[]> {
  const { data, error } = await supabase.from('patient_bill_detail').select('*')
    .eq('admission_id', admissionId).order('issued_at', { ascending: false })
  oops(error)
  return (data ?? []) as Bill[]
}

export interface IssueBillInput {
  patientMemberId: string
  businessId: string
  /** Set for an IPD final bill. Scopes the bill to that stay's charges. */
  admissionId?: string | null
  /** Set for a single OPD visit. Omit both to settle everything unbilled. */
  visitId?: string | null
  discount?: number
  discountReason?: string
  /** Charges land on paise, bills settle in rupees. */
  roundOff?: number
  issuedBy?: string | null
  /** Correcting an issued bill: it is superseded and its lines released. */
  supersedes?: string | null
}

export async function issueBill(i: IssueBillInput): Promise<string> {
  const { data, error } = await supabase.rpc('sehat_issue_patient_bill', {
    p_patient_member_id: i.patientMemberId,
    p_business_id: i.businessId,
    p_admission_id: i.admissionId ?? null,
    p_visit_id: i.visitId ?? null,
    p_discount: i.discount ?? 0,
    p_discount_reason: i.discountReason || null,
    p_round_off: i.roundOff ?? 0,
    p_issued_by: i.issuedBy ?? null,
    p_supersedes: i.supersedes ?? null,
  })
  // The everyday refusal: someone pressed Bill twice, or is billing a stay
  // whose charges are already on a bill.
  if (error) {
    throw new Error(error.message.includes('no unbilled charges')
      ? 'Everything here is already on a bill. Add charges, or correct the existing bill.'
      : error.message)
  }
  return data as string
}

/**
 * Cancel a bill and release its charges so they can be billed again.
 *
 * Goes through the RPC rather than a status update: cancelling is two things,
 * and a bill marked cancelled whose charges stayed frozen would be unbillable
 * forever with nothing on screen to say why.
 */
export async function cancelBill(billId: string, reason: string) {
  const { error } = await supabase.rpc('sehat_cancel_patient_bill', {
    p_bill_id: billId,
    p_reason: reason,
  })
  oops(error)
}

/** What the clinic has actually asked for in writing and not been paid. */
export async function getBillsOutstanding(businessId: string): Promise<Bill[]> {
  const { data, error } = await supabase.from('business_bills_outstanding').select('*')
    .eq('business_id', businessId).order('issued_at', { ascending: false })
  oops(error)
  return (data ?? []) as Bill[]
}

/** What the patient sees at /bill/:token. No ids, no phone number. */
export interface PublicBill {
  bill_no: string
  bill_type: BillType
  issued_at: string
  status: BillStatus
  patient_name: string
  patient_age: number | null
  patient_gender: string | null
  mrn: string | null
  clinic_name: string | null
  clinic_address: string | null
  clinic_phone: string | null
  /** 0135: the clinic's banner for printing, when it has one. */
  letterhead_url?: string | null
  clinic_gstin: string | null
  admission_no: string | null
  admitted_at: string | null
  discharged_at: string | null
  subtotal: number
  discount_amount: number
  discount_reason: string | null
  round_off: number
  net_payable: number
  paid: number
  balance_due: number
  items: BillItem[]
  payments: { amount: number; method: string; received_on: string }[]
}

/**
 * Send the bill to the patient.
 *
 * The doctor's own session token, so the function reads the bill through it and
 * lets RLS decide whether this clinic may send it.
 */
export async function sendBill(billId: string, email?: string) {
  const { url, anon } = activeConfig()
  if (!url || !anon) throw new Error('Not configured for sending.')
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Please sign in again to send this.')
  const res = await fetch(`${url}/functions/v1/bill-send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
      apikey: anon,
    },
    body: JSON.stringify({ billId, email }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.ok) {
    throw new Error(body.message ?? body.error
      ?? 'Could not send it. The patient can still be given the printed copy.')
  }
  return body as { whatsapp: boolean; email: boolean }
}

/** The patient's own copy, by token. No login — the token is the authorisation. */
export async function fetchPublicBill(token: string): Promise<PublicBill> {
  const { url, anon } = activeConfig()
  if (!url || !anon) throw new Error('Not configured.')
  const res = await fetch(`${url}/functions/v1/bill-view?token=${encodeURIComponent(token)}`, {
    headers: { Authorization: `Bearer ${anon}`, apikey: anon },
  })
  const body = await res.json().catch(() => ({}))
  if (res.status === 410) throw new Error(body.message ?? 'This bill link has expired.')
  if (!res.ok) throw new Error('That bill could not be found.')
  return body.bill as PublicBill
}

// ── What the clinic earned ──────────────────────────────────────────────────
//
// Two numbers that are never the same and must not be confused:
//
//   billed     what was charged, by the day it was charged
//   collected  what was received, by the day it arrived
//
// A bill raised in March and paid in April is March's earnings and April's
// cash. The report returns both; only `billed` is split by stream, because a
// payment settles a bill rather than a line and nothing records which part of
// it the money was for. See migration 0091.

export type RevenueGrain = 'day' | 'week' | 'month' | 'quarter' | 'half' | 'year'

export const REVENUE_GRAINS: [RevenueGrain, string][] = [
  ['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly'],
  ['quarter', 'Quarterly'], ['half', 'Half-yearly'], ['year', 'Yearly'],
]

export interface RevenueRow {
  period_start: string
  period_end: string
  /** OPD fees. */
  consultation: number
  /** Admission and bed charges. */
  bed: number
  medicine: number
  /** `procedure_` — the SQL column is suffixed because PROCEDURE is reserved. */
  procedure_: number
  lab: number
  consumable: number
  other: number
  billed_total: number
  /** Cash received in the period. Deliberately not split by stream. */
  collected: number
  bills_issued: number
  patients_seen: number
}

export async function getRevenueReport(
  businessId: string,
  grain: RevenueGrain = 'month',
  range: { from?: string | null; to?: string | null } = {},
  /** 0121: one doctor's figures. A doctor always gets their own regardless. */
  practitionerId: string | null = null,
): Promise<RevenueRow[]> {
  const { data, error } = await supabase.rpc('sehat_revenue_report', {
    p_business: businessId,
    p_grain: grain,
    p_from: range.from ?? null,
    p_to: range.to ?? null,
    p_practitioner: practitionerId,
  })
  if (error) throw new Error(error.message)
  // Postgres numerics arrive as strings; every consumer here does arithmetic on
  // them, so coerce once at the boundary rather than in each caller.
  return (data ?? []).map((r: Record<string, unknown>) => ({
    period_start: String(r.period_start),
    period_end: String(r.period_end),
    consultation: Number(r.consultation ?? 0),
    bed: Number(r.bed ?? 0),
    medicine: Number(r.medicine ?? 0),
    procedure_: Number(r.procedure_ ?? 0),
    lab: Number(r.lab ?? 0),
    consumable: Number(r.consumable ?? 0),
    other: Number(r.other ?? 0),
    billed_total: Number(r.billed_total ?? 0),
    collected: Number(r.collected ?? 0),
    bills_issued: Number(r.bills_issued ?? 0),
    patients_seen: Number(r.patients_seen ?? 0),
  }))
}

/** The columns, in the order they are shown and exported. One list so the table
 *  on screen and the downloaded sheet can never drift apart. */
export const REVENUE_COLUMNS: [keyof RevenueRow, string][] = [
  ['period_start', 'From'],
  ['period_end', 'To'],
  ['consultation', 'OPD fees'],
  ['bed', 'Admission & bed'],
  ['medicine', 'Medicines'],
  ['procedure_', 'Procedures'],
  ['lab', 'Lab'],
  ['consumable', 'Consumables'],
  ['other', 'Other'],
  ['billed_total', 'Total billed'],
  ['collected', 'Collected'],
  ['bills_issued', 'Bills issued'],
  ['patients_seen', 'Patients'],
]

/**
 * The report as a CSV, for Excel.
 *
 * Fields are quoted and internal quotes doubled — a clinic name or a period
 * label with a comma in it would otherwise shift every later column, which is
 * the kind of error nobody notices until a total is wrong.
 *
 * Prefixed with a UTF-8 BOM because Excel on Windows reads a plain UTF-8 CSV as
 * the system codepage and turns ₹ into mojibake. The BOM costs three bytes and
 * removes the single most common complaint about exported sheets.
 */
export function revenueCsv(rows: RevenueRow[], grain: RevenueGrain): string {
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const head = REVENUE_COLUMNS.map(([, label]) => q(label)).join(',')
  const body = rows.map(r => REVENUE_COLUMNS.map(([k]) => q(r[k])).join(',')).join('\r\n')
  const label = REVENUE_GRAINS.find(([g]) => g === grain)?.[1] ?? grain
  // A total row, because the first thing anyone does with this sheet is sum it.
  const totals = REVENUE_COLUMNS.map(([k], i) => {
    if (i === 0) return q(`${label} total`)
    if (i === 1) return q('')
    return q(rows.reduce((s, r) => s + Number(r[k] ?? 0), 0).toFixed(2))
  }).join(',')
  return '﻿' + [head, body, totals].filter(Boolean).join('\r\n') + '\r\n'
}

/** Hand the browser a file. Kept here so the page does not grow DOM plumbing. */
export function downloadCsv(filename: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoked on the next tick: revoking synchronously can cancel the download in
  // Safari before it has read the blob.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
