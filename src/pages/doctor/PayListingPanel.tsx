import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import {
  computePrice, createRazorpayOrder, verifyRazorpayPayment, loadRazorpayCheckout, PriceResult,
} from '../../lib/businessApi'
import { usePublicAreas } from '../../hooks/useServiceAreas'
import { isValidGstin, GST_STATE_NAMES } from '../../hooks/useTaxSettings'
import { BIZ } from '../business/shared'
import { MyTrial, TRIAL_VERTICALS, myTrial, requestTrial } from '../../lib/trialApi'
import { Business } from '../../types'

// Plan & billing, on the dashboard (0117). The same pricing and payment as the
// signup wizard — compute-price quotes, razorpay-order prices and charges,
// razorpay-verify activates — called with the owner's session, so an owner or
// manager can pay, renew or change plan at any time. Prices are admin's alone:
// this screen only chooses between them.
//
// Opens on the choice already made — at signup, the last payment, or a saved
// renewal preference — so a business that registered and paid later finds its
// plan set.

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

/** dd/mm/yyyy — the format a clinic reads its dates in. */
const dmy = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' })
const TERM_NAME: Record<number, string> = { 1: 'Monthly', 3: 'Quarterly', 6: 'Half-yearly', 12: 'Yearly' }

type Biz = Business & {
  term_start?: string | null
  term_end?: string | null
  auto_renew?: boolean | null
  renewal_term_months?: number | null
  renewal_whatsapp?: boolean | null
  renewal_whatsapp_plan?: 'basic' | 'pro' | null
  months_paid?: number | null
}

export default function PayListingPanel({ business, canPay, onPaid, withWhatsApp }: {
  /** Opens with WhatsApp ticked: the owner came here to switch it on. */
  withWhatsApp?: boolean
  business: Business
  /** The owner (0181). Others are told to ask them — the server refuses them anyway. */
  canPay: boolean
  onPaid: () => void
}) {
  const b = business as Biz
  const { areas } = usePublicAreas()
  const initialMonths = [1, 6, 12].includes(Number(b.renewal_term_months)) ? Number(b.renewal_term_months)
    : [1, 6, 12].includes(Number(b.months_paid)) ? Number(b.months_paid) : 1
  const [months, setMonths] = useState(initialMonths)
  // Ticked unless they chose to leave it out (0119): null = never chose.
  const [whatsapp, setWhatsapp] = useState(withWhatsApp || b.renewal_whatsapp !== false)
  // 0262: Basic or Pro.
  const [waPlan, setWaPlan] = useState<'basic' | 'pro'>(b.renewal_whatsapp_plan === 'pro' ? 'pro' : 'basic')
  const waFee = (t?: { whatsapp_price?: number; whatsapp_pro_price?: number }) =>
    (waPlan === 'pro' ? t?.whatsapp_pro_price : t?.whatsapp_price) ?? 0
  // 0259: the free messages that come with the add-on, from the one settings row.
  const [freePerMonth, setFreePerMonth] = useState<number | null>(null)
  useEffect(() => {
    supabase.from('whatsapp_marketing_settings').select('free_messages_per_month').eq('id', true).maybeSingle()
      .then(({ data }) => setFreePerMonth((data as { free_messages_per_month?: number } | null)?.free_messages_per_month ?? null))
  }, [])
  const [autoRenew, setAutoRenew] = useState(b.auto_renew !== false)
  const [couponInput, setCouponInput] = useState('')
  const [couponCode, setCouponCode] = useState('')
  const [gstin, setGstin] = useState((b.gstin as string | undefined) ?? '')
  const [price, setPrice] = useState<PriceResult | null>(null)
  const [pricing, setPricing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const req = useRef(0)

  // Every service area, as at signup: coverage is automatic.
  const pins = b.pin_codes?.length ? b.pin_codes : areas.map(a => a.pin_code)
  const modules = [
    ...((b as unknown as { opd_module?: boolean }).opd_module ? ['opd'] : []),
    ...((b as unknown as { ipd_module?: boolean }).ipd_module ? ['ipd'] : []),
  ]

  useEffect(() => {
    if (!pins.length) return
    const id = ++req.current
    setPricing(true)
    computePrice(pins, b.id, null, months, null, modules, { whatsapp, whatsappPlan: waPlan, couponCode: couponCode || undefined })
      .then(p => { if (id === req.current) { setPrice(p); setError('') } })
      .catch(e => { if (id === req.current) setError((e as Error).message) })
      .finally(() => { if (id === req.current) setPricing(false) })
  }, [pins.join(','), b.id, months, whatsapp, waPlan, couponCode, modules.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  const g = gstin.trim().toUpperCase()
  const gstState = !g ? 'empty' : g.length < 15 ? 'partial' : isValidGstin(g) ? 'ok' : 'bad'
  const due = price?.tax.grandTotal ?? 0
  const active = b.status === 'active'
  // term_end is the first day NOT covered (razorpay-order: start + months),
  // so the plan is active until the day before, and the next payment is due on it.
  const termEnd = b.term_end ? new Date(`${String(b.term_end).slice(0, 10)}T00:00:00+05:30`) : null
  const termStart = b.term_start ? new Date(`${String(b.term_start).slice(0, 10)}T00:00:00+05:30`) : null
  const lastDay = termEnd ? new Date(termEnd.getTime() - 86_400_000) : null
  const daysLeft = termEnd ? Math.ceil((termEnd.getTime() - Date.now()) / 86_400_000) : null
  // 0345: the free month — running, it is not "paid up": payment stays open.
  const [trial, setTrial] = useState<MyTrial | null>(null)
  const [trialAddons, setTrialAddons] = useState<string[]>([])
  const loadTrial = () => { myTrial(b.id).then(setTrial, () => setTrial(null)) }
  useEffect(loadTrial, [b.id])
  const inTrial = trial?.status === 'approved' && active && daysLeft !== null && daysLeft > 0
  const paidUp = active && daysLeft !== null && daysLeft > 0 && !inTrial
  // Paid during the free month: the paid term has not begun yet.
  // 8 Dec 2026: a yearly payment during the free month shares the year with it — the year ends 12 months after the free month began.
  const yearEnd = inTrial && months === 12 && trial?.starts_on ? (() => { const d = new Date(`${trial.starts_on}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 12); return d })() : null
  const freeStill = trial?.status === 'paid' && !!termStart && termStart.getTime() > Date.now()
  const askTrial = async () => {
    setBusy(true); setError(''); setMsg('')
    try { await requestTrial(b.id, trialAddons); loadTrial() } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  const addonChoices: [string, string][] = ['clinic', 'hospital'].includes(b.vertical ?? '')
    ? [['ipd', 'IPD (with pharmacy)'], ['pathology', 'Pathology lab'], ['diagnostics', 'Diagnostics'], ['pharmacy', 'Pharmacy']]
    : []
  // 26 Oct 2026: paid up, the plan choices stay closed until asked for.
  const [changing, setChanging] = useState(false)
  const terms = price?.terms ?? []

  const saveChoice = async () => {
    setBusy(true); setError(''); setMsg('')
    const { error: e } = await supabase.rpc('sehat_set_renewal_preference', {
      p_business: b.id, p_months: months, p_whatsapp: whatsapp, p_auto_renew: autoRenew,
    })
    const e2 = !e && whatsapp ? (await supabase.rpc('sehat_set_renewal_whatsapp_plan', { p_business: b.id, p_plan: waPlan })).error : null
    setBusy(false)
    if (e || e2) setError((e ?? e2)!.message)
    else setMsg(`Saved. Your next renewal will be ${months === 1 ? '1 month' : `${months} months`}${whatsapp ? ` with WhatsApp ${waPlan === 'pro' ? 'Pro' : 'Basic'}` : ''}${autoRenew ? ', renewed automatically' : ''}.`)
  }

  const pay = async () => {
    setError(''); setMsg('')
    if (gstState === 'bad' || gstState === 'partial') {
      setError('Please correct your GST number, or clear the field if you are not registered.'); return
    }
    if (couponCode && price?.couponError) { setError(`${price.couponError} Remove the coupon to continue.`); return }
    setBusy(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session) throw new Error('Please sign in again.')
      const order = await createRazorpayOrder(pins, b.id, months, modules, {
        ...(gstState === 'ok' ? { gstin: g, billingAddress: b.address || undefined } : {}),
        whatsapp, whatsappPlan: waPlan, couponCode: couponCode || undefined, autoRenew,
      }, session.access_token)
      await loadRazorpayCheckout()
      const Razorpay = (window as unknown as { Razorpay: new (o: unknown) => { open: () => void } }).Razorpay
      new Razorpay({
        key: order.keyId, amount: order.amount, currency: order.currency, order_id: order.orderId,
        name: 'Sehatsandhi Business', description: `${b.name} · ${months === 1 ? '1 month' : `${months} months`}`,
        prefill: { name: b.name, email: b.email || undefined },
        theme: { color: BIZ.green },
        remember_customer: false,
        modal: { ondismiss: () => setBusy(false) },
        handler: async (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          const v = await verifyRazorpayPayment({
            orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id,
            signature: r.razorpay_signature, paymentRowId: order.paymentRowId,
          })
          setBusy(false)
          if (v.ok) onPaid()
          else setError('Payment could not be verified. If money was deducted, our team will reconcile it.')
        },
      }).open()
    } catch (e) {
      setError(`Payment failed to start: ${(e as Error).message}`)
      setBusy(false)
    }
  }

  return (
    <div className="card shadow-sm max-w-2xl space-y-4">
      <div>
        <h3 className="font-bold text-navy-700">Plan &amp; billing</h3>
        {paidUp && termEnd && lastDay ? (
          <div className="mt-2 grid sm:grid-cols-3 gap-2 text-sm">
            <div className="bg-teal-50 rounded-lg px-3 py-2">
              <div className="text-xs text-gray-500">Current plan</div>
              <div className="font-bold text-navy-700">{TERM_NAME[Number(b.months_paid)] ?? `${b.months_paid} months`}{b.renewal_whatsapp ? ' + WhatsApp' : ''}</div>
            </div>
            <div className="bg-teal-50 rounded-lg px-3 py-2">
              <div className="text-xs text-gray-500">{freeStill ? 'Paid ✓ — starts after your free days' : 'Active'}</div>
              <div className="font-bold text-navy-700">{termStart ? dmy(termStart) : '—'} to {dmy(lastDay)}</div>
            </div>
            <div className="bg-teal-50 rounded-lg px-3 py-2">
              <div className="text-xs text-gray-500">Next payment due</div>
              <div className="font-bold text-navy-700">{dmy(termEnd)}</div>
              <div className="text-xs text-gray-500">{daysLeft} day{daysLeft === 1 ? '' : 's'} left · autopay {b.auto_renew === false ? 'off' : 'on'}</div>
            </div>
          </div>
        ) : (
          <p className="text-sm text-gray-500 mt-1">
            {inTrial && termEnd
              ? <>Your free month runs until <b>{dmy(lastDay ?? termEnd)}</b> ({daysLeft} day{daysLeft === 1 ? '' : 's'} left). Pay any time. Monthly: the paid plan starts after it, so no free days are lost. Yearly (12 months for the price of 9): your year includes the free month and ends 12 months after it began. WhatsApp works only on a paid plan; it starts the moment you pay.</>
              : active && termEnd
              ? <>Your plan ended on <b>{dmy(lastDay ?? termEnd)}</b>. Renew to keep your listing and dashboard open.</>
              : active ? 'Your listing is active.'
              : 'Your listing goes live, and the dashboard opens fully, as soon as the payment goes through.'}
            {' '}Autopay is <b>{b.auto_renew === false ? 'off' : 'on'}</b>{b.renewal_whatsapp ? ' · WhatsApp included' : ''}.
          </p>
        )}
      </div>

      {trial?.status === 'requested' && (
        <p className="text-sm bg-teal-50 border border-teal-200 text-teal-800 rounded-lg px-3 py-2">
          Your free month is waiting for our approval. It starts on the day we approve it. You can also pay now.
        </p>
      )}
      {trial?.status === 'ended' && !active && (
        <p className="text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
          Your free month has ended. Everything you entered is kept; pay below to open it again.
        </p>
      )}
      {canPay && trial?.can_ask && TRIAL_VERTICALS.includes(b.vertical ?? '') && (
        <div className="bg-teal-50 border border-teal-200 rounded-lg px-4 py-3 text-sm space-y-2">
          <p className="font-bold text-navy-700">First month free ({trial.days} days)</p>
          <p className="text-gray-600">Starts when we approve it. WhatsApp and the social media add-on are not included.</p>
          {addonChoices.length > 0 && (
            <div className="flex gap-3 flex-wrap">
              {addonChoices.map(([code, label]) => (
                <label key={code} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={trialAddons.includes(code)}
                    onChange={() => setTrialAddons(a => a.includes(code) ? a.filter(x => x !== code) : [...a, code])} />
                  {label}
                </label>
              ))}
            </div>
          )}
          <button onClick={askTrial} disabled={busy} className="btn-teal disabled:opacity-50">Ask for the free month</button>
        </div>
      )}

      {paidUp && termEnd && !changing && (
        <div className="flex items-center justify-between gap-3 flex-wrap text-sm text-gray-600">
          <span><b>Nothing is due now.</b></span>
          {canPay && <button onClick={() => setChanging(true)} className="text-teal-700 font-semibold hover:underline">Change plan or renew early</button>}
        </div>
      )}
      {paidUp && termEnd && changing && (
        <p className="text-sm text-gray-600">
          A renewal starts on {dmy(termEnd)}, after your current plan, so no days are lost.{' '}
          <button onClick={() => setChanging(false)} className="text-teal-700 font-semibold hover:underline">Close</button>
        </p>
      )}

      {paidUp && termEnd && !changing ? null : !canPay ? (
        <p className="text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
          Only the owner of {b.name} can pay or change the plan. Please ask them to log in.
        </p>
      ) : (
        <>
          {terms.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-gray-500 mb-2">Plan</p>
              <div className="grid sm:grid-cols-3 gap-2">
                {terms.map(t => (
                  <button key={t.months} onClick={() => setMonths(t.months)}
                    className={`text-sm px-3 py-2.5 rounded-lg border text-left ${months === t.months ? 'bg-teal-50 border-teal-500 text-teal-800' : 'bg-white border-gray-200 text-gray-700'}`}>
                    <div className="font-semibold">{t.label || `${t.months} months`}</div>
                    <div>{t.price > 0 ? inr(t.price) : 'No subscription'}{whatsapp && waFee(t) > 0 ? ` + WhatsApp ${waPlan === 'pro' ? 'Pro ' : ''}${inr(waFee(t))}` : ''}</div>
                    {t.savings_note && <div className="text-xs text-teal-700">{t.savings_note}</div>}
                  </button>
                ))}
              </div>
            </div>
          )}

          {price?.whatsappAvailable && (
            <div className="text-sm bg-gray-50 rounded-lg px-3 py-2.5 space-y-2">
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={whatsapp} onChange={e => setWhatsapp(e.target.checked)} className="mt-1" />
                <span><b>WhatsApp messaging</b> for this term</span>
              </label>
              {whatsapp && (
                <div className="grid sm:grid-cols-2 gap-2 ml-6">
                  <button type="button" onClick={() => setWaPlan('basic')}
                    className={`text-left rounded-lg border px-3 py-2 ${waPlan === 'basic' ? 'border-teal-500 bg-white' : 'border-gray-200 bg-white/60'}`}>
                    <div className="font-semibold">Basic — {inr(terms.find(t => t.months === months)?.whatsapp_price ?? 0)}</div>
                    <div className="text-xs text-gray-500">
                      Send prescriptions, bills and reports yourself from the Sehatsandhi number.
                      {freePerMonth ? <> {freePerMonth} free messages a month; after those, and for broadcasts, from your WhatsApp wallet.</> : <> Messages are paid from your WhatsApp wallet.</>}
                    </div>
                  </button>
                  <button type="button" onClick={() => setWaPlan('pro')}
                    className={`text-left rounded-lg border px-3 py-2 ${waPlan === 'pro' ? 'border-teal-500 bg-white' : 'border-gray-200 bg-white/60'}`}>
                    <div className="font-semibold">Pro — {inr(terms.find(t => t.months === months)?.whatsapp_pro_price ?? 0)}</div>
                    <div className="text-xs text-gray-500">
                      Your clinic’s own WhatsApp number and name. Sends by itself: welcome on registration, prescription and bill
                      after the visit, a thank-you with a rating request, and follow-up reminders. You pay Meta for messages directly.
                    </div>
                  </button>
                </div>
              )}
            </div>
          )}

          {(price?.subscriptionTotal ?? 0) > 0 && (
            <div>
              <p className="text-xs font-semibold text-gray-500 mb-1">Coupon code</p>
              <div className="flex gap-2">
                <input value={couponInput} onChange={e => setCouponInput(e.target.value.toUpperCase())} maxLength={40}
                  placeholder="e.g. DIWALI30" className="input-field text-sm flex-1" />
                {couponCode
                  ? <button onClick={() => { setCouponCode(''); setCouponInput('') }} className="btn-outline text-sm">Remove</button>
                  : <button onClick={() => setCouponCode(couponInput.trim())} disabled={!couponInput.trim()} className="btn-outline text-sm disabled:opacity-50">Apply</button>}
              </div>
              {couponCode && price?.coupon && <p className="text-sm text-teal-700 mt-1">{price.coupon.label}: − {inr(price.coupon.discount)}</p>}
              {couponCode && price?.couponError && <p className="text-sm text-red-600 mt-1">{price.couponError}</p>}
            </div>
          )}

          <label className="block text-xs font-semibold text-gray-500">GSTIN (optional)
            <input value={gstin} onChange={e => setGstin(e.target.value.toUpperCase())} maxLength={15}
              placeholder="22AAAAA0000A1Z5" className="input-field mt-1 text-sm font-mono" />
            {gstState === 'ok' && <span className="text-teal-700 font-normal">Registered in {GST_STATE_NAMES[g.slice(0, 2)] ?? g.slice(0, 2)}</span>}
            {gstState === 'bad' && <span className="text-red-600 font-normal">That does not look like a valid GSTIN.</span>}
          </label>

          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={autoRenew} onChange={e => setAutoRenew(e.target.checked)} className="mt-1" />
            <span><b>Renew automatically</b> — {autoRenew
              ? 'we renew on this plan when the term ends and tell you before we charge.'
              : 'we will not charge you again; we remind you 15 days before the plan ends.'}</span>
          </label>

          <div className="bg-gray-50 rounded-lg px-4 py-3 text-sm space-y-1">
            {pricing || !price ? <p className="text-gray-400">Working out the price…</p> : <>
              {(price.lineItems ?? []).map(li => (
                <div key={li.label} className={`flex justify-between gap-3 ${li.amount < 0 ? 'text-teal-700' : ''}`}>
                  <span>{li.label}</span><span>{li.amount < 0 ? `− ${inr(-li.amount)}` : inr(li.amount)}</span>
                </div>
              ))}
              {price.tax.applied && due > 0 && (price.tax.igst > 0
                ? <div className="flex justify-between text-gray-500"><span>IGST {price.tax.rate}%</span><span>{inr(price.tax.igst)}</span></div>
                : <div className="flex justify-between text-gray-500"><span>CGST + SGST {price.tax.rate}%</span><span>{inr(price.tax.cgst + price.tax.sgst)}</span></div>)}
              <div className="flex justify-between font-bold text-navy-700 pt-1 border-t border-gray-200"><span>{inTrial && yearEnd ? `Due now (your year runs to ${dmy(yearEnd)})` : inTrial && termEnd ? `Due now (plan from ${dmy(termEnd)})` : paidUp && termEnd ? `Renewal from ${dmy(termEnd)}` : 'Due now'}</span><span>{inr(due)}</span></div>
              {price.commissionPercent > 0 && <p className="text-xs text-gray-500">Free during the launch offer. Later, a {price.commissionPercent}% commission will apply only to business that comes to you through Sehatsandhi.</p>}
            </>}
          </div>

          <div className="flex gap-2 flex-wrap">
            <button onClick={pay} disabled={busy || pricing || due <= 0} className="btn-teal disabled:opacity-50">
              {busy ? 'Opening payment…' : `${paidUp ? 'Renew early —' : active && !inTrial ? 'Renew' : 'Pay'} ${inr(due)} with Razorpay`}
            </button>
            {active && (
              <button onClick={saveChoice} disabled={busy} className="btn-outline disabled:opacity-50">Save for next renewal</button>
            )}
          </div>
        </>
      )}
      {msg && <p className="text-sm text-teal-700">{msg}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  )
}
