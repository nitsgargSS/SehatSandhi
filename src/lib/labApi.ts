import { prepareUpload } from './shrinkUpload'
import { supabase } from './supabase'
import { activeConfig } from './env'

// The lab (0168): tests, packages, orders, results, signed reports.
//
// For businesses registered as a Diagnostic Lab, and clinics or hospitals an
// admin switches the in-house lab on for. Every write is an RPC, so the order,
// its charges and its numbering move together inside the database.

export type LabCategory = 'pathology' | 'radiology' | 'cardiology' | 'other'
export type ParamKind = 'number' | 'text' | 'select' | 'long_text'
export type OrderStatus = 'ordered' | 'collected' | 'in_progress' | 'ready' | 'reported' | 'cancelled'

export interface LabParameter {
  id?: string
  name: string
  unit?: string | null
  kind: ParamKind
  options?: string[] | null
  ref_low?: number | null
  ref_high?: number | null
  ref_low_f?: number | null
  ref_high_f?: number | null
  ref_text?: string | null
}

export interface LabTest {
  id: string
  business_id: string
  catalogue_code: string | null
  name: string
  category: LabCategory
  department: string | null
  sample_type: string | null
  report_kind: 'parameters' | 'narrative'
  price: number
  tat_hours: number | null
  is_active: boolean
  parameters?: LabParameter[]
}

export interface LabPackage {
  id: string
  name: string
  description: string | null
  price: number
  is_active: boolean
  test_ids: string[]
}

export interface LabOrderItem {
  id: string
  name: string
  package_name: string | null
  status: 'pending' | 'entered' | 'approved'
  report_kind: 'parameters' | 'narrative'
  test_id: string | null
  category: LabCategory | null
  /** 0176: who entered the result, as they were named then. */
  entered_by_name?: string | null
  entered_at?: string | null
}

export interface LabReportRef {
  id: string
  report_no: string
  version: number
  token: string
  approved_by_name: string | null
  approved_at: string
  sent_at: string | null
  sent_channels: string[]
  send_error: string | null
}

export interface LabOrder {
  id: string
  business_id: string
  order_no: string
  patient_member_id: string
  patient_name: string
  patient_age: number | null
  patient_gender: string | null
  patient_phone: string | null
  mrn: string | null
  visit_id: string | null
  source: 'desk' | 'doctor' | 'app' | 'whatsapp' | 'referral'
  ordered_by_name: string | null
  referred_by: string | null
  collection: 'lab' | 'home'
  collection_address: string | null
  collection_slot: string | null
  collector_id: string | null
  collector_name: string | null
  home_fee: number
  priority: 'routine' | 'urgent'
  notes: string | null
  status: OrderStatus
  collected_at: string | null
  collected_by_name: string | null
  cancelled_reason: string | null
  created_by_name: string | null
  created_at: string
  item_count: number
  pending_count: number
  entered_count: number
  items: LabOrderItem[]
  latest_report: LabReportRef | null
  /** 0288: when the lab took the order on — null for a doctor's or app order not yet accepted. */
  accepted_at?: string | null
  accepted_by_name?: string | null
  /** 0290: sent by another business on Sehatsandhi. */
  referral_from_name?: string | null
  referral_payer?: 'patient' | 'hospital' | null
  referral_amount?: number | null
}

export interface LabResult {
  parameter_id: string | null
  name: string
  unit: string | null
  kind: ParamKind
  value_num: number | null
  value_text: string | null
  ref_low: number | null
  ref_high: number | null
  ref_text: string | null
  flag: 'L' | 'H' | 'N' | null
}

export const STATUS_LABEL: Record<OrderStatus, string> = {
  ordered: 'To collect', collected: 'Sample collected', in_progress: 'Results in progress',
  ready: 'Ready to approve', reported: 'Reported', cancelled: 'Cancelled',
}

const oops = (e: { message: string } | null) => { if (e) throw new Error(e.message) }

// ── Settings & catalogue ────────────────────────────────────────────────────

export async function getLabSettings(businessId: string): Promise<{ on: boolean; homeFee: number; offer: string }> {
  const [{ data: on }, { data: b }] = await Promise.all([
    supabase.rpc('sehat_lab_on', { p_business: businessId }),
    supabase.from('businesses').select('lab_home_fee, lab_offer').eq('id', businessId).maybeSingle(),
  ])
  const row = b as { lab_home_fee?: number; lab_offer?: string | null } | null
  return { on: Boolean(on), homeFee: Number(row?.lab_home_fee ?? 0), offer: row?.lab_offer ?? '' }
}

export async function saveLabSettings(businessId: string, homeFee: number) {
  const { error } = await supabase.rpc('sehat_lab_settings', { p_business: businessId, p_home_fee: homeFee })
  oops(error)
}

/** 0246: the one line patients see with this lab on WhatsApp, e.g. "10% off on MRI and CT scans". Empty clears it. */
export async function saveLabOffer(businessId: string, offer: string) {
  const { error } = await supabase.rpc('sehat_lab_offer_save', { p_business: businessId, p_offer: offer })
  oops(error)
}

export async function adminSetLab(businessId: string, on: boolean) {
  const { error } = await supabase.rpc('sehat_admin_set_lab', { p_business: businessId, p_on: on })
  oops(error)
}

export async function importCatalogue(businessId: string, codes: string[] | null = null): Promise<number> {
  const { data, error } = await supabase.rpc('sehat_lab_import_catalogue', { p_business: businessId, p_codes: codes })
  oops(error)
  return Number(data ?? 0)
}

export async function getTests(businessId: string, withParams = false): Promise<LabTest[]> {
  const { data, error } = await supabase.from('lab_tests')
    .select(withParams ? '*, parameters:lab_test_parameters(*)' : '*')
    .eq('business_id', businessId).order('category').order('name')
  oops(error)
  return ((data ?? []) as unknown as LabTest[]).map(t => ({
    ...t, price: Number(t.price),
    parameters: t.parameters ? [...t.parameters].sort((a, b) => ((a as { sort_order?: number }).sort_order ?? 0) - ((b as { sort_order?: number }).sort_order ?? 0)) : undefined,
  }))
}

export async function getTestParameters(testId: string): Promise<(LabParameter & { id: string })[]> {
  const { data, error } = await supabase.from('lab_test_parameters').select('*').eq('test_id', testId).order('sort_order')
  oops(error)
  return (data ?? []) as (LabParameter & { id: string })[]
}

export async function saveTest(businessId: string, test: Partial<LabTest>, params: LabParameter[] | null): Promise<string> {
  const { data, error } = await supabase.rpc('sehat_lab_save_test', { p_business: businessId, p_test: test, p_params: params })
  oops(error)
  return data as string
}

export async function getPackages(businessId: string): Promise<LabPackage[]> {
  const { data, error } = await supabase.from('lab_packages')
    .select('id, name, description, price, is_active, lab_package_tests(test_id)')
    .eq('business_id', businessId).order('name')
  oops(error)
  return (data ?? []).map((p: Record<string, unknown>) => ({
    id: p.id as string, name: p.name as string, description: (p.description as string) ?? null,
    price: Number(p.price), is_active: Boolean(p.is_active),
    test_ids: ((p.lab_package_tests as { test_id: string }[]) ?? []).map(x => x.test_id),
  }))
}

export async function savePackage(businessId: string, pkg: Partial<LabPackage>, testIds: string[]): Promise<string> {
  const { data, error } = await supabase.rpc('sehat_lab_save_package', {
    p_business: businessId,
    p_package: { id: pkg.id, name: pkg.name, description: pkg.description, price: pkg.price, is_active: pkg.is_active },
    p_test_ids: testIds,
  })
  oops(error)
  return data as string
}

// ── Orders ──────────────────────────────────────────────────────────────────

export interface NewLabOrder {
  memberId: string
  testIds: string[]
  packageIds: string[]
  visitId?: string | null
  collection?: 'lab' | 'home'
  address?: string
  slot?: string | null
  homeFee?: number | null
  priority?: 'routine' | 'urgent'
  notes?: string
  referredBy?: string
}

export async function createOrder(businessId: string, o: NewLabOrder): Promise<string> {
  const { data, error } = await supabase.rpc('sehat_lab_create_order', {
    p_business: businessId, p_member: o.memberId, p_test_ids: o.testIds, p_package_ids: o.packageIds,
    p_visit_id: o.visitId ?? null, p_collection: o.collection ?? 'lab', p_address: o.address ?? null,
    p_priority: o.priority ?? 'routine', p_notes: o.notes ?? null, p_referred_by: o.referredBy ?? null,
    p_slot: o.slot || null, p_home_fee: o.homeFee ?? null,
  })
  oops(error)
  return data as string
}

const toOrder = (r: Record<string, unknown>) => ({ ...(r as unknown as LabOrder), home_fee: Number(r.home_fee ?? 0) })

// ── 0354: the referring doctor, and the prescription on an order ───────────

export interface ReferrerInfo { referred_by: string | null; phone: string | null; email: string | null; share: boolean; shared_at: string | null }
export interface OrderFile { id: string; storage_path: string; mime: string | null; size_bytes: number | null; created_at: string; created_by_name: string | null }

/** The referring doctor's WhatsApp number / email, and whether the patient agreed to the report being shared with them. */
export async function setOrderReferrer(orderId: string, o: { phone?: string; email?: string; consent: boolean }): Promise<void> {
  const { error } = await supabase.rpc('sehat_lab_order_referrer', { p_order: orderId, p_phone: o.phone ?? null, p_email: o.email ?? null, p_consent: o.consent })
  oops(error)
}
export async function getReferrerInfo(orderId: string): Promise<ReferrerInfo | null> {
  const { data, error } = await supabase.rpc('sehat_lab_order_referrer_info', { p_order: orderId })
  oops(error)
  return (data as ReferrerInfo | null) ?? null
}
export async function markSharedWithReferrer(orderId: string): Promise<void> {
  const { error } = await supabase.rpc('sehat_lab_order_mark_shared', { p_order: orderId })
  oops(error)
}
/** Attach the doctor's prescription (a photo or PDF) to an order. Kept for the lab's staff; never a report. */
export async function attachPrescription(files: File[], o: { businessId: string; memberId: string; orderId: string }): Promise<void> {
  const prep = await prepareUpload(files)
  const file = prep.file
  const clean = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80)
  const path = `${o.businessId}/${o.memberId}/rx-${crypto.randomUUID()}-${clean}`
  const { error: upErr } = await supabase.storage.from('patient-documents').upload(path, file, { contentType: file.type, upsert: false })
  if (upErr) throw new Error(upErr.message)
  const { error } = await supabase.rpc('sehat_lab_order_attach', { p_order: o.orderId, p_storage_path: path, p_mime: file.type, p_size: file.size })
  if (error) {
    await supabase.storage.from('patient-documents').remove([path]).catch(() => undefined)
    throw new Error(error.message)
  }
}
export async function getOrderFiles(orderId: string): Promise<OrderFile[]> {
  const { data, error } = await supabase.rpc('sehat_lab_order_files', { p_order: orderId })
  oops(error)
  return (data ?? []) as OrderFile[]
}
export async function orderFileUrl(path: string): Promise<string | null> {
  const { data } = await supabase.storage.from('patient-documents').createSignedUrl(path, 600)
  return data?.signedUrl ?? null
}

export async function getOrders(businessId: string, opts: { memberId?: string; statuses?: OrderStatus[]; since?: string } = {}): Promise<LabOrder[]> {
  let q = supabase.from('lab_order_detail').select('*').eq('business_id', businessId)
  if (opts.memberId) q = q.eq('patient_member_id', opts.memberId)
  if (opts.statuses?.length) q = q.in('status', opts.statuses)
  if (opts.since) q = q.gte('created_at', opts.since)
  const { data, error } = await q.order('created_at', { ascending: false }).limit(300)
  oops(error)
  return (data ?? []).map(toOrder)
}

export async function getOrder(orderId: string): Promise<LabOrder | null> {
  const { data, error } = await supabase.from('lab_order_detail').select('*').eq('id', orderId).maybeSingle()
  oops(error)
  return data ? toOrder(data) : null
}

/** 0176: collectorId names who actually took the sample; null = the person clicking. */
export async function markCollected(orderId: string, collectorId: string | null = null) {
  const { error } = await supabase.rpc('sehat_lab_mark_collected', { p_order: orderId, p_collector: collectorId })
  oops(error)
}

export async function assignCollector(orderId: string, collectorId: string | null, slot: string | null) {
  const { error } = await supabase.rpc('sehat_lab_assign_collector', { p_order: orderId, p_collector: collectorId, p_slot: slot || null })
  oops(error)
}

export async function cancelOrder(orderId: string, reason: string) {
  const { error } = await supabase.rpc('sehat_lab_cancel_order', { p_order: orderId, p_reason: reason })
  oops(error)
}

// ── Results & reports ───────────────────────────────────────────────────────

export async function getResults(itemId: string): Promise<LabResult[]> {
  const { data, error } = await supabase.from('lab_results').select('*').eq('order_item_id', itemId).order('sort_order')
  oops(error)
  return (data ?? []).map(r => ({ ...r, value_num: r.value_num == null ? null : Number(r.value_num) })) as LabResult[]
}

/** The same parameter's last approved values for this patient, newest first — to compare against. */
export async function getPreviousValues(memberId: string, testId: string, beforeOrderId: string): Promise<Record<string, string>> {
  const { data: orders } = await supabase.from('lab_orders').select('id, created_at')
    .eq('patient_member_id', memberId).neq('id', beforeOrderId).neq('status', 'cancelled')
    .order('created_at', { ascending: false }).limit(20)
  const ids = (orders ?? []).map(o => o.id as string)
  if (!ids.length) return {}
  const { data: items } = await supabase.from('lab_order_items').select('id, order_id')
    .in('order_id', ids).eq('test_id', testId).eq('status', 'approved')
  // Newest order first: `ids` is already in that order.
  const latest = ids.map(id => (items ?? []).find(i => i.order_id === id)).find(Boolean)
  if (!latest) return {}
  const { data: res } = await supabase.from('lab_results').select('parameter_id, value_num, value_text').eq('order_item_id', latest.id)
  const out: Record<string, string> = {}
  for (const r of res ?? []) if (r.parameter_id) out[r.parameter_id] = r.value_text ?? (r.value_num != null ? String(r.value_num) : '')
  return out
}

export async function saveResults(itemId: string, values: { parameter_id: string; value: string }[]) {
  const { error } = await supabase.rpc('sehat_lab_save_results', { p_item: itemId, p_values: values })
  oops(error)
}

export async function approveOrder(orderId: string): Promise<{ report_id: string; token: string; version: number }> {
  const { data, error } = await supabase.rpc('sehat_lab_approve', { p_order: orderId })
  oops(error)
  return data as { report_id: string; token: string; version: number }
}

/** WhatsApp link (and email when given) — the same path prescriptions use. */
export async function sendReport(reportId: string, email?: string): Promise<{ whatsapp: boolean; email: boolean; errors?: string[] }> {
  const { url, anon } = activeConfig()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Please sign in again to send this.')
  const res = await fetch(`${url}/functions/v1/lab-report-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`, apikey: anon },
    body: JSON.stringify({ reportId, email }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? 'Could not send the report.')
  // 0217: nothing went, and the reason is the wallet — say so.
  if (!body.ok && body.message) throw new Error(body.message)
  return body
}

export async function getPublicReport(token: string) {
  const { data, error } = await supabase.rpc('sehat_lab_report_public', { p_token: token })
  if (error) throw new Error(error.message)
  return data as PublicReport
}

export interface PublicReport {
  error?: 'not_found' | 'expired'
  report_no: string
  version: number
  approved_at: string
  approved_by_name: string | null
  approved_by_qualification: string | null
  lab: { name: string; address: string | null; phone: string | null; letterhead_url: string | null; reg_number: string | null }
  patient: { name: string; age: number | null; gender: string | null }
  order: { order_no: string; created_at: string; collected_at: string | null; referred_by: string | null }
  items: { name: string; department: string | null; report_kind: 'parameters' | 'narrative'
           results: { name: string; unit: string | null; kind: ParamKind; value: string | null; flag: 'L' | 'H' | 'N' | null
                      ref_low: number | null; ref_high: number | null; ref_text: string | null }[] }[]
}

/** "13 – 17 g/dL", or the lab's own wording where it gave one. */
export function rangeText(r: { ref_low: number | null; ref_high: number | null; ref_text: string | null; unit?: string | null }): string {
  if (r.ref_text && r.ref_low == null && r.ref_high == null) return r.ref_text
  const u = r.unit ? ` ${r.unit}` : ''
  if (r.ref_low != null && r.ref_high != null) return `${r.ref_low} – ${r.ref_high}${u}`
  if (r.ref_low != null) return `≥ ${r.ref_low}${u}`
  if (r.ref_high != null) return `≤ ${r.ref_high}${u}`
  return r.ref_text ?? ''
}

// ── Repeat tests & follow-ups (0169) ────────────────────────────────────────

export type FollowupStatus = 'due' | 'reminded' | 'booked' | 'done' | 'dismissed'

export interface LabFollowup {
  id: string
  patient_member_id: string
  patient_name: string
  patient_age: number | null
  patient_phone: string | null
  test_id: string | null
  test_name: string
  due_on: string
  days_to_due: number
  reason: 'routine' | 'abnormal' | 'manual'
  status: FollowupStatus
  reminded_at: string | null
  reminded_count: number
  from_order_no: string | null
  last_tested_at: string | null
  booked_order_no: string | null
  note: string | null
}

export async function getFollowups(businessId: string, filter: 'due7' | 'overdue' | 'abnormal' | 'reminded' | 'booked' | 'upcoming'): Promise<LabFollowup[]> {
  const today = new Date().toISOString().slice(0, 10)
  const in7 = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10)
  let q = supabase.from('lab_followup_detail').select('*').eq('business_id', businessId)
  if (filter === 'due7') q = q.in('status', ['due', 'reminded']).gte('due_on', today).lte('due_on', in7)
  else if (filter === 'overdue') q = q.in('status', ['due', 'reminded']).lt('due_on', today)
  else if (filter === 'abnormal') q = q.in('status', ['due', 'reminded']).eq('reason', 'abnormal')
  else if (filter === 'reminded') q = q.eq('status', 'reminded')
  else if (filter === 'booked') q = q.eq('status', 'booked')
  else q = q.in('status', ['due', 'reminded']).gte('due_on', today)
  const { data, error } = await q.order('due_on').limit(500)
  oops(error)
  return (data ?? []) as LabFollowup[]
}

export async function followupAction(id: string, action: 'reminded' | 'reschedule' | 'dismiss', due?: string, note?: string) {
  const { error } = await supabase.rpc('sehat_lab_followup_action', { p_id: id, p_action: action, p_due: due ?? null, p_note: note ?? null })
  oops(error)
}

export async function addFollowup(businessId: string, memberId: string, testId: string, due: string, note?: string) {
  const { error } = await supabase.rpc('sehat_lab_add_followup', { p_business: businessId, p_member: memberId, p_test: testId, p_due: due, p_note: note ?? null })
  oops(error)
}

export interface CrmSummary {
  due_7d: number; overdue: number; abnormal_open: number; reminded: number; came_back: number
  booked_revenue: number; lapsed_12m: number
}
export async function getCrmSummary(businessId: string, days = 30): Promise<CrmSummary> {
  const { data, error } = await supabase.rpc('sehat_lab_crm_summary', { p_business: businessId, p_days: days })
  oops(error)
  return data as CrmSummary
}

export type Segment = 'overdue' | 'due_7d' | 'due_30d' | 'abnormal' | 'lapsed'
export async function getSegment(businessId: string, segment: Segment) {
  const { data, error } = await supabase.rpc('sehat_lab_segment', { p_business: businessId, p_segment: segment })
  oops(error)
  return (data ?? []) as { patient_member_id: string; patient_name: string; patient_phone: string | null; detail: string; due_on: string | null; last_tested_at: string | null }[]
}

export async function setRepeatDays(testId: string, days: number | null) {
  const { error } = await supabase.rpc('sehat_lab_set_repeat_days', { p_test: testId, p_days: days ?? 0 })
  oops(error)
}

/** WhatsApp from the lab's own phone — click to chat, no template needed. */
export function reminderLink(phone: string | null, patientName: string, testName: string, labName: string, due: string) {
  const d = new Date(due + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  const text = `Namaste ${patientName.split(' ')[0]} ji, your ${testName} is due around ${d}. `
    + `Reply here to book — we can also collect the sample at your home. — ${labName}`
  const digits = String(phone ?? '').replace(/\D/g, '')
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : null
}

// ── Uploaded report files, sent as they are (0169) ──────────────────────────

export interface UploadedReport {
  id: string
  patient_member_id: string
  patient_name: string
  patient_phone: string | null
  order_id: string | null
  order_no: string | null
  title: string
  mime_type: string | null
  size_bytes: number | null
  report_date: string | null
  public_token: string
  expires_on: string
  purged_at: string | null
  sent_at: string | null
  sent_channels: string[]
  send_error: string | null
  uploaded_by_name: string | null
  created_at: string
}

export async function getUploads(businessId: string, opts: { memberId?: string; orderId?: string } = {}): Promise<UploadedReport[]> {
  let q = supabase.from('lab_uploaded_report_detail').select('*').eq('business_id', businessId)
  if (opts.memberId) q = q.eq('patient_member_id', opts.memberId)
  if (opts.orderId) q = q.eq('order_id', opts.orderId)
  const { data, error } = await q.order('created_at', { ascending: false }).limit(200)
  oops(error)
  return (data ?? []) as UploadedReport[]
}

/** Puts the file in the patient's folder, records it (with the lab's retention)
 *  and returns its id. The file itself is never changed. */
// Takes one PDF, or one or more photos of the pages: photos are compressed and
// several are joined into one PDF first (shrinkUpload.ts). Returns the sizes so
// the screen can say how much was saved.
export async function uploadReport(files: File[], o: { businessId: string; memberId: string; title: string; orderId?: string | null; reportDate?: string | null }): Promise<{ id: string; token: string; expires_on: string; originalBytes: number; bytes: number; pages: number }> {
  const prep = await prepareUpload(files)
  const file = prep.file
  const clean = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80)
  const path = `${o.businessId}/${o.memberId}/lab-${crypto.randomUUID()}-${clean}`
  const { error: upErr } = await supabase.storage.from('patient-documents').upload(path, file, { contentType: file.type, upsert: false })
  if (upErr) throw new Error(upErr.message)
  const { data, error } = await supabase.rpc('sehat_lab_upload_report', {
    p_business: o.businessId, p_member: o.memberId, p_storage_path: path, p_title: o.title,
    p_mime: file.type, p_size: file.size, p_report_date: o.reportDate || null, p_order: o.orderId ?? null,
  })
  if (error) {
    await supabase.storage.from('patient-documents').remove([path]).catch(() => undefined)
    throw new Error(error.message)
  }
  return { ...(data as { id: string; token: string; expires_on: string }), originalBytes: prep.originalBytes, bytes: file.size, pages: prep.pages }
}

export async function sendUpload(uploadId: string): Promise<{ whatsapp: boolean; email: boolean; errors?: string[] }> {
  const { url, anon } = activeConfig()
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Please sign in again to send this.')
  const res = await fetch(`${url}/functions/v1/lab-report-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`, apikey: anon },
    body: JSON.stringify({ uploadId }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? 'Could not send the report.')
  // 0217: nothing went, and the reason is the wallet — say so.
  if (!body.ok && body.message) throw new Error(body.message)
  return body
}

export async function getUploadedFile(token: string) {
  const { url, anon } = activeConfig()
  const res = await fetch(`${url}/functions/v1/lab-file-view?token=${encodeURIComponent(token)}`, { headers: { apikey: anon, Authorization: `Bearer ${anon}` } })
  const body = await res.json().catch(() => ({}))
  if (res.status === 410) return { expired: true as const, message: body.message as string }
  if (!res.ok) return { missing: true as const }
  return body as { title: string; lab_name: string | null; patient_name: string | null; report_date: string | null
                   uploaded_at: string; expires_on: string; mime_type: string | null; url: string }
}

// ── 0177: which kinds of tests a business does ─────────────────────────────

/** What a standalone lab is (0272: three plans). A diagnostic centre runs imaging and heart, lung and nerve tests. */
export const LAB_KIND_OPTIONS: { value: 'pathology' | 'radiology' | 'both'; label: string; cats: LabCategory[] }[] = [
  { value: 'pathology', label: 'Pathology lab — blood, urine and stool tests', cats: ['pathology'] },
  { value: 'radiology', label: 'Diagnostic centre — X-ray, ultrasound, CT, MRI, ECG, echo, TMT, Holter, PFT, EEG, NCV', cats: ['radiology', 'cardiology'] },
  { value: 'both', label: 'Diagnostic centre with pathology — all of the above', cats: ['pathology', 'radiology', 'cardiology'] },
]

/** 0276: how a category reads. Diagnostics is radiology + cardiology. */
export const CATEGORY_LABEL: Record<string, string> = {
  pathology: 'Pathology', radiology: 'Imaging', cardiology: 'Heart, lungs & nerves', other: 'Other',
}

/** 0276: the groups diagnostic tests are listed under; a lab may name its own. */
export const DIAGNOSTIC_GROUPS: Record<'radiology' | 'cardiology', string[]> = {
  radiology: ['X-ray', 'Ultrasound & Doppler', 'CT scan', 'MRI', 'Mammography', 'Bone density', 'Contrast studies', 'Nuclear medicine'],
  cardiology: ['Heart', 'Lungs', 'Brain & nerves', 'Hearing'],
}

/** What a clinic or hospital may do in-house (tick any). */
export const IN_CLINIC_TESTS: { value: LabCategory; label: string }[] = [
  { value: 'pathology', label: 'Blood & urine tests (sample collection / pathology)' },
  { value: 'radiology', label: 'Imaging — X-ray, ultrasound, CT, MRI, mammography' },
  { value: 'cardiology', label: 'Heart, lungs & nerves — ECG, echo, TMT, Holter, PFT, EEG, NCV' },
]

export const labKindOf = (cats: string[] | null | undefined): 'pathology' | 'radiology' | 'both' | null =>
  !cats?.length ? null
    : cats.includes('pathology') ? (cats.some(c => c === 'radiology' || c === 'cardiology') ? 'both' : 'pathology')
    : 'radiology'

/** Tests a business sees: its chosen kinds, plus 'other'. Nothing chosen = everything. */
export const testVisible = (cats: string[] | null | undefined, category: string | null | undefined) =>
  !cats?.length || !category || category === 'other' || cats.includes(category)

export async function setLabTests(businessId: string, categories: string[]): Promise<{ lab_categories: string[]; lab_module: boolean }> {
  const { data, error } = await supabase.rpc('sehat_set_lab_tests', { p_business: businessId, p_categories: categories })
  oops(error)
  return data as { lab_categories: string[]; lab_module: boolean }
}


/** 0288: the lab takes on an order a doctor (or a patient's app) placed. */
export async function acceptOrder(orderId: string) {
  const { error } = await supabase.rpc('sehat_lab_accept', { p_order: orderId })
  oops(error)
}

/** 0288: reports signed for tests I ordered, not yet opened. */
export interface ReportReady {
  order_id: string
  order_no: string
  patient_member_id: string
  patient_name: string
  tests: string | null
  approved_at: string
  report_token: string
  out_of_range: number
}

export async function getReportsReady(businessId: string): Promise<ReportReady[]> {
  const { data, error } = await supabase.rpc('sehat_my_reports_ready', { p_business: businessId })
  oops(error)
  return (data ?? []) as ReportReady[]
}

export async function markReportSeen(orderId: string) {
  const { error } = await supabase.rpc('sehat_lab_report_seen', { p_order: orderId })
  oops(error)
}

// ── 0290: tests sent to another lab on Sehatsandhi ──────────────────────────

export interface ReferralLab {
  id: string
  name: string
  city: string | null
  address: string | null
  phone: string | null
  categories: string[] | null
  tests: number
  same_city: boolean
}

export interface ReferralMenu {
  tests: { id: string; name: string; category: LabCategory; department: string | null; price: number; tat_hours: number | null }[]
  packages: { id: string; name: string; price: number }[]
}

export interface ReferredTest {
  order_id: string
  order_no: string
  lab_id: string
  lab_name: string
  lab_phone: string | null
  patient_member_id: string
  patient_name: string
  tests: string | null
  status: OrderStatus
  priority: 'routine' | 'urgent'
  payer: 'patient' | 'hospital'
  amount: number
  ordered_by_name: string | null
  note: string | null
  created_at: string
  accepted_at: string | null
  collected_at: string | null
  cancelled_reason: string | null
  report_no: string | null
  report_token: string | null
  approved_at: string | null
  out_of_range: number
}

/** Labs on Sehatsandhi that take orders. kind: 'pathology' or 'imaging' (scans and heart/lung tests). */
export async function getReferralLabs(businessId: string, kind: 'pathology' | 'imaging' | null, query = ''): Promise<ReferralLab[]> {
  const { data, error } = await supabase.rpc('sehat_referral_labs', { p_business: businessId, p_kind: kind, p_query: query.trim() || null })
  oops(error)
  return (data ?? []) as ReferralLab[]
}

export async function getReferralMenu(businessId: string, labId: string): Promise<ReferralMenu> {
  const { data, error } = await supabase.rpc('sehat_referral_lab_menu', { p_business: businessId, p_lab: labId })
  oops(error)
  const m = data as ReferralMenu
  return { tests: m.tests.map(t => ({ ...t, price: Number(t.price) })), packages: m.packages.map(p => ({ ...p, price: Number(p.price) })) }
}

export async function referTests(businessId: string, r: {
  memberId: string; labId: string; testIds: string[]; packageIds: string[]
  payer: 'patient' | 'hospital'; urgent: boolean; note: string; visitId?: string | null
}): Promise<string> {
  const { data, error } = await supabase.rpc('sehat_lab_refer', {
    p_business: businessId, p_member: r.memberId, p_lab: r.labId, p_test_ids: r.testIds, p_package_ids: r.packageIds,
    p_payer: r.payer, p_priority: r.urgent ? 'urgent' : 'routine', p_note: r.note.trim() || null, p_visit_id: r.visitId ?? null,
  })
  oops(error)
  return data as string
}

export async function getReferredTests(businessId: string, memberId?: string): Promise<ReferredTest[]> {
  const { data, error } = await supabase.rpc('sehat_referred_tests', { p_business: businessId, p_member: memberId ?? null })
  oops(error)
  return ((data ?? []) as ReferredTest[]).map(r => ({ ...r, amount: Number(r.amount ?? 0) }))
}

/** The hospital withdraws a referred order, or the lab declines it — before the sample is collected. */
export async function withdrawReferral(orderId: string, reason: string) {
  const { error } = await supabase.rpc('sehat_lab_referral_withdraw', { p_order: orderId, p_reason: reason })
  oops(error)
}
