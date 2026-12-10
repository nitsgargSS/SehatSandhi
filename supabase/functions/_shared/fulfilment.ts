// What happens once money has actually arrived — the single implementation.
//
// Two things can tell us a payment succeeded: the browser returning from
// Checkout (razorpay-verify) and Razorpay calling us server-to-server
// (razorpay-webhook). They must do identical work, because which one arrives
// first is a matter of whether a phone stayed awake. Writing it twice is how the
// two would drift, and the half that drifts is the half nobody watches.
//
// EVERYTHING HERE IS IDEMPOTENT
// Both paths normally fire for the same payment. Marking paid twice is a no-op,
// the listing lock is the same values written again, and sehat_issue_invoice is
// idempotent on payment_id and returns the existing invoice. So a double
// delivery costs one redundant write, never a second invoice or a second charge.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { ADMIN_EMAIL, esc, layout, sendEmail } from './email.ts'

// 0343: replies to partner emails go to the partner inbox (partner_contact_email).
const PARTNER_REPLY_TO = Deno.env.get('PARTNER_REPLY_TO') ?? 'partners@sehatsandhi.com'

export interface FulfilResult {
  ok: boolean
  alreadyPaid: boolean
  businessId: string | null
  invoiceNumber: string | null
  invoiceToken: string | null
  invoiceError: string | null
  /** Set for a wallet top-up (0116): the balance after crediting it. */
  walletBalancePaise?: number | null
  error?: string
}

/**
 * Mark the payment paid, lock what was sold onto the listing, issue the tax
 * invoice and send it.
 *
 * Identify the payment by `paymentRowId` where the caller has it, otherwise by
 * the Razorpay order id stored when the order was created.
 */
export async function fulfilPayment(
  supabase: SupabaseClient,
  args: { orderId: string; paymentId: string; paymentRowId?: string | null },
): Promise<FulfilResult> {
  const { orderId, paymentId, paymentRowId } = args

  const { data: existing } = await supabase
    .from('payments')
    .select('id, razorpay_order_id, type, status, amount, addon_codes, addon_practitioner_id, business_id, pricing_plan_code, pricing_mode, monthly_price, period_months, term_start, term_end, modules, subscription_amount, whatsapp_addon, whatsapp_plan, plan_tier')
    .eq(paymentRowId ? 'id' : 'razorpay_order_id', paymentRowId ?? orderId)
    .maybeSingle()

  if (!existing) {
    return {
      ok: false, alreadyPaid: false, businessId: null,
      invoiceNumber: null, invoiceToken: null, invoiceError: null,
      error: `no payment row for order ${orderId}`,
    }
  }

  // SECURITY (audit C1): the signature the caller proved covers THIS order and payment only.
  // A payment row picked by id must be the row that order was created for, or a ₹100 payment
  // could fulfil any other row (a ₹50,000 top-up, a 12-month plan).
  if ((existing as { razorpay_order_id?: string | null }).razorpay_order_id !== orderId) {
    return {
      ok: false, alreadyPaid: false, businessId: null,
      invoiceNumber: null, invoiceToken: null, invoiceError: null,
      error: `payment row does not belong to order ${orderId}`,
    }
  }

  const pay = existing as {
    id: string; type: string; status: string; amount: number | string | null; business_id: string | null
    pricing_plan_code: string | null; pricing_mode: string | null
    monthly_price: number | string | null; period_months: number | null
    term_start: string | null; term_end: string | null; modules: string[] | null
    subscription_amount: number | string | null; whatsapp_addon: boolean | null
    /** 0262: 'basic' or 'pro'; null on payments from before Pro. */
    whatsapp_plan?: 'basic' | 'pro' | null
    /** 0272: the plan tier; 'marketing' is the plan without OPD (0309). */
    plan_tier?: string | null
    addon_practitioner_id?: string | null
  }
  const alreadyPaid = pay.status === 'paid'

  const { error: uErr } = await supabase.from('payments')
    .update({ status: 'paid', razorpay_payment_id: paymentId })
    .eq('id', pay.id)
  if (uErr) {
    return {
      ok: false, alreadyPaid, businessId: pay.business_id,
      invoiceNumber: null, invoiceToken: null, invoiceError: null, error: uErr.message,
    }
  }

  // 0333: a Care Partner's certification fee. No listing: issue the Partner ID,
  // its money-system row and the fee invoice (sehat_care_fee_paid is idempotent),
  // send the receipt once, and stop.
  if (pay.type === 'partner_fee') {
    const { data: done, error: fErr } = await supabase.rpc('sehat_care_fee_paid', { p_payment: pay.id })
    const r = done as { partner_code?: string; already?: boolean; renewed?: boolean; valid_until?: string; invoice_number?: string; invoice_token?: string; email?: string | null; name?: string } | null
    if (!fErr && r && !r.already && r.renewed && r.email) {
      // 0337: a yearly renewal — same Partner ID, 12 more months.
      const site = (Deno.env.get('SITE_URL') ?? 'https://www.sehatsandhi.com').replace(/\/$/, '')
      const until = r.valid_until ? new Date(r.valid_until).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
      await sendEmail({
        to: r.email, toName: r.name, subject: `Your Sehatsandhi Partner ID ${r.partner_code} is renewed`,
        replyTo: PARTNER_REPLY_TO, replyToName: 'Sehatsandhi Partners',
        html: layout('Partner ID renewed', `<p>Namaste ${esc(r.name ?? '')},</p>
<p>Thank you. Your Partner ID <b>${esc(r.partner_code ?? '')}</b> is renewed and now valid until <b>${esc(until)}</b>.</p>
${r.invoice_token ? `<p>Your tax invoice ${esc(r.invoice_number ?? '')}: <a href="${site}/invoice/${r.invoice_token}">${site}/invoice/${r.invoice_token}</a></p>` : ''}
<p>धन्यवाद। आपका Partner ID <b>${esc(r.partner_code ?? '')}</b> रिन्यू हो गया है और अब <b>${esc(until)}</b> तक मान्य है।</p>`),
      }).catch(() => undefined)
    } else if (!fErr && r && !r.already && r.email) {
      const site = (Deno.env.get('SITE_URL') ?? 'https://www.sehatsandhi.com').replace(/\/$/, '')
      await sendEmail({
        to: r.email, toName: r.name, subject: `Your Sehatsandhi Partner ID ${r.partner_code}`,
        replyTo: PARTNER_REPLY_TO, replyToName: 'Sehatsandhi Partners',
        html: layout('Welcome, Care Partner', `<p>Namaste ${esc(r.name ?? '')},</p>
<p>Your certification fee is received. Your Partner ID is <b>${esc(r.partner_code ?? '')}</b>.</p>
<p>Next: read and accept the Partner Agreement to activate it: <a href="${site}/partner/agreement">${site}/partner/agreement</a></p>
${r.invoice_token ? `<p>Your tax invoice ${esc(r.invoice_number ?? '')}: <a href="${site}/invoice/${r.invoice_token}">${site}/invoice/${r.invoice_token}</a></p>` : ''}
<p>आपकी सर्टिफ़िकेशन फ़ीस मिल गई है। आपका Partner ID <b>${esc(r.partner_code ?? '')}</b> है। इसे चालू करने के लिए पार्टनर एग्रीमेंट पढ़कर स्वीकार करें।</p>`),
      }).catch(() => undefined)
    }
    return {
      ok: !fErr, alreadyPaid, businessId: null,
      invoiceNumber: r?.invoice_number ?? null, invoiceToken: r?.invoice_token ?? null, invoiceError: null,
      ...(fErr ? { error: `partner fee: ${fErr.message}` } : {}),
    }
  }

  // A wallet top-up buys credit, not a listing: no plan lock, no listing
  // invoice. Credit it — once, however many times this runs — and stop.
  if (pay.type === 'wallet_topup') {
    const { data: credit, error: cErr } = await supabase
      .rpc('sehat_wallet_credit_topup', { p_payment_id: pay.id })
    return {
      ok: !cErr, alreadyPaid, businessId: pay.business_id,
      invoiceNumber: null, invoiceToken: null, invoiceError: null,
      walletBalancePaise: (credit as { balance_paise?: number } | null)?.balance_paise ?? null,
      ...(cErr ? { error: `wallet credit: ${cErr.message}` } : {}),
    }
  }

  // Lock in what was sold. This is why a later plan toggle is safe: the plan,
  // price, mode and term are copied onto the listing, so re-pricing the platform
  // never re-prices a business mid-term. At term_end they are quoted whatever is
  // active then — see subscription_renewals_due.
  // A payment that bought only the WhatsApp add-on (0117: a commission-only
  // pharmacy, say) must not switch the listing on past admin review, nor
  // overwrite its plan. Legacy payments carry no subscription_amount: listing.
  // 0309: the marketing plan is a ₹0 subscription — WhatsApp Pro and/or social
  // are what it pays — and it is still a listing bought.
  const boughtListing = pay.subscription_amount == null || Number(pay.subscription_amount) > 0 || pay.plan_tier === 'marketing'
  // 0309: a mid-term move from the marketing plan to the OPD plan (Plan →
  // Add the clinic software) buys no listing but changes the plan — set it
  // before the add-ons are applied, which switch OPD by it.
  if (pay.business_id && !boughtListing && pay.plan_tier && pay.plan_tier !== 'marketing') {
    const { error: kErr } = await supabase.from('businesses').update({ plan_kind: 'software' }).eq('id', pay.business_id)
    if (kErr) console.error(`fulfilment: plan of ${pay.business_id} not moved to software: ${kErr.message}`)
  }
  if (pay.business_id && boughtListing) {
    const bought = pay.modules ?? []

    // deno-lint-ignore no-explicit-any
    const patch: Record<string, any> = {
      status: 'active',
      pricing_plan_code: pay.pricing_plan_code,
      // Whole rupees: this column is integer (views depend on it) while
      // payments.monthly_price carries paise since 0175.
      locked_monthly_price: pay.monthly_price == null ? null : Math.round(Number(pay.monthly_price)),
      locked_mode: pay.pricing_mode,
      months_paid: pay.period_months,
      term_start: pay.term_start,
      term_end: pay.term_end,
      locked_at: new Date().toISOString(),
    }
    // 0309: which plan this term is — before the add-ons are applied below,
    // which switch OPD by it.
    if (pay.plan_tier) patch.plan_kind = pay.plan_tier === 'marketing' ? 'marketing' : 'software'

    // Raised, never lowered. A business that adds IPD mid-term pays for IPD
    // alone, and that payment must not read as "OPD was not bought" and switch
    // off a system somebody is seeing patients with. Losing a module is
    // governed by term_end, which lapses everything together, or by an admin
    // acting deliberately.
    if (bought.includes('opd')) patch.opd_module = true
    if (bought.includes('ipd')) patch.ipd_module = true

    // Checked: a failed write here leaves a paid listing sitting in Pending,
    // which is exactly what payment is meant to skip.
    const { error: bErr } = await supabase.from('businesses').update(patch).eq('id', pay.business_id)
    if (bErr) console.error(`fulfilment: listing ${pay.business_id} not activated: ${bErr.message}`)
  }

  // After the payment is marked paid and the listing activated, deliberately: if
  // invoicing fails we must not leave a real payment looking unverified. The
  // issuer is idempotent, so this can be retried — including by the other path.
  let invoice: { invoice_number?: string; public_token?: string } | null = null
  let invoiceError: string | null = null
  try {
    const { data: inv, error: iErr } = await supabase
      .rpc('sehat_issue_invoice', { p_payment_id: pay.id })
    if (iErr) invoiceError = iErr.message
    else invoice = inv as { invoice_number?: string; public_token?: string }
  } catch (e) {
    invoiceError = String((e as Error).message ?? e)
  }

  // 0178: in-clinic test add-ons this payment bought — switched on and renewed.
  // A no-op for a payment that bought none. Idempotent.
  await supabase.rpc('sehat_grant_paid_addons', { p_payment_id: pay.id }).then(() => undefined, () => undefined)

  // 0140: a doctor added mid-term goes live once their pro-rata fee is paid.
  if (pay.addon_practitioner_id && pay.business_id) {
    await supabase.rpc('sehat_release_paid_doctor', { p_business: pay.business_id, p_practitioner: pay.addon_practitioner_id })
  }

  // 0273: the add-ons this payment bought — on now; anything left out goes when its term starts.
  await supabase.rpc('sehat_fulfil_plan_addons', { p_payment: pay.id }).then(() => undefined, () => undefined)

  // 0117: count the coupon once, and switch the WhatsApp add-on on for the term.
  // Both idempotent, so the second of verify/webhook changes nothing.
  await supabase.rpc('sehat_redeem_coupon', { p_payment_id: pay.id })
  // 0335: a Care Partner's reward on this payment (12-month terms of a business
  // credited to a Care Partner). Idempotent on the payment; never fails a payment,
  // and a database without the Partner Program simply has no such function.
  await supabase.rpc('sehat_care_reward_for_payment', { p_payment: pay.id }).then(() => undefined, () => undefined)
  if (pay.whatsapp_addon && pay.business_id) {
    const { data: acct } = await supabase.from('business_wa_accounts')
      .select('subscription_started_at, onboarding_fee_paid_at').eq('business_id', pay.business_id).maybeSingle()
    const now = new Date().toISOString()
    await supabase.from('business_wa_accounts').upsert({
      business_id: pay.business_id,
      subscription_status: 'active',
      past_due_since: null,
      next_billing_date: pay.term_end,
      subscription_started_at: (acct as { subscription_started_at?: string } | null)?.subscription_started_at ?? now,
      onboarding_fee_paid_at: (acct as { onboarding_fee_paid_at?: string } | null)?.onboarding_fee_paid_at ?? now,
      // 0262: the plan paid for. A payment from before Pro leaves it as it is.
      ...(pay.whatsapp_plan ? { plan: pay.whatsapp_plan } : {}),
    }, { onConflict: 'business_id' })
    // WhatsApp added mid-term (whatsapp-addon-order) renews with the plan from
    // now on. A plan payment already set this when its order was created.
    if (!boughtListing) {
      await supabase.from('businesses').update({
        renewal_whatsapp: true, ...(pay.whatsapp_plan ? { renewal_whatsapp_plan: pay.whatsapp_plan } : {}),
      }).eq('id', pay.business_id)
    }
  }

  // Best-effort delivery. A WhatsApp or email failure must never fail the
  // payment: the business can always download the invoice from their dashboard.
  // Skipped when the payment was already fulfilled, so a webhook arriving after
  // the browser does not send the same invoice twice.
  if (invoice?.public_token && !alreadyPaid) {
    try {
      await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/invoice-send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
        },
        body: JSON.stringify({ token: invoice.public_token }),
      })
    } catch { /* logged on the invoice row by invoice-send */ }
  }

  // Tell admin money arrived — once, like the invoice send above. Best-effort.
  if (!alreadyPaid && pay.business_id) {
    try { await alertAdminPaid(supabase, pay, invoice?.invoice_number ?? null) } catch { /* never fails the payment */ }
  }

  return {
    ok: true,
    alreadyPaid,
    businessId: pay.business_id,
    invoiceNumber: invoice?.invoice_number ?? null,
    invoiceToken: invoice?.public_token ?? null,
    invoiceError,
  }
}

const PAY_KIND: Record<string, string> = {
  listing: 'Listing plan', wallet_topup: 'WhatsApp wallet top-up',
}
const ADDON_NAME: Record<string, string> = { pathology: 'Pathology add-on', radiology: 'Radiology add-on', cardiology: 'Heart tests & X-ray' }

/** What a payment bought, in words: a plan, or an add-on bought mid-term. */
function paidFor(pay: { type: string; period_months: number | null; whatsapp_addon: boolean | null
  addon_codes?: string[] | null; addon_practitioner_id?: string | null; subscription_amount?: number | string | null }): string {
  const addons = (pay.addon_codes ?? []).map(c => ADDON_NAME[c] ?? c)
  const midTerm = pay.subscription_amount != null && Number(pay.subscription_amount) === 0
  if (midTerm) {
    const bits = [...addons, ...(pay.addon_practitioner_id ? ['Extra doctor'] : []), ...(pay.whatsapp_addon ? ['WhatsApp'] : [])]
    return `${bits.join(' + ') || 'Add-on'} (rest of the current term)`
  }
  return `${PAY_KIND[pay.type] ?? pay.type}${pay.period_months && pay.type === 'listing' ? ` · ${pay.period_months} month(s)` : ''}${pay.whatsapp_addon ? ' + WhatsApp' : ''}${addons.length ? ` + ${addons.join(' + ')}` : ''}`
}

async function alertAdminPaid(
  supabase: SupabaseClient,
  pay: { id: string; type: string; amount: number | string | null; business_id: string | null; period_months: number | null; whatsapp_addon: boolean | null
         addon_codes?: string[] | null; addon_practitioner_id?: string | null; subscription_amount?: number | string | null },
  invoiceNumber: string | null,
) {
  const { data } = await supabase.from('businesses')
    .select('name, vertical, phone, email, own_city, own_district, status')
    .eq('id', pay.business_id).maybeSingle()
  const b = (data ?? {}) as { name?: string; vertical?: string; phone?: string; email?: string; own_city?: string; own_district?: string; status?: string }
  const name = b.name ?? 'A business'
  const amount = `₹${Number(pay.amount ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const rows: [string, string][] = [
    ['Business', name],
    ['Type', b.vertical ?? '—'],
    ['Place', [b.own_city, b.own_district].filter(Boolean).join(', ') || '—'],
    ['Phone', b.phone || '—'],
    ['Email', b.email || '—'],
    ['Paid for', paidFor(pay)],
    ['Amount (incl. GST)', amount],
    ['Invoice', invoiceNumber ?? 'not issued — check the payment in admin'],
    ['Listing status', b.status === 'active' ? 'Live' : (b.status ?? '—')],
  ]
  const html = layout(`Payment received: ${name}`, `
<table cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;border-collapse:collapse">
${rows.map(([k, v]) => `<tr><td style="padding:6px 10px 6px 0;color:#5b6b63;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;border-bottom:1px solid #eef2ef">${esc(v)}</td></tr>`).join('')}
</table>`)
  const text = [`Payment received: ${name}`, '', ...rows.map(([k, v]) => `${k}: ${v}`)].join('\n')
  const res = await sendEmail({ to: ADMIN_EMAIL, toName: 'Sehatsandhi Admin', subject: `Payment received ${amount}: ${name}${b.own_city ? `, ${b.own_city}` : ''}`, html, text })
  if (!res.ok) console.error(`fulfilment: admin payment email failed: ${res.error}`)
}
