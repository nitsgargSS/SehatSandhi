// plan-addon-order — add a module mid-term, under the plans by doctors (0272).
//
// IPD, Pathology, Diagnostics or Pharmacy, bought while a plan is running: the
// difference it makes to the plan's price for the term — so the bundle
// discount it unlocks is counted — pro rata by the days left. Then it renews
// with the plan.
//
//   Polyclinic with Pharmacy, adds Pathology: ₹1,000 → ₹2,250 a month of
//   add-ons (two add-ons, 10% off) = ₹1,250 a month more; 10 of 30 days
//   left → ₹417 + GST.
//
// Request:  { businessId, code: 'ipd' | 'pathology' | 'diagnostics' | 'pharmacy', action: 'quote' | 'order' }
// Signed-in owner only; clinics and hospitals; only once the plans are live.
// Fulfilment is the shared one: subscription_amount 0 leaves the plan alone,
// plan_addons switches the module on (sehat_fulfil_plan_addons, 0273).
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY,
//      RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET

import { corsHeaders, json } from '../_shared/cors.ts'
import { caller } from '../_shared/caller.ts'
import { resolveActivePlan, termLabel } from '../_shared/pricing.ts'
import { applyGst, extractGst, resolveRecipientState, resolveTaxSettings } from '../_shared/tax.ts'

const DAY = 86_400_000
/** Today in India, as a UTC-midnight date, so day counts match the calendar. */
function todayIst(): Date {
  const d = new Date(Date.now() + 5.5 * 3_600_000)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
}
const isoDate = (d: Date) => d.toISOString().slice(0, 10)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  let body: { businessId?: unknown; code?: unknown; action?: unknown }
  try { body = await req.json() } catch { return json({ error: 'invalid JSON' }, 400) }
  const businessId = typeof body.businessId === 'string' ? body.businessId : ''
  // 0309: 'social' (website and hosting) and 'software' — a clinic on the
  // marketing plan moving to the OPD plan for the rest of its term.
  const code = ['ipd', 'pathology', 'diagnostics', 'pharmacy', 'opd', 'social', 'software', 'connect', 'pkg_clinic_plus', 'pkg_hospital'].includes(String(body.code)) ? String(body.code) : ''
  const action = body.action === 'order' ? 'order' : 'quote'
  if (!businessId) return json({ error: 'businessId required' }, 400)
  if (!code) return json({ error: "code must be 'ipd', 'pathology', 'diagnostics', 'pharmacy', 'opd', 'social', 'connect', 'software', 'pkg_clinic_plus' or 'pkg_hospital'" }, 400)

  const who = caller(req)
  if (!who) return json({ error: 'Please sign in.' }, 401)
  const db = who.asService
  if (!who.isServiceRole) {
    const { data: role, error } = await who.asCaller.rpc('sehat_caller_role', { p_business: businessId })
    if (error) return json({ error: error.message }, 500)
    if (role !== 'owner') {
      return json({ error: 'Only the business’s owner can buy add-ons.' }, 403)
    }
  }

  const { data: b, error: bErr } = await db.from('businesses')
    .select('id, name, vertical, status, months_paid, term_start, term_end, lab_categories, plan_kind, pricing_model')
    .eq('id', businessId).maybeSingle()
  if (bErr) return json({ error: bErr.message }, 500)
  if (!b) return json({ error: 'no such business' }, 404)

  // 0278: a lab adds OPD (a pathology lab) or the pharmacy; clinics and hospitals the rest.
  const isLab = b.vertical === 'lab'
  const diagnostic = ((b.lab_categories ?? []) as string[]).some(c => c === 'radiology' || c === 'cardiology')
  if (isLab ? !(code === 'pharmacy' || (code === 'opd' && !diagnostic)) : !['clinic', 'hospital'].includes(String(b.vertical)) || code === 'opd') {
    return json({ error: 'not_offered', message: code === 'opd' && diagnostic ? 'OPD is already part of a diagnostic centre’s plan.' : 'This add-on is not offered for your kind of business.' }, 409)
  }
  // 0348: moving up to Clinic Plus or Hospital — for a business on the simple price list, on the OPD plan.
  const isPkg = code.startsWith('pkg_')
  const targetPkg = isPkg ? code.slice(4) : null
  if (isPkg && (b.pricing_model !== 'packages' || b.plan_kind === 'marketing' || !['clinic', 'hospital'].includes(String(b.vertical)))) {
    return json({ error: 'not_offered', message: 'A package change is not offered on your current plan.' }, 409)
  }
  // 0348: Patient Connect is for the simple price list, and replaces the separate website add-on there.
  if (code === 'connect' && b.pricing_model !== 'packages') {
    return json({ error: 'not_offered', message: 'Patient Connect is not offered on your current plan.' }, 409)
  }
  if (code === 'social' && b.pricing_model === 'packages') {
    return json({ error: 'not_offered', message: 'Your website and own WhatsApp number are one add-on: Patient Connect.' }, 409)
  }
  // 0309: on the marketing plan, the software add-ons come after the OPD plan.
  const onMarketing = b.plan_kind === 'marketing'
  if (code === 'software' && !onMarketing) return json({ error: 'already_active', message: 'The clinic software is already on your plan.' }, 409)
  if (onMarketing && !['social', 'software'].includes(code)) {
    return json({ error: 'needs_software', message: 'Add the clinic software first — IPD, lab and pharmacy go with it.' }, 409)
  }

  // 0345: nothing is bought on its own during the free month — pay the full plan first.
  const { data: trial } = await db.from('free_trials').select('status').eq('business_id', businessId).maybeSingle()
  if (trial?.status === 'approved') {
    return json({ error: 'in_free_month', message: 'You are in your free month. Pay your full plan first; then you can add this.' }, 409)
  }

  // ── Is there a paid term to add it to? ──
  const today = todayIst()
  const end = b.term_end ? new Date(`${String(b.term_end).slice(0, 10)}T00:00:00Z`) : null
  if (b.status !== 'active' || !end || end.getTime() <= today.getTime()) {
    return json({ error: 'no_active_term', message: 'Your plan is not active. Renew your plan first, then add this.' }, 409)
  }

  // ── 0279: an existing customer keeps its old plan until its notice has run ──
  const { data: now } = await db.rpc('sehat_plans_apply_now', { p_business: businessId })
  if (now === false) {
    const { data: bf } = await db.from('businesses').select('plans_from').eq('id', businessId).maybeSingle()
    return json({ error: 'not_yet', message: `Your current plan continues until ${bf?.plans_from ?? 'your renewal'}. Until then, switch add-ons on as before.` }, 409)
  }

  // ── Not already on ──
  const { data: current } = await db.rpc('sehat_business_addons', { p_business: businessId })
  const have = ((current ?? []) as string[])
  if (!isPkg && have.includes(code === 'connect' ? 'social' : code)) return json({ error: 'already_active', message: 'This add-on is already on.' }, 409)

  // ── The difference it makes to this term's price ──
  const termMonths = [1, 6, 12].includes(Number(b.months_paid)) ? Number(b.months_paid) : 1
  const quote1 = async (addons: string[], kind?: 'software' | 'marketing', pkg?: string | null) => {
    const { data, error } = await db.rpc('sehat_plan_quote', { p_business: businessId, p_months: termMonths, p_addons: addons, p_kind: kind ?? null, p_package: pkg ?? null })
    if (error) throw new Error(error.message)
    return data as { live: boolean; total: number; monthly: number; tier: string; tier_label: string; addons?: string[] } | null
  }
  let before, after
  try {
    [before, after] = await Promise.all(code === 'software'
      ? [quote1(have, 'marketing'), quote1(have, 'software')]
      : isPkg ? [quote1(have), quote1(have, undefined, targetPkg)]
      : [quote1(have), quote1([...have, code])])
  }
  catch (e) { return json({ error: String((e as Error).message) }, 500) }
  if (!before || !after || !after.live) {
    return json({ error: 'not_live', message: 'Add-ons are not on sale yet.' }, 409)
  }
  const { data: ap } = code === 'software' || isPkg
    ? { data: { label: isPkg ? `Move to ${after.tier_label}` : `Clinic software (${after.tier_label})`, is_enabled: true } }
    : await db.from('plan_addons').select('label, is_enabled').eq('code', code).maybeSingle()
  if (!ap || !ap.is_enabled) return json({ error: 'not_offered', message: 'This add-on is not offered at the moment.' }, 409)
  const monthly = Number(after.monthly) - Number(before.monthly)
  const fullFee = Number(after.total) - Number(before.total)
  if (!(fullFee > 0)) return json({ error: 'free', message: 'This add-on costs nothing more on your plan.' }, 409)

  // Pro rata by days. The term is the one on the listing; if its start is
  // missing, it is the term's length back from its end.
  const start = b.term_start
    ? new Date(`${String(b.term_start).slice(0, 10)}T00:00:00Z`)
    : (() => { const d = new Date(end); d.setUTCMonth(d.getUTCMonth() - termMonths); return d })()
  const daysInTerm = Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY))
  const daysLeft = Math.min(daysInTerm, Math.max(1, Math.round((end.getTime() - today.getTime()) / DAY)))
  const amount = Math.max(1, Math.round(fullFee * daysLeft / daysInTerm))

  const [plan, taxSettings, recipientState] = await Promise.all([
    resolveActivePlan(db), resolveTaxSettings(db), resolveRecipientState(db, businessId),
  ])
  const tax = plan.price_includes_gst
    ? extractGst(amount, taxSettings, recipientState)
    : applyGst(amount, taxSettings, recipientState)

  const label = termLabel(termMonths)
  const lineItems = [{
    label: `${ap.label}${isPkg ? '' : ' add-on'} — ₹${monthly}/month more, ${label.toLowerCase()} plan, ${daysLeft} of ${daysInTerm} days (${isoDate(today)} to ${isoDate(end)})`,
    amount,
  }]
  const quote = {
    ok: true, code, label: ap.label, termMonths, termLabel: label, termStart: isoDate(today), termEnd: isoDate(end),
    daysLeft, daysInTerm, monthly, fullFee, amount, tax, lineItems,
  }
  if (action === 'quote') return json(quote)

  // ── Order ──
  const keyId = Deno.env.get('RAZORPAY_KEY_ID')
  const keySecret = Deno.env.get('RAZORPAY_KEY_SECRET')
  if (!keyId || !keySecret) return json({ error: 'Razorpay not configured' }, 500)

  const { data: pay, error: pErr } = await db.from('payments').insert({
    business_id: businessId,
    amount: tax.grandTotal,
    type: 'listing',
    status: 'pending',
    period_months: termMonths,
    term_start: isoDate(today),
    term_end: isoDate(end),
    taxable_value: tax.taxableValue,
    gst_rate: tax.applied ? tax.rate : 0,
    cgst_amount: tax.cgst,
    sgst_amount: tax.sgst,
    igst_amount: tax.igst,
    tax_total: tax.taxTotal,
    place_of_supply: tax.placeOfSupply,
    subscription_amount: 0,
    // 0348: Patient Connect is the own-number WhatsApp (Pro) and the full website: fulfilment
    // switches the WhatsApp plan on from these two, and the website through 'social'.
    whatsapp_addon: code === 'connect',
    whatsapp_plan: code === 'connect' ? 'pro' : null,
    plan_addons: isPkg ? (after.addons ?? have) : code === 'software' ? have : [...have, code === 'connect' ? 'social' : code],
    // 0309: the OPD plan's tier, so fulfilment moves the business to it.
    plan_tier: code === 'software' || isPkg ? after.tier : null,
    coupon_discount: 0,
    line_items: lineItems,
  }).select('id').single()
  if (pErr) return json({ error: `payments insert: ${pErr.message}` }, 500)

  const amountPaise = Math.round(tax.grandTotal * 100)
  const rzp = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: amountPaise, currency: 'INR', receipt: pay.id,
      notes: { payment_row_id: pay.id, business_id: businessId, kind: 'plan_addon', addon: code },
    }),
  })
  const order = await rzp.json()
  if (!rzp.ok) {
    await db.from('payments').update({ status: 'failed' }).eq('id', pay.id)
    return json({ error: 'razorpay order failed', detail: order }, 502)
  }
  await db.from('payments').update({ razorpay_order_id: order.id }).eq('id', pay.id)

  return json({ ...quote, orderId: order.id, amountPaise, currency: 'INR', keyId, paymentRowId: pay.id })
})
