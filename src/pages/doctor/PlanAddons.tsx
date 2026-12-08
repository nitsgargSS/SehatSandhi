import { useEffect, useState } from 'react'
import { BedDouble, Check, FlaskConical, Globe, Pill, ScanLine, Stethoscope } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { LabAddonQuote, loadRazorpayCheckout, planAddon, verifyRazorpayPayment } from '../../lib/businessApi'
import { shortDate } from '../../lib/format'
import { BIZ } from '../business/shared'

// 0272: the plan by doctors and its add-ons — shown once the plans are live
// (until then the Dashboard keeps the old Add-ons panel). One line for the
// plan, one per add-on. Adding one is paid for the rest of the term; "Don't
// renew" leaves it on until the term ends and drops it from the renewal.

const ICON: Record<string, JSX.Element> = {
  ipd: <BedDouble className="w-5 h-5 text-indigo-600" />,
  pathology: <FlaskConical className="w-5 h-5 text-purple-600" />,
  diagnostics: <ScanLine className="w-5 h-5 text-sky-600" />,
  pharmacy: <Pill className="w-5 h-5 text-teal-600" />,
  opd: <Stethoscope className="w-5 h-5 text-emerald-600" />,
  social: <Globe className="w-5 h-5 text-orange-600" />,
  connect: <Globe className="w-5 h-5 text-orange-600" />,
}
// 0278: which add-ons each kind of plan can take.
const OFFERED: Record<string, string[]> = {
  core: ['ipd', 'pathology', 'diagnostics', 'pharmacy', 'social'],
  // 0309: the marketing plan — social now; the software via "Add the clinic software".
  marketing: ['social'],
  lab_pathology: ['opd', 'pharmacy'],
  lab_diagnostic: ['pharmacy'],
  lab_both: ['pharmacy'],
}
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

interface Addon { code: string; label: string; description: string | null; monthly_price: number; logins_included: number; price_pkg?: number | null; logins_pkg?: number; pkg_only?: boolean }
/** 0348: a package row of the simple price list. */
interface Pkg { code: string; label: string; monthly_price: number; max_doctors: number; staff_included: number; includes: string[]; beds_included: number | null; sort_order: number }
interface Quote {
  live: boolean; family: string; tier_label: string; plans_from: string | null; doctors: number; doctors_included: number; staff: number; staff_included: number
  beds: number; addons: string[]; bundle_pct: number; monthly: number
  /** 0348: set on the simple price list. */
  model?: string; package?: string; beds_included?: number | null
  lines: { kind: string; code?: string; label: string; monthly: number; free?: boolean }[]
}

/**
 * Whether the plans by doctors are live, and whether they apply to this
 * business today (0279: an existing customer keeps its old plan until its
 * notice has run). null while loading.
 */
export function usePlansLive(businessId?: string | null): { live: boolean; now: boolean } | null {
  const [st, setSt] = useState<{ live: boolean; now: boolean } | null>(null)
  useEffect(() => {
    Promise.all([
      supabase.from('plan_settings').select('tiered_live').maybeSingle(),
      businessId ? supabase.rpc('sehat_plans_apply_now', { p_business: businessId }) : Promise.resolve({ data: true }),
    ]).then(([a, b]) => { const live = !!a.data?.tiered_live; setSt({ live, now: live && b.data !== false }) },
            () => setSt({ live: false, now: false }))
  }, [businessId])
  return st
}

export default function PlanAddons({ businessId, businessName, email, canChange, months, preview }: {
  businessId: string; businessName: string; email?: string; canChange: boolean; months: number
  /** 0279: an existing customer still on its old plan — show what it moves to, and when. */
  preview?: boolean
}) {
  const [quote, setQuote] = useState<Quote | null>(null)
  const [addons, setAddons] = useState<Addon[]>([])
  const [pkgs, setPkgs] = useState<Pkg[]>([])
  const [renewal, setRenewal] = useState<string[] | null>(null)
  const [offer, setOffer] = useState<LabAddonQuote | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')

  const load = async () => {
    const [q, a, b, pk] = await Promise.all([
      supabase.rpc('sehat_plan_quote', { p_business: businessId, p_months: 1 }),
      supabase.from('plan_addons').select('code, label, description, monthly_price, logins_included, price_pkg, logins_pkg, pkg_only').eq('is_enabled', true).order('sort_order'),
      supabase.from('businesses').select('renewal_plan_addons').eq('id', businessId).maybeSingle(),
      supabase.from('plan_tiers').select('code, label, monthly_price, max_doctors, staff_included, includes, beds_included, sort_order').eq('family', 'package').eq('is_enabled', true).order('sort_order'),
    ])
    if (q.error) { setErr(q.error.message); return }
    setQuote(q.data as Quote)
    setAddons((a.data ?? []) as Addon[])
    setPkgs((pk.data ?? []) as Pkg[])
    setRenewal((b.data?.renewal_plan_addons as string[] | null) ?? null)
  }
  useEffect(() => { load() }, [businessId]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!quote) return err ? <p className="text-sm text-red-600">{err}</p> : null
  const on = new Set(quote.addons)
  const renews = new Set(renewal ?? quote.addons)
  // 0348: the simple price list — a package, its extras, and the packages above it.
  const pkgMode = quote.model === 'packages'
  const curPkg = pkgs.find(p => p.code === quote.package)
  const curHasIpd = (curPkg?.includes ?? []).includes('ipd')
  const extraCode = (c: string) => c === 'connect' ? 'social' : c          // Patient Connect's website is the 'social' module
  const pkgExtras = !pkgMode || quote.family === 'marketing' ? [] : addons.filter(a => a.price_pkg != null && (
    a.code === 'connect' || (a.code === 'diagnostics' && curHasIpd) || (a.code === 'pharmacy' && !curHasIpd)))
  const higher = !pkgMode || quote.family === 'marketing' || !curPkg ? [] : pkgs.filter(p => p.sort_order > curPkg.sort_order)

  const token = async () => {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) throw new Error('Please sign in again.')
    return session.access_token
  }
  const clean = (e: unknown) => (e as Error).message.replace(/^plan-addon-order failed: /, '')

  const ask = async (code: string) => {
    setBusy(code); setErr('')
    try { setOffer(await planAddon(businessId, code, 'quote', await token())) } catch (e) { setErr(clean(e)) } finally { setBusy(null) }
  }

  const setRenews = async (code: string, keep: boolean) => {
    setErr('')
    code = extraCode(code)
    const next = [...renews].filter(c => c !== code).concat(keep ? [code] : [])
    const { error } = await supabase.rpc('sehat_set_renewal_plan_addons', { p_business: businessId, p_addons: next })
    if (error) setErr(error.message); else setRenewal(next)
  }

  const pay = async (q: LabAddonQuote) => {
    setBusy(q.code); setErr('')
    try {
      const order = await planAddon(businessId, q.code, 'order', await token())
      await loadRazorpayCheckout()
      const Razorpay = (window as unknown as { Razorpay: new (o: unknown) => { open: () => void } }).Razorpay
      new Razorpay({
        key: order.keyId, amount: order.amountPaise, currency: order.currency, order_id: order.orderId,
        name: 'Sehatsandhi Business', description: `${businessName} · ${q.label} until ${shortDate(q.termEnd)}`,
        prefill: { name: businessName, email }, theme: { color: BIZ.green }, remember_customer: false,
        modal: { ondismiss: () => setBusy(null) },
        handler: async (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          const v = await verifyRazorpayPayment({
            orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature, paymentRowId: order.paymentRowId,
          })
          setBusy(null)
          if (v.ok) window.location.reload()
          else setErr('Payment could not be verified. If money was deducted, our team will reconcile it.')
        },
      }).open()
    } catch (e) { setErr(`Payment failed to start: ${clean(e)}`); setBusy(null) }
  }

  const bedsLine = quote.lines.find(l => l.code === 'ipd')
  return (
    <div className="card shadow-sm space-y-3">
      <div>
        {preview ? <>
          <h3 className="font-bold text-navy-700">Your plan is changing{quote.plans_from ? ` on ${shortDate(quote.plans_from)}` : ' at your next renewal'}</h3>
          <p className="text-sm text-gray-600">
            Until then everything stays as it is, at what you pay now. From then: <b>{quote.tier_label} · {inr(quote.monthly)}/month + GST</b> for what you use today.
            Choose below what to keep at renewal.
          </p>
        </> : <h3 className="font-bold text-navy-700">Your plan — {quote.tier_label} · {inr(quote.monthly)}/month + GST</h3>}
        <p className="text-xs text-gray-500">
          {quote.doctors} doctor{quote.doctors === 1 ? '' : 's'}{quote.family === 'marketing' ? '' : ` (${quote.doctors_included} included)`} · {quote.staff} of {quote.staff_included} staff logins
          {pkgMode && quote.beds_included ? <> · {quote.beds} of {quote.beds_included} beds</> : null}
          {!pkgMode && quote.bundle_pct > 0 && <> · {Number(quote.bundle_pct)}% bundle discount on add-ons</>}
          {months > 1 && <> · billed {months === 12 ? 'yearly' : 'half-yearly'}</>}
        </p>
      </div>

      {quote.family === 'marketing' && !preview && (
        <div className="border border-emerald-100 bg-emerald-50/40 rounded-xl p-3 flex flex-wrap items-center gap-3 justify-between">
          <div className="flex items-start gap-3 min-w-0">
            {ICON.opd}
            <div className="min-w-0">
              <div className="font-semibold text-navy-700">Clinic software</div>
              <div className="text-xs text-gray-500">
                OPD queue, prescriptions, patient records and bills — the Clinic package. Move up to Clinic Plus or Hospital for IPD, pharmacy and a lab.
                Your listing, website and WhatsApp stay as they are.
              </div>
            </div>
          </div>
          {canChange && (
            <button disabled={!!busy} className="btn-teal text-xs py-2 px-4" onClick={() => ask('software')}>
              {busy === 'software' ? 'Working out…' : 'Add'}
            </button>
          )}
        </div>
      )}

      {(pkgMode ? pkgExtras : addons.filter(a => (OFFERED[quote.family] ?? []).includes(a.code))).map(a => {
        const isOn = on.has(extraCode(a.code))
        const free = !!quote.lines.find(l => l.code === a.code)?.free
        const line = a.code === 'ipd' ? bedsLine?.label.replace(/^IPD( \+ Pharmacy)? — /, '') : null
        // 0286: the pharmacy comes with IPD — no separate add-on while IPD is on.
        const withIpd = !pkgMode && a.code === 'pharmacy' && on.has('ipd')
        const price = pkgMode ? (a.price_pkg ?? 0) : a.monthly_price
        const logins = pkgMode ? (a.logins_pkg ?? 0) : a.logins_included
        return (
          <div key={a.code} className="border border-gray-100 rounded-xl p-3 flex flex-wrap items-center gap-3 justify-between">
            <div className="flex items-start gap-3 min-w-0">
              {ICON[a.code]}
              <div className="min-w-0">
                <div className="font-semibold text-navy-700">{a.label}</div>
                <div className="text-xs text-gray-500">
                  {inr(price)}/month{a.code === 'ipd' ? ' with 20 beds' : ''}{logins ? ` · ${logins} technician logins` : ''}
                  {isOn && line ? ` · ${line}` : ''}
                  {isOn && !renews.has(extraCode(a.code)) && !free ? ' · on until the term ends, not renewing' : ''}
                  {free ? ' · free for you' : ''}
                </div>
              </div>
            </div>
            {withIpd ? (
              <span className="text-xs text-teal-700 font-semibold inline-flex items-center gap-1"><Check className="w-4 h-4" /> Included with IPD</span>
            ) : canChange && (isOn && free ? (
              <span className="text-xs text-teal-700 font-semibold inline-flex items-center gap-1"><Check className="w-4 h-4" /> On · free</span>
            ) : isOn ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-teal-700 font-semibold inline-flex items-center gap-1"><Check className="w-4 h-4" /> On</span>
                {renews.has(extraCode(a.code))
                  ? <button className="text-xs text-gray-500 underline" onClick={() => {
                      if (window.confirm(`Stop renewing ${a.label}? It stays on until your term ends. Your records are kept.`)) setRenews(a.code, false)
                    }}>Don't renew</button>
                  : <button className="text-xs text-teal-700 underline" onClick={() => setRenews(a.code, true)}>Renew it</button>}
              </div>
            ) : preview ? (
              renews.has(extraCode(a.code))
                ? <button className="text-xs text-teal-700 underline" onClick={() => setRenews(a.code, false)}>In renewal ✓ — remove</button>
                : <button className="text-xs text-teal-700 underline" onClick={() => setRenews(a.code, true)}>Add at renewal</button>
            ) : (
              <button disabled={!!busy} className="btn-teal text-xs py-2 px-4" onClick={() => ask(a.code)}>
                {busy === a.code ? 'Working out…' : 'Add'}
              </button>
            ))}
          </div>
        )
      })}

      {higher.length > 0 && !preview && (
        <div className="space-y-2">
          <div className="text-xs font-bold text-gray-500 uppercase tracking-wide">Need more? Move up</div>
          {higher.map(p => (
            <div key={p.code} className="border border-gray-100 rounded-xl p-3 flex flex-wrap items-center gap-3 justify-between">
              <div className="min-w-0">
                <div className="font-semibold text-navy-700">{p.label} · {inr(p.monthly_price)}/month</div>
                <div className="text-xs text-gray-500">
                  Up to {p.max_doctors} doctors · {p.staff_included} staff logins
                  {(p.includes ?? []).includes('ipd') ? ` · IPD (${p.beds_included} beds), pharmacy and pathology lab included` : ''}
                </div>
              </div>
              {canChange && <button disabled={!!busy} className="btn-teal text-xs py-2 px-4" onClick={() => ask(p.code === 'pkg_hospital' || p.code === 'pkg_clinic_plus' ? p.code : '')}>
                {busy === p.code ? 'Working out…' : 'Move up'}
              </button>}
            </div>
          ))}
        </div>
      )}

      {offer && (
        <div className="bg-teal-50 border border-teal-100 rounded-xl p-3 text-sm space-y-2">
          <div className="font-semibold text-navy-700">{offer.label}</div>
          <div className="text-gray-600">
            Your plan goes up by {inr(offer.monthly)}/month{pkgMode ? '' : ' (bundle discount counted)'}.
            {offer.daysLeft < offer.daysInTerm && <> {offer.daysLeft} of {offer.daysInTerm} days are left, so you pay {inr(offer.amount)}.</>}
            {' '}With GST: <b>{inr(offer.tax.grandTotal)}</b>. Then it renews with your plan.
          </div>
          <div className="flex gap-2">
            <button disabled={!!busy} onClick={() => pay(offer)} className="btn-teal text-xs py-2 px-4">{busy ? 'Opening payment…' : `Pay ${inr(offer.tax.grandTotal)}`}</button>
            <button onClick={() => setOffer(null)} className="btn-outline text-xs py-2 px-3">Cancel</button>
          </div>
        </div>
      )}

      {!canChange && <p className="text-xs text-gray-400">Only the owner can change the plan.</p>}
      {err && <p className="text-sm text-red-600">{err}</p>}
    </div>
  )
}
