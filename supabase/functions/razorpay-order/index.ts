// 30 Sep 2026 (0181): paying is the owner's alone; a manager runs the floor, not the account.
// razorpay-order — create a Razorpay order for a business's chosen coverage.
//
// The amount is computed HERE from the active pricing plan (via the shared
// computePrice), never taken from the client. A business may pay several months
// upfront, so the charge is monthlyTotal × months, with months clamped to what
// the plan allows. We create a pending `payments` row stamped with the plan and
// the term it covers, then hand the order back to the browser to open Razorpay
// Checkout. Verification happens in razorpay-verify, which is where the price
// gets locked onto the listing.
//
// Verticals with no monthly fee (a commission-only vertical, when no flat plan
// covers it) are rejected here — there is nothing to charge upfront. The plan
// and the vertical both come from the server, never from the request body.
//
// Request:  { pincodes: string[], businessId: string, periodMonths?: number,
//             modules?: string[] }   — care_modules codes: 'opd', 'ipd'
// The amount charged INCLUDES GST when tax_settings has it enabled: the plan
// price is the taxable value and 18% is added on top (or backed out, for a plan
// quoted inclusive). The breakdown is stored on the payments row, and
// razorpay-verify turns it into an invoice.
//
// Response: { orderId, amount, currency, keyId, paymentRowId, monthlyTotal,
//             periodMonths, total, tax, planCode, termStart, termEnd }
//
// ── WHO MAY ORDER FOR A BUSINESS ────────────────────────────────────────────
// This used to trust businessId from the body. Anyone holding a business's id
// could overwrite its GSTIN, legal name and billing address (written below,
// before pricing) and pay to switch a suspended listing back on, because
// fulfilment sets status 'active'. Now, before anything is written:
//
//   • signed in       → must be the business's owner
//   • anonymous       → only a brand-new signup: status 'pending', created in
//                       the last SIGNUP_WINDOW_DAYS, never paid. Signup has no
//                       login yet — registration sets no password — so this is
//                       the one case an anonymous caller is legitimate.
//   • service role    → allowed (scripts, server-side renewals)
//   • suspended       → refused for everyone: an admin decision is not undone
//                       by paying.
//
// Env: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//      SUPABASE_ANON_KEY

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'
import { computePrice } from '../_shared/pricing.ts'
import { caller } from '../_shared/caller.ts'

const SIGNUP_WINDOW_DAYS = 7

/**
 * The GSTIN's own check digit, over the first 14 characters.
 *
 * Mirrors gstinCheckDigit in src/hooks/useTaxSettings.ts. A shape check alone
 * accepts a mistyped state code — a wrong first two digits nearly reached our
 * own invoices, and it is the same mistake a customer can make.
 */
function gstinCheckDigit(first14: string): string {
  const charset = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const value = charset.indexOf(first14[i])
    if (value < 0) return ''
    const product = value * (i % 2 === 0 ? 1 : 2)
    sum += Math.floor(product / 36) + (product % 36)
  }
  return charset[(36 - (sum % 36)) % 36]
}

// Term dates are whole calendar months from the start date.
function addMonths(from: Date, months: number): Date {
  const d = new Date(from.getTime())
  d.setUTCMonth(d.getUTCMonth() + months)
  return d
}
const isoDate = (d: Date) => d.toISOString().slice(0, 10)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  const keyId = Deno.env.get('RAZORPAY_KEY_ID')
  const keySecret = Deno.env.get('RAZORPAY_KEY_SECRET')
  if (!keyId || !keySecret) return json({ error: 'Razorpay not configured' }, 500)

  let body: {
    pincodes?: unknown; businessId?: unknown; periodMonths?: unknown; modules?: unknown
    gstin?: unknown; gstLegalName?: unknown; billingAddress?: unknown
    whatsapp?: unknown; couponCode?: unknown; autoRenew?: unknown; whatsappPlan?: unknown; planAddons?: unknown
    whatsappProNumber?: unknown; planKind?: unknown; package?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'invalid JSON' }, 400)
  }

  const pincodes = Array.isArray(body.pincodes) ? body.pincodes.map(String) : []
  const businessId = typeof body.businessId === 'string' ? body.businessId : null
  const requestedMonths = Number.isFinite(body.periodMonths) ? Number(body.periodMonths) : null
  // Codes only. computePrice prices them from care_modules, so a tampered body
  // can choose a different module but not a cheaper one.
  const requestedModules = Array.isArray(body.modules)
    ? (body.modules as unknown[]).filter((m): m is string => typeof m === 'string')
    : []

  if (!pincodes.length) return json({ error: 'no pincodes selected' }, 400)
  if (!businessId) return json({ error: 'businessId required' }, 400)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── May this caller order for this business? (see the header) ───────────
  const { data: biz, error: bizErr } = await supabase
    .from('businesses').select('id, status, created_at').eq('id', businessId).maybeSingle()
  if (bizErr) return json({ error: bizErr.message }, 500)
  if (!biz) return json({ error: 'no such business' }, 404)
  if (biz.status === 'suspended') {
    return json({ error: 'This listing is suspended — please contact us.' }, 403)
  }

  const who = caller(req)
  if (who && !who.isServiceRole) {
    const { data: role, error: roleErr } = await who.asCaller
      .rpc('sehat_caller_role', { p_business: businessId })
    if (roleErr) return json({ error: roleErr.message }, 500)
    if (role !== 'owner') {
      return json({ error: 'Only the business\u2019s owner can pay for this listing.' }, 403)
    }
  } else if (!who) {
    const ageDays = (Date.now() - new Date(biz.created_at).getTime()) / 86_400_000
    const { count: paidCount, error: paidErr } = await supabase
      .from('payments').select('id', { count: 'exact', head: true })
      .eq('business_id', businessId).eq('status', 'paid')
    if (paidErr) return json({ error: paidErr.message }, 500)
    if (biz.status !== 'pending' || ageDays > SIGNUP_WINDOW_DAYS || (paidCount ?? 0) > 0) {
      return json({ error: 'Please log in to pay for this listing.' }, 401)
    }
  }

  // ── The buyer's own GST details, optional ────────────────────────────────
  // Written BEFORE the price is computed, because computePrice resolves the
  // recipient's state from this row to decide CGST+SGST versus IGST. Setting it
  // afterwards would tax the sale as intra-state and then print an inter-state
  // invoice — the money moved and the invoice would disagree.
  //
  // Validated here rather than trusting the client: this number goes on a tax
  // invoice, and a business that cannot claim the input credit because of a
  // typo has paid 18% for nothing.
  const rawGstin = typeof body.gstin === 'string' ? body.gstin.trim().toUpperCase() : ''
  if (rawGstin) {
    if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(rawGstin)) {
      return json({ error: 'That GSTIN is not 15 characters in the expected format.' }, 400)
    }
    const expected = gstinCheckDigit(rawGstin.slice(0, 14))
    if (expected !== rawGstin[14]) {
      return json({
        error: `${rawGstin} fails its own check digit — please re-check it against your GST certificate.`,
      }, 400)
    }

    const patch: Record<string, unknown> = {
      gstin: rawGstin,
      state_code: rawGstin.slice(0, 2),
    }
    if (typeof body.gstLegalName === 'string' && body.gstLegalName.trim()) {
      patch.gst_legal_name = body.gstLegalName.trim()
    }
    if (typeof body.billingAddress === 'string' && body.billingAddress.trim()) {
      patch.billing_address = body.billingAddress.trim()
    }

    const { error: gstErr } = await supabase.from('businesses').update(patch).eq('id', businessId)
    if (gstErr) return json({ error: `could not save GST details: ${gstErr.message}` }, 500)
  }

  // Authoritative amount — server computes it, client cannot influence it.
  // computePrice clamps the requested months to the plan's min/max.
  let priced
  try {
    priced = await computePrice(supabase, pincodes, businessId, null, requestedMonths, null, requestedModules, {
      whatsapp: body.whatsapp === true,
      whatsappPlan: body.whatsappPlan === 'pro' ? 'pro' : 'basic',
      planAddons: Array.isArray(body.planAddons) ? (body.planAddons as unknown[]).filter((x): x is string => typeof x === 'string') : null,
      planKind: body.planKind === 'marketing' ? 'marketing' : body.planKind === 'software' ? 'software' : null,
      pkg: typeof body.package === 'string' ? body.package : null,
      couponCode: typeof body.couponCode === 'string' ? body.couponCode.slice(0, 40) : null,
    })
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 500)
  }

  // A coupon that was asked for and does not apply is an error, not a silent
  // full-price charge.
  if (priced.couponError) return json({ error: priced.couponError }, 400)

  // Nothing to charge: a commission-only vertical with no flat plan covering it
  // (and, by type, no WhatsApp add-on chosen). Refuse before writing a payments
  // row so no half-finished order can exist.
  if (!priced.monthlyApplies && !(priced.pricingSource === 'type' && priced.total > 0)) {
    return json({
      error: 'commission_vertical',
      message: priced.commissionPercent > 0
        ? `This listing is on the ${priced.commissionPercent}% commission plan — no upfront payment is taken.`
        : 'This listing has no monthly fee, so there is nothing to pay upfront.',
      commissionPercent: priced.commissionPercent,
    }, 400)
  }

  if (priced.pricingSource === 'plan' ? priced.monthlyTotal <= 0 : priced.tax.grandTotal <= 0) {
    return json({ error: priced.pricingSource === 'type'
      ? 'Nothing to pay for this choice — a 100% coupon with no add-on needs no payment.'
      : 'selected pincodes have no billable price' }, 400)
  }

  const months = priced.months
  // GST is charged on top unless the plan is quoted inclusive; either way
  // tax.grandTotal is the figure to take. Paise, because Razorpay works in paise
  // and rupee floats would drift a paisa from the invoice.
  const chargeable = priced.tax.grandTotal
  const amountPaise = Math.round(chargeable * 100)

  // The term this payment buys. A renewal continues from the existing term_end
  // rather than from today, so paying late costs no extra days and paying early
  // loses none.
  const today = new Date()
  let termStart = today
  if (businessId) {
    const { data: doc } = await supabase
      .from('businesses').select('term_end').eq('id', businessId).maybeSingle()
    const existingEnd = (doc as { term_end?: string } | null)?.term_end
    if (existingEnd) {
      const end = new Date(`${existingEnd}T00:00:00Z`)
      if (end.getTime() > today.getTime()) termStart = end
    }
  }
  let termEnd = addMonths(termStart, months)
  // 8 Dec 2026 (0349): the free first month counts inside the yearly price. A
  // business that pays yearly during its free month (or within 7 days after it)
  // gets a term ending 12 months after the free month began, for the same price.
  if (businessId && months === 12) {
    const { data: yearlyEnd } = await supabase.rpc('sehat_trial_yearly_end', {
      p_business: businessId, p_months: months, p_term_start: isoDate(termStart),
    })
    if (typeof yearlyEnd === 'string' && yearlyEnd) termEnd = new Date(`${yearlyEnd}T00:00:00Z`)
  }

  // Record a pending payment first, so every order is traceable even if the
  // browser never returns from Checkout. The plan is stamped here so the charge
  // can be reconciled after prices change.
  const { data: pay, error: pErr } = await supabase
    .from('payments')
    .insert({
      business_id: businessId,
      // amount is the grand total actually taken, so anything reading it sees
      // real money. The pre-tax figure lives in taxable_value.
      amount: chargeable,
      type: 'listing',
      status: 'pending',
      pin_codes: priced.pincodes,
      period_months: months,
      pricing_plan_code: priced.planCode,
      pricing_mode: priced.mode,
      monthly_price: priced.monthlyTotal,
      // What this payment bought. Read back by fulfilment to raise the flags,
      // and by the invoice so a document raised today still says what was sold
      // today even after the business changes its modules.
      modules: priced.modules.map(m => m.code),
      term_start: isoDate(termStart),
      term_end: isoDate(termEnd),
      taxable_value: priced.tax.taxableValue,
      gst_rate: priced.tax.applied ? priced.tax.rate : 0,
      cgst_amount: priced.tax.cgst,
      sgst_amount: priced.tax.sgst,
      igst_amount: priced.tax.igst,
      tax_total: priced.tax.taxTotal,
      place_of_supply: priced.tax.placeOfSupply,
      // 0117: what exactly was bought, for the invoice lines and fulfilment.
      subscription_amount: priced.subscriptionTotal,
      whatsapp_addon: priced.whatsappSelected,
      whatsapp_amount: priced.whatsappTotal,
      whatsapp_plan: priced.whatsappSelected ? priced.whatsappPlan : null,
      // 0273: the plan and add-ons this payment is for; fulfilment switches the modules to match.
      plan_addons: priced.plan ? priced.plan.addons : null,
      plan_tier: priced.plan ? priced.plan.tier : null,
      // 0178: the paid add-ons this term renews; fulfilment keeps them on.
      addon_codes: priced.addonCodes ?? [],
      coupon_code: priced.coupon?.code ?? null,
      coupon_discount: priced.coupon?.discount ?? 0,
      auto_renew: body.autoRenew === false ? false : true,
      line_items: priced.lineItems,
    })
    .select('id')
    .single()
  if (pErr) return json({ error: `payments insert: ${pErr.message}` }, 500)

  // Create the Razorpay order via their REST API (Basic auth = key:secret).
  const auth = btoa(`${keyId}:${keySecret}`)
  const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: amountPaise,
      currency: 'INR',
      receipt: pay.id,
      notes: {
        payment_row_id: pay.id,
        business_id: businessId ?? '',
        pincodes: priced.pincodes.join(','),
        plan: priced.planCode ?? '',
        months: String(months),
      },
    }),
  })
  const order = await rzpRes.json()
  if (!rzpRes.ok) {
    await supabase.from('payments').update({ status: 'failed' }).eq('id', pay.id)
    return json({ error: 'razorpay order failed', detail: order }, 502)
  }

  await supabase.from('payments').update({ razorpay_order_id: order.id }).eq('id', pay.id)

  // The choice made here is also what renews next time, unless changed on the
  // dashboard. Autopay is ticked unless they unticked it.
  await supabase.from('businesses').update({
    renewal_term_months: months,
    renewal_whatsapp: priced.whatsappSelected,
    ...(priced.whatsappSelected ? { renewal_whatsapp_plan: priced.whatsappPlan } : {}),
    auto_renew: body.autoRenew === false ? false : true,
  }).eq('id', businessId)

  // WhatsApp Pro chosen at signup: the number the clinic means to connect, so
  // whoever helps them set it up can see it. wa-connect overwrites it with
  // Meta's own once connected, so a connected number is never replaced here.
  const proNumber = String(body.whatsappProNumber ?? '').replace(/\D/g, '')
  if (priced.whatsappSelected && priced.whatsappPlan === 'pro' && /^[6-9]\d{9}$/.test(proNumber)) {
    const { data: wa } = await supabase.from('business_wa_accounts').select('own_status').eq('business_id', businessId).maybeSingle()
    if ((wa as { own_status?: string } | null)?.own_status !== 'connected') {
      await supabase.from('business_wa_accounts')
        .upsert({ business_id: businessId, whatsapp_number: `+91 ${proNumber}` }, { onConflict: 'business_id' })
    }
  }

  return json({
    orderId: order.id,
    amount: amountPaise,
    currency: 'INR',
    keyId,
    paymentRowId: pay.id,
    monthlyTotal: priced.monthlyTotal,
    periodMonths: months,
    total: priced.total,
    tax: priced.tax,
    planCode: priced.planCode,
    planLabel: priced.planLabel,
    termStart: isoDate(termStart),
    termEnd: isoDate(termEnd),
  })
})
