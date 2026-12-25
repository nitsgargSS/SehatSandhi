import { useInsuranceEnabled } from '../../hooks/useInsurance'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useServiceAreas } from '../../hooks/useServiceAreas'
import { WA_NUMBER, SPECIALITIES } from '../../types'
import { BIZ, VERTICALS, VerticalKey, verticalFor, hasPractitioners, PARTNER_OFFER } from './shared'
import { RegistrySearch } from './RegistrySearch'
import { PlacesSearch } from './PlacesSearch'
import { placesConfigured, guessSpeciality } from '../../lib/placesLookup'
import { searchClinicsByName, searchDoctorsByName } from '../../lib/registryLookup'
import VerticalIcon from './VerticalIcon'
import SandboxAutofill from '../../components/SandboxAutofill'
import SiteFooter from '../../components/SiteFooter'
import { generateBusiness } from '../../lib/sandboxData'
import {
  computePrice, createRazorpayOrder, verifyRazorpayPayment,
  loadRazorpayCheckout, businessBackendConfigured, listCareModules,
  PriceResult, DraftPractitioner, CareModule, linkMyLogin, phoneVerify,
} from '../../lib/businessApi'
import { TRIAL_VERTICALS, requestTrial, useTrialDays } from '../../lib/trialApi'
import { registerBusiness, registerPractitioner, attachPractitioner } from '../../lib/identityApi'
import { recordBusinessFirstTouch } from '../../lib/firstTouch'
import { HEARD_FROM, saveHeardFrom } from '../../lib/partnersApi'
import { isValidEmail, isValidPhone, isValidRegNumber, normEmail, passwordProblem, passwordSaveError } from '../../lib/credentials'
import { markPasswordChanged } from '../../lib/passwordState'
import EmailAndPassword, { EmailPasswordState } from './EmailAndPassword'
import PhoneVerify, { phoneKey } from './PhoneVerify'
import PractitionerPicker from './PractitionerPicker'
import OwnerDoctorCard from './OwnerDoctorCard'
import { usePricing, monthlyAppliesTo, commissionFor, localMonthlyTotal, termLabel } from '../../hooks/usePricing'
import { useTaxSettings, localTax, isValidGstin, GST_STATE_NAMES } from '../../hooks/useTaxSettings'
import { track } from '../../lib/analytics'
// Same file the pricing engine uses, so the quote here and the amount charged
// cannot describe different models.
import { headcountFor, applyHeadcount, describeDoctorRate } from '../../../supabase/functions/_shared/headcount'
import { money, num } from '../../lib/format'
import { getLeadFee } from '../../lib/insuranceApi'
import { setNewDoctorSpecialities } from '../../lib/specialitiesApi'
import SpecialityChooser from '../../components/SpecialityChooser'
import { usePlanCatalogue } from '../../hooks/usePlanCatalogue'
import { PartnerIdField, ReferralQuestion } from './PartnerReferral'
import { attributeByCode, businessReferral } from '../../lib/careApi'

// Design 2b — 3-step onboarding wizard.
// Layout: desktop = dark left step-rail + content pane; tablet (<900px) =
// horizontal stepper on top, content below.
//
// Coverage is not a step. Every listing is sold every service area we run in
// (see the effect that fills `zips`), so the wizard is: what you are → who you
// are → pay. The pincodes still travel with the quote and the order because
// they are what the price is computed from — they are simply no longer a
// question, since under a flat plan the answer never changed the total.
//
// Pricing is authoritative from the server: step 3 sends those pincodes to the
// compute-price Edge Function and shows what it returns. If the backend isn't
// configured (fresh dev), it falls back to summing the local list so the UI
// still works. Step 3 also pays via Razorpay, whose amount the server recomputes.
//
// Two billing models, decided by the step-1 vertical (see shared.ts):
//   • pincode_monthly (doctors, hospitals, labs) — pay per pincode per month,
//     Razorpay at step 3.
//   • commission (pharmacy, insurance, ambulance) — free to list, 10% of
//     billing. Step 3 takes no payment and asks the business to accept the
//     commission term instead.

const font = "'Manrope','Noto Sans Devanagari',system-ui,sans-serif"

// What a doctor may pick. LAB and PHRM are excluded deliberately: they are
// separate verticals with their own signup and their own billing, and choosing
// one here would bill a doctor as a diagnostics centre.
const DOCTOR_SPECIALITIES = SPECIALITIES.filter(s => s.id !== 'LAB' && s.id !== 'PHARMACY')

// What a business may call itself (0126). Clinics and hospitals choose from the
// doctor specialities; the other types have their own short lists. "Other"
// opens a box for anything not listed.
const OTHER_CATEGORY = 'Other'
const categoryOptions = (v: VerticalKey): string[] => {
  switch (v) {
    case 'clinic':
    case 'hospital':
      return ['Multi-speciality', ...DOCTOR_SPECIALITIES.map(s => s.en)]
    case 'lab':
      // 0177: this is also what the lab IS — its tests and reports follow it
      // (LAB_KIND_FOR below). 0272: one plan each.
      return ['Pathology', 'Diagnostic centre (imaging, ECG, echo…)', 'Diagnostic centre with pathology', 'Sample collection centre']
    case 'pharmacy':
      return ['Retail pharmacy', 'Hospital pharmacy', 'Ayurvedic / Homeopathic', 'Surgical & medical equipment']
    case 'insurance':
      return ['Insurance agent', 'Insurance broker', 'Insurance company']
    case 'ambulance':
      return ['Basic life support (BLS)', 'Advanced life support (ALS)', 'Patient transport', 'Mortuary van']
    default:
      return []
  }
}

// 0178: more doctors than this is a hospital (enforced by the database too).
const CLINIC_MAX_DOCTORS = 3

// 0177: a lab's category decides which tests and reports it gets.
const LAB_KIND_FOR: Record<string, string[]> = {
  'Pathology': ['pathology'],
  'Sample collection centre': ['pathology'],
  'Diagnostic centre (imaging, ECG, echo…)': ['radiology', 'cardiology'],
  'Diagnostic centre with pathology': ['pathology', 'radiology', 'cardiology'],
  // Listings registered before 0276.
  'Radiology & imaging': ['radiology', 'cardiology'],
}

// Compact row input for the consultant list — narrower than the main Field so
// four of them fit one line on a laptop.
const hospInput: React.CSSProperties = {
  padding: '10px 12px', borderRadius: 10, border: `1.5px solid ${BIZ.inputBorder}`,
  fontFamily: 'inherit', fontSize: 14, color: BIZ.ink, background: '#fff', width: '100%',
}

interface CoverageArea {
  pin_code: string
  area_name: string
  tier_number: number
  tier_name: string
  monthly_price: number
  population: number
}

/** Which door they came in by. 'doctor' registers a person and gives them a
 *  listing of their own; 'business' registers the establishment and attaches
 *  whichever doctors work there. */
export type RegisterMode = 'business' | 'doctor'

interface RazorpayResponse {
  razorpay_order_id: string
  razorpay_payment_id: string
  razorpay_signature: string
}

export default function BusinessRegister({ mode = 'business' }: { mode?: RegisterMode }) {
  const { areas } = useServiceAreas()
  const soloDoctor = mode === 'doctor'
  const [step, setStep] = useState(mode === 'doctor' ? 2 : 1)
  // A doctor registering themselves is a clinic of one: they still need a
  // listing to be found and billed through, so the vertical is fixed rather
  // than asked for.
  const [vertical, setVertical] = useState<VerticalKey>('clinic')
  const [form, setForm] = useState<Record<string, string>>({})
  // 0221: what else a doctor registering alone practises, and the problems they treat.
  const [soloExtra, setSoloExtra] = useState<{ other: string[]; subs: string[] }>({ other: [], subs: [] })
  const [zips, setZips] = useState<string[]>([])
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const navigate = useNavigate()
  // After a paid registration there is nothing left to do here: count down and
  // take them to the login page. The invoice opens in its own tab and was also
  // sent to their WhatsApp, so leaving loses nothing.
  const [loginIn, setLoginIn] = useState<number | null>(null)
  const [paid, setPaid] = useState(false)
  // 0345: the free first month, when it is on offer.
  const trialDays = useTrialDays()
  const [trialAsked, setTrialAsked] = useState(false)
  const [acceptedTerms, setAcceptedTerms] = useState(false)
  // The doctors who work here. Each is either a person already on the platform
  // (attached, not copied) or a new one; the picker decides which, and
  // saveRegistration below links them either way.
  const [practitioners, setPractitioners] = useState<DraftPractitioner[]>([])
  const [ownerIsDoctor, setOwnerIsDoctor] = useState(false)
  // A name typed as "Dr. …" ticks the box for them, until they touch it themselves.
  const ownerBoxTouched = useRef(false)
  useEffect(() => {
    if (ownerBoxTouched.current || !vertical || !hasPractitioners(vertical) || mode === 'doctor') return
    setOwnerIsDoctor(/^\s*dr\b/i.test(form.owner_name ?? ''))
  }, [form.owner_name, vertical, mode])
  // Email verified by code, then a password of their own (26 Sep 2026).
  const [signIn, setSignIn] = useState<EmailPasswordState>({ verifiedEmail: null, password: '', confirm: '' })
  const [passwordSaved, setPasswordSaved] = useState(false)
  const emailVerified = !!normEmail(form.email) && signIn.verifiedEmail === normEmail(form.email)
  // WhatsApp-number verification (0130): only asked while the server says it
  // can send. Until then admin confirms the number by calling.
  const [phoneCheckOn, setPhoneCheckOn] = useState(false)
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(null)
  useEffect(() => {
    phoneVerify('status').then(r => setPhoneCheckOn(!!r.enabled), () => setPhoneCheckOn(false))
  }, [])
  const phoneVerified = !phoneCheckOn || (!!verifiedPhone && verifiedPhone === phoneKey(form.phone ?? ''))
  const [invoiceToken, setInvoiceToken] = useState<string | null>(null)
  const [invoiceNumber, setInvoiceNumber] = useState<string | null>(null)
  useEffect(() => { if (done && paid) setLoginIn(10) }, [done, paid])
  useEffect(() => {
    if (loginIn === null) return
    if (loginIn <= 0) { navigate('/business/login'); return }
    const t = setTimeout(() => setLoginIn(n => (n ?? 1) - 1), 1000)
    return () => clearTimeout(t)
  }, [loginIn, navigate])

  // The live pricing plan. Everything below asks the plan how to price rather
  // than assuming per-pincode tiers, so switching plans in admin changes the
  // wizard with no deploy.
  const { plan, tiers, verticals: vbRows, terms } = usePricing()
  // 0192: what an insurance lead costs — said where the partner offer is.
  const [leadFee, setLeadFee] = useState(100)
  useEffect(() => { getLeadFee().then(setLeadFee).catch(() => {}) }, [])
  const vb = vbRows.find(v => v.vertical === vertical)

  const upd = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))
  // Depends on which backend is active, so it is resolved here rather than
  // being a module constant.
  const backendReady = businessBackendConfigured()
  const verticalObj = verticalFor(vertical)

  const monthlyApplies = monthlyAppliesTo(plan, vb)
  const commission = commissionFor(plan, vb)
  // "Commission only" — no monthly fee at all, so there is nothing to pay today.
  const onCommissionPlan = !monthlyApplies && commission.percent > 0
  const commissionPct = commission.percent || verticalObj.commissionPercent || 10
  const commissionBasis = commission.basis ?? verticalObj.commissionBasis ?? 'billing'
  const flatPlan = plan.mode !== 'pincode_tiers'

  // GST, from tax_settings. Zero while it is switched off, so the wizard shows
  // exactly what will be charged either way.
  const tax = useTaxSettings()

  // Entering the wizard is the top of the sales funnel; comparing this against
  // paid listings is what shows where signups are being lost.
  useEffect(() => { track('business_lead') }, [])

  // The term they are buying.
  //
  // 0060 pinned this to a constant 1 and said a longer term would be "three
  // numbers in pricing_plans and this line". It turned out to need a table too —
  // ₹10,000 for twelve months is not ₹1,000 × 12 — so terms now carry their own
  // price and this is a choice again. See migration 0082.
  //
  // A plan with no terms keeps the old behaviour exactly: termChoices is empty,
  // no picker is drawn, and months falls back to the plan's default.
  const termChoices = terms
  const [months, setMonths] = useState<number>(plan.default_months || 1)

  // The plan loads after the first render, so the default has to follow it.
  // Only ever snaps to a term that exists — never leaves a stale 1 selected on
  // a plan whose shortest term is 6, which would ask the server to price a term
  // it does not sell.
  useEffect(() => {
    if (!termChoices.length) { setMonths(plan.default_months || 1); return }
    setMonths(prev => termChoices.some(t => t.months === prev)
      ? prev
      : (termChoices.find(t => t.months === plan.default_months) ?? termChoices[0]).months)
  }, [termChoices, plan.default_months])

  const selectedTerm = termChoices.find(t => t.months === months) ?? null

  // Auto-renewal, ticked by default as asked. Unticking it here means no mandate
  // is ever taken and the business is reminded to pay instead — 15 days out, by
  // email and on WhatsApp (migration 0083).
  const [autoRenew, setAutoRenew] = useState(true)

  // 0117: the WhatsApp add-on (ticked by default since 0119, like autopay;
  // charged every term while kept) and a coupon code.
  // Both are priced and checked by the server; the coupon is only sent once
  // "Apply" is pressed, so typing does not re-price on every keystroke.
  const [whatsapp, setWhatsapp] = useState(true)
  // 0262: Basic (the shared Sehatsandhi number) or Pro (the clinic's own number,
  // automatic messages). Pro needs a number that is not on WhatsApp yet — Meta
  // registers it to the clinic's account, which it cannot do while the app is
  // using it — and the clinic connects it from its dashboard after paying.
  const [waPlan, setWaPlan] = useState<'basic' | 'pro'>('basic')
  const [proNumber, setProNumber] = useState('')
  const proDigits = phoneKey(proNumber)
  const proNumberOk = /^[6-9]\d{9}$/.test(proDigits)
  const [couponInput, setCouponInput] = useState('')
  // 0334: Care Partner referral — a typed Partner ID, and the question when the number was reserved.
  const [partnerCode, setPartnerCode] = useState('')
  const [referralAsk, setReferralAsk] = useState<{ id: string; first_name: string; city: string } | null>(null)
  const [couponCode, setCouponCode] = useState('')

  // The clinical systems on offer, and which ones they have ticked. Priced by
  // the server from care_modules — this list is for drawing the choice, never
  // for deciding an amount.
  const [careModules, setCareModules] = useState<CareModule[]>([])
  const [modules, setModules] = useState<string[]>([])
  useEffect(() => { listCareModules().then(setCareModules).catch(() => setCareModules([])) }, [])

  // 0272: once the plans by number of doctors are on, OPD comes with every plan
  // and IPD, pathology, diagnostics and pharmacy are paid add-ons — chosen here
  // instead of the free systems above, and priced by the server like them.
  const catalogue = usePlanCatalogue()
  // 0311: no insurance advisors while insurance is switched off.
  const insuranceOn = useInsuranceEnabled()
  const tiered = !!catalogue?.settings.tiered_live
  const coreVertical = vertical === 'clinic' || vertical === 'hospital'
  const [planAddons, setPlanAddons] = useState<string[]>([])
  // 0309: a clinic or hospital may take only marketing — WhatsApp Pro and/or
  // social media & website — with no OPD plan, and add the software later.
  const [planKind, setPlanKind] = useState<'software' | 'marketing'>('software')
  const marketing = tiered && coreVertical && planKind === 'marketing'
  const coreAddons = (catalogue?.addons ?? []).filter(a => (marketing ? ['social'] : ['ipd', 'pathology', 'diagnostics', 'pharmacy', 'social']).includes(a.code))
  // 0348: the simple price list — three packages and their extras — whenever the
  // catalogue has it (before that migration the old choices below still work).
  const packageRows = catalogue?.packages ?? []
  const pkgMode = tiered && coreVertical && packageRows.length === 3
  const [pkg, setPkg] = useState<'clinic' | 'clinic_plus' | 'hospital'>('clinic')
  useEffect(() => { setPkg(vertical === 'hospital' ? 'hospital' : 'clinic') }, [vertical])
  const pkgRow = packageRows.find(p => p.code === 'pkg_' + pkg)
  const pkgHasIpd = (pkgRow?.includes ?? []).includes('ipd')
  // What this package can take as an extra: Diagnostics with IPD, Pharmacy without it, Patient Connect always.
  const extraRows = !pkgMode || marketing ? [] : (catalogue?.extras ?? []).filter(a =>
    a.code === 'connect' || (a.code === 'diagnostics' && pkgHasIpd) || (a.code === 'pharmacy' && !pkgHasIpd))
  const choosePackage = (k: 'clinic' | 'clinic_plus' | 'hospital' | 'connect') => {
    if (k === 'connect') { chooseKind('marketing'); return }
    setPlanKind('software'); setPkg(k)
    setPlanAddons(prev => prev.filter(c => c === 'connect' || (c === 'diagnostics' && k !== 'clinic') || (c === 'pharmacy' && k === 'clinic')))
  }
  // Patient Connect, alone or as an extra, is the own WhatsApp number: it needs the number.
  const wantsPro = pkgMode ? (marketing || planAddons.includes('connect')) : (whatsapp && waPlan === 'pro')
  const chooseKind = (k: 'software' | 'marketing') => {
    setPlanKind(k)
    if (k === 'marketing') {
      setPlanAddons(prev => prev.filter(c => c === 'social'))
      setWhatsapp(true); setWaPlan('pro')
    }
  }

  const coverage: CoverageArea[] = useMemo(() => {
    if (areas.length) {
      return areas.map(a => ({
        pin_code: a.pin_code, area_name: a.area_name, tier_number: a.tier_number,
        tier_name: a.tier_name || `Tier ${a.tier_number}`, monthly_price: a.monthly_price,
        population: a.population,
      }))
    }
    // No hardcoded fallback. It was eight Yamuna Nagar rows at prices we no
    // longer charge, and the wizard would quietly sell coverage of a district a
    // clinic in Jaipur has no interest in. Empty is correct: the checkout guard
    // in razorpay-order refuses a zero total rather than taking money for
    // nothing, so an unreachable database fails loudly instead of wrongly.
    return []
  }, [areas])

  // Coverage is no longer asked for. Every business is listed across every
  // service area we run in, and this keeps that in step with `coverage` as the
  // live service_areas load in.
  //
  // Nothing is lost by not asking: the live plans are flat_all_pincodes, where
  // the price is the same whether they pick one area or all of them, so the
  // step only ever cost them reach. It is also not a free choice to skip under
  // a per-pincode plan — see the guard on `zips` below, which is why this sets
  // the full list rather than the wizard quietly billing for it.
  useEffect(() => {
    setZips(coverage.map(z => z.pin_code))
  }, [coverage])

  // Counted in one place: the local quote, the server quote and the re-quote
  // effect must all agree on how many consultants have been entered.
  const namedHospitalDoctors = practitioners.filter(d => d.name.trim()).length

  // ── Live pricing: prefer the server (authoritative); fall back to a local
  //    sum when the backend isn't configured or is unreachable. ──
  const localPrice: PriceResult = useMemo(() => {
    const chosen = coverage.filter(z => zips.includes(z.pin_code))
    // Consultants beyond the plan's included headcount. Mirrors the server so
    // the number on screen matches what Razorpay is asked for.
    const namedDoctors = namedHospitalDoctors
    const hc = headcountFor(plan, namedDoctors)
    const monthlyTotal = monthlyApplies
      ? applyHeadcount(localMonthlyTotal(plan, tiers, chosen), hc) : 0
    const residents = chosen.reduce((a, z) => a + z.population, 0)
    // "Plan tier" only means something when pincodes are individually priced.
    const top = monthlyApplies && plan.mode === 'pincode_tiers'
      ? chosen.reduce<CoverageArea | null>((a, z) => (!a || z.monthly_price > a.monthly_price ? z : a), null)
      : null
    return {
      pincodes: chosen.map(z => z.pin_code), count: chosen.length, residents,
      topTier: top ? { tier_number: top.tier_number, tier_name: top.tier_name } : null,
      breakdown: [],
      planCode: plan.code, planLabel: plan.label, mode: plan.mode,
      // A priced term is charged as written; only a plan without one falls back
      // to the monthly arithmetic. Mirrors computePrice on the server, which
      // remains the authority for what is actually taken.
      monthlyTotal, months,
      total: selectedTerm ? selectedTerm.price : monthlyTotal * months,
      termPrice: selectedTerm ? selectedTerm.price : null,
      modules: [], moduleTotal: 0,
      defaultMonths: plan.default_months, minMonths: plan.min_months, maxMonths: plan.max_months,
      doctorCount: hc.doctorCount,
      includedDoctors: plan.included_doctors ?? 1,
      extraDoctors: hc.extraDoctors,
      extraDoctorCost: hc.extraCost,
      doctorBilling: plan.doctor_billing ?? 'none',
      doctorMultiplier: hc.multiplier,
      monthlyApplies,
      commissionPercent: commission.percent,
      commissionBasis: commission.basis,
      commissionSuspended: commission.suspended,
      tax: localTax(selectedTerm ? selectedTerm.price : monthlyTotal * months, tax, form.gstin),
      priceIncludesGst: plan.price_includes_gst ?? false,
    }
  }, [coverage, zips, plan, tiers, months, selectedTerm, monthlyApplies, commission, tax, form.gstin, vertical, practitioners])

  const [serverPrice, setServerPrice] = useState<PriceResult | null>(null)
  const [pricing, setPricing] = useState(false)
  const priceReq = useRef(0)
  useEffect(() => {
    if (!backendReady || !zips.length) { setServerPrice(null); return }
    const id = ++priceReq.current
    setPricing(true)
    const t = setTimeout(async () => {
      try {
        // Vertical is a display hint here (no listing row yet); the server still
        // decides the plan and re-derives the vertical from the row before
        // charging. Months are clamped server-side to the plan's bounds.
        // Without this the server counts zero consultants — there is no listing
        // yet — and its answer overrides the local one that does count them. A
        // hospital saw one doctor's price and would have been charged for all of
        // them at checkout, where the real doctorId is finally passed.
        const res = await computePrice(zips, null, vertical, months, namedHospitalDoctors, tiered ? [] : modules, {
          whatsapp, whatsappPlan: waPlan, couponCode: couponCode || undefined, planAddons: tiered && coreVertical ? planAddons : undefined,
          planKind: tiered && coreVertical ? planKind : undefined,
          package: pkgMode && !marketing ? pkg : undefined,
        })
        if (id === priceReq.current) setServerPrice(res)
      } catch {
        if (id === priceReq.current) setServerPrice(null) // fall back to localPrice
      } finally {
        if (id === priceReq.current) setPricing(false)
      }
    }, 250)
    return () => clearTimeout(t)
  }, [zips, vertical, months, namedHospitalDoctors, modules, whatsapp, waPlan, couponCode, tiered, coreVertical, planAddons, planKind, pkgMode, pkg, marketing])

  // What the summary shows: server total when we have one, else the local sum.
  const price = serverPrice ?? localPrice

  // Priced by business type (0117)? Then the server's own list and lines are
  // what is shown, and "commission only" means this type's subscription is ₹0.
  const typePriced = serverPrice?.pricingSource === 'type'
  // 0309: the marketing plan is a ₹0 subscription too, but it is not free —
  // it pays for WhatsApp Pro and/or the website.
  const onCommission = typePriced ? (serverPrice?.subscriptionTotal ?? 0) === 0 && !marketing : onCommissionPlan
  // Even a commission-only business pays today if it chose WhatsApp.
  const payableToday = typePriced ? (serverPrice?.tax.grandTotal ?? 0) : (onCommission ? 0 : price.tax?.grandTotal ?? price.total)
  // The plan quote, when the plans by doctors priced this. Its term totals are
  // the monthly figure × the term's factor (6 months for 5, 12 for 9) — the
  // sum sehat_plan_quote charges — so the term choice is redrawn from it; the
  // type's own term prices no longer apply. WhatsApp keeps its own price.
  const quote = serverPrice?.plan?.live ? serverPrice.plan : null
  const factorFor = (m: number) => !catalogue ? m
    : m === 6 ? Number(catalogue.settings.months6_factor) : m === 12 ? Number(catalogue.settings.months12_factor) : m
  const typeTerms = typePriced && serverPrice?.terms?.length ? serverPrice.terms : termChoices
  const shownTerms = quote
    ? typeTerms.filter(t => !(quote.model === 'packages' && t.months === 6)).map(t => {
        const saving = Math.round(quote.monthly * (t.months - factorFor(t.months)))
        return { ...t, price: Math.round(quote.monthly * factorFor(t.months)), savings_note: saving > 0 ? `Save ${money(saving)}` : null }
      })
    : typeTerms
  // WhatsApp's price for a term, Basic or Pro (0262: Pro defaults to twice Basic).
  const waPrice = (term: object) => {
    const t = term as { whatsapp_price?: number; whatsapp_pro_price?: number }
    return waPlan === 'pro' ? (t.whatsapp_pro_price ?? (t.whatsapp_price ?? 0) * 2) : (t.whatsapp_price ?? 0)
  }
  const termNow = shownTerms.find(t => t.months === months) as { whatsapp_price?: number; whatsapp_pro_price?: number } | undefined

  // ── Step validation ──
  const stepValid = (s: number): boolean => {
    if (s === 1) return !!vertical
    // A doctor without a speciality is unsearchable — patients match on it
    // exactly — so it is required rather than defaulted to something wrong.
    // The doctor path needs the person's own name and speciality: they become
    // a practitioner row, and a doctor with neither is unsearchable.
    // Email, phone, name — and a registration number for anyone who will be
    // listed as a doctor. These are what sehat_register_business_with_doctors
    // requires since 0079, checked here so the refusal arrives before the
    // submit rather than after it.
    if (s === 2) return !!(form.business_name?.trim()
      && isValidPhone(form.phone)
      && isValidEmail(form.email)
      && (!soloDoctor || (form.speciality && form.owner_name?.trim()
                          && isValidRegNumber(form.reg_number)))
      && (!ownerIsDoctor || practitioners.some(d => d.is_owner))
      && (vertical !== 'lab' || !!LAB_KIND_FOR[form.category ?? ''])
      && emailVerified
      && (passwordSaved || !passwordProblem(signIn.password, signIn.confirm))
      && phoneVerified)
    return true
  }
  const nextStep = async () => {
    if (!stepValid(step)) {
      setError(step === 2
        ? (!form.business_name?.trim()
            ? 'Please enter the name of your clinic or practice.'
            : !isValidPhone(form.phone)
              ? 'Please enter a 10-digit mobile number.'
              : !isValidEmail(form.email)
                ? 'Please enter an email address — it is how you will sign in.'
                : !emailVerified
                  ? 'Please verify your email — press Verify email and enter the code we send.'
                  : !passwordSaved && passwordProblem(signIn.password, signIn.confirm)
                    ? passwordProblem(signIn.password, signIn.confirm)!
                    : !phoneVerified
                      ? 'Please verify your WhatsApp number with the code we send.'
                : soloDoctor && !form.speciality
                  ? 'Please choose a speciality — it is how patients find you.'
                  : soloDoctor && !form.owner_name?.trim()
                    ? 'Please enter your name — it is what patients see.'
                    : vertical === 'lab' && !LAB_KIND_FOR[form.category ?? '']
                    ? 'Choose what kind of lab this is — Pathology, Diagnostic centre, or both.'
                    : ownerIsDoctor && !practitioners.some(d => d.is_owner)
                      ? 'Choose your speciality and enter your registration number under "The owner is a doctor" — or untick it.'
                      : 'Please enter your council registration number.')
        : 'Please complete this step.')
      return
    }
    // 0129: an email or number that already has a listing is refused at
    // registration; say so here, before they reach payment. The server check is
    // the real one — if this lookup fails, carry on and let it answer.
    if (step === 2 && !businessIdRef.current) {
      const { data } = await supabase.rpc('sehat_signup_check', { p_email: form.email ?? '', p_phone: form.phone ?? '' })
        .then(r => r, () => ({ data: null }))
      const taken = data as { email_taken?: boolean; phone_taken?: boolean } | null
      if (taken?.email_taken || taken?.phone_taken) {
        setError(`A business is already registered with this ${taken.email_taken && taken.phone_taken ? 'email and mobile number' : taken.email_taken ? 'email' : 'mobile number'}. `
          + 'Sign in at sehatsandhi.com/business/login instead, or call us on +91 87087 18705 if this is a second branch.')
        return
      }
    }
    // The password goes on the session the code opened. Once saved it is not
    // asked for again, even if they come back to this step.
    if (step === 2 && !passwordSaved) {
      const { error: pwErr } = await supabase.auth.updateUser({ password: signIn.password })
      if (pwErr) { setError(`Could not save your password. ${passwordSaveError(pwErr)}`); return }
      await markPasswordChanged().catch(() => undefined)
      setPasswordSaved(true)
      setSignIn(st => ({ ...st, password: '', confirm: '' }))
    }
    setError('')
    setStep(s => Math.min(3, s + 1))
  }
  const prevStep = () => { setError(''); setStep(s => Math.max(soloDoctor ? 2 : 1, s - 1)) }
  const goStep = (n: number) => {
    // allow jumping back freely, and forward only through validated steps
    // Forward past step 2 only once the password is saved — that happens in
    // nextStep, which a jump from the sidebar would otherwise skip.
    if (n <= step || ([1, 2].slice(0, n - 1).every(stepValid) && (n <= 2 || passwordSaved))) { setError(''); setStep(n) }
  }

  // ── Sandbox autofill ──
  // Keeps the tester's chosen `vertical`: it decides whether step 3 ends at
  // Razorpay or at the WhatsApp commission path, so overwriting it would take
  // away control of which branch is under test.
  //
  // Pincodes are deliberately not touched. They used to be seeded here with the
  // two most expensive areas, back when a tester had to pick them by hand; now
  // every signup carries the full `coverage` list, so seeding a smaller set
  // would test a combination no real business can produce.
  const fillSandbox = () => {
    const { form: generated } = generateBusiness(vertical)
    setForm(generated)
    setAcceptedTerms(true)
    setError('')
  }

  const navCircle = (n: number): React.CSSProperties => ({
    width: 30, height: 30, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontWeight: 800, fontSize: 14, flex: '0 0 auto',
    background: step >= n ? BIZ.green : '#eee6d8', color: step >= n ? '#fff' : '#9a8f7c',
  })

  // Create (or reuse) the pending doctor row; returns its id for payment.
  // Three states, not two: an empty field is neither valid nor invalid, and
  // colouring a half-typed GSTIN red is just nagging.
  const gstinState: 'empty' | 'partial' | 'ok' | 'bad' = (() => {
    const v = (form.gstin ?? '').trim()
    if (!v) return 'empty'
    if (v.length < 15) return 'partial'
    return isValidGstin(v) ? 'ok' : 'bad'
  })()

  const buyerStateName = gstinState === 'ok'
    ? (GST_STATE_NAMES[(form.gstin ?? '').slice(0, 2)] ?? null)
    : null

  const businessIdRef = useRef<string | null>(null)

  /**
   * Save the business, its doctors, and the links between them.
   *
   * One path for every vertical. There used to be two — create_listing for
   * everyone and sehat_create_hospital for hospitals — and they disagreed about
   * what a doctor was: a hospital's consultants became listings of their own,
   * while a clinic's doctors became staff rows with no identity. That fork is
   * why the same doctor could exist twice and belong to neither place properly.
   *
   * All of it goes through SECURITY DEFINER RPCs rather than direct inserts,
   * because a just-created row is 'pending' and therefore invisible to its own
   * creator under the public read policy — a plain insert cannot even read back
   * the id it just made. See migration 0002 for the original diagnosis.
   */
  const saveRegistration = async (): Promise<string | null> => {
    if (businessIdRef.current) return businessIdRef.current

    // A doctor registering themselves is a person AND a one-doctor practice.
    // They need both rows: the business is what patients book and what we bill,
    // the practitioner is what makes them findable as a cardiologist — and it is
    // what lets them later be attached to a hospital they visit without any of
    // this being redone.
    const toAttach: DraftPractitioner[] = soloDoctor
      ? [{
          name: form.owner_name?.trim() || form.business_name?.trim() || 'Doctor',
          speciality: form.speciality || 'GEN',
          other_specialities: soloExtra.other.filter(x => x !== form.speciality),
          sub_specialities: soloExtra.subs,
          qualification: form.qualification || undefined,
          reg_number: form.reg_number || undefined,
          smc_id: form.smc_id ? Number(form.smc_id) : undefined,
          phone: form.phone || undefined,
          // A solo doctor is one person with one login: the same address on the
          // business row and the practitioner row. 0079 allows exactly that
          // pair and rejects any other repeat.
          email: form.email || undefined,
        }]
      : practitioners

    try {
      // One call, one transaction. Attaching is an owner-only operation and
      // nobody has logged in yet at signup, so the business and its doctors have
      // to be created together — split up, the link silently did not happen and
      // a registered doctor was missing from search.
      const businessId = await registerBusiness({
        name: form.business_name || form.owner_name || verticalObj.label,
        vertical,
        address: form.address || '',
        pinCodes: zips,
        phone: form.phone || '',
        email: form.email || '',
        // The BUSINESS's licence — a pharmacy's drug licence, a hospital's
        // registration. A doctor's own registration belongs to them and travels
        // with them, so on the solo path it goes to the practitioner instead.
        regNumber: soloDoctor ? null : (form.reg_number || null),
        workingHours: form.working_hours || null,
        placeId: form.place_id || null,
        // Recorded now, at signup, because there is no session yet to call the
        // owner-only sehat_set_auto_renew() with — see migration 0084.
        autoRenew,
        // Where the business IS, as opposed to `pinCodes` above, which is
        // everywhere it is sold. See migration 0094.
        ownPinCode: form.own_pin_code || null,
        ownCity: form.own_city || null,
        ownDistrict: form.own_district || null,
        ownState: form.own_state || null,
      }, toAttach.map((d, i) => ({
        practitioner_id: d.practitioner_id,
        name: d.name,
        speciality: d.speciality,
        qualification: d.qualification,
        reg_number: d.reg_number,
        smc_id: d.smc_id,
        phone: d.phone,
        // Was missing entirely until 0079: the wizard asked for it, the payload
        // dropped it, and the column was never written. It is how they sign in.
        email: d.email,
        consultation_fee: d.consultation_fee ?? 0,
        // A doctor registering their own practice is primarily there. Somebody a
        // clinic added may already be primary elsewhere, and the server leaves
        // that alone.
        is_primary: (soloDoctor && i === 0) || !!d.is_owner,
      })))

      businessIdRef.current = businessId
      // 0221/0222: what else each new doctor practises. Best effort — they can
      // set it from their profile if this does not take.
      await Promise.all(toAttach.filter(d => !d.practitioner_id && d.reg_number).map(d =>
        setNewDoctorSpecialities(businessId, d.reg_number!, d.other_specialities ?? [], d.sub_specialities ?? [])))
      // The owner's own doctor record, if they are one, now has a login to
      // point at: the address was verified on step 2.
      await linkMyLogin()
      if (phoneCheckOn) {
        await supabase.rpc('sehat_mark_phone_verified', { p_business: businessId }).then(() => undefined, () => undefined)
      }
      // Best effort: a label failing to save must not fail the registration.
      const category = soloDoctor
        ? SPECIALITIES.find(sp => sp.id === form.speciality)?.en
        : form.category === OTHER_CATEGORY ? (form.category_other?.trim() || OTHER_CATEGORY) : form.category
      if (vertical === 'lab' && LAB_KIND_FOR[form.category ?? '']) {
        await supabase.rpc('sehat_set_lab_tests', { p_business: businessId, p_categories: LAB_KIND_FOR[form.category ?? ''] })
          .then(() => undefined, () => undefined)
      }
      if (category) {
        await supabase.rpc('sehat_signup_set_category', { p_business: businessId, p_category: category })
          .then(() => undefined, () => undefined)
      }
      // 0255: how they heard of Sehatsandhi — what the admin goes on when crediting a marketing partner.
      if (form.heard) await saveHeardFrom(businessId, form.heard, form.heard_detail)
      // 0214: where this partner first came from (the website's first touch).
      await recordBusinessFirstTouch(businessId)
      return businessId
    } catch (e) {
      setError(`Could not save: ${(e as Error).message}`)
      return null
    }
  }

  const waLink = `https://wa.me/${WA_NUMBER.replace(/[^0-9]/g, '')}?text=${encodeURIComponent('Business signup: ' + verticalObj.label + ' — ' + (form.business_name || ''))}`

  // "Activate on WhatsApp" — save the listing, then hand off to WhatsApp.
  const activateOnWhatsApp = async () => {
    // On the commission plan nothing is charged, so this click is the only place
    // the business assents to the 10% term — don't let it through without it.
    if (onCommission && !acceptedTerms) {
      setError('Please tick the box to confirm the partner terms.')
      return
    }
    setSubmitting(true); setError('')
    const id = await saveRegistration()
    setSubmitting(false)
    if (!id) return
    // Remember the term and WhatsApp choice, so paying later from the
    // dashboard starts from what was picked here (0118). Best effort.
    await supabase.rpc('sehat_signup_set_plan_choice', { p_business: id, p_months: months, p_whatsapp: whatsapp })
      .then(() => undefined, () => undefined)
    setDone(true)
    window.open(waLink, '_blank', 'noopener')
  }

  // 0345: ask for the free first month. Nothing is charged; it starts when an
  // admin approves. WhatsApp and the social add-on are not part of it.
  const startTrial = async () => {
    setSubmitting(true); setError('')
    try {
      const id = await saveRegistration()
      if (!id) return
      if (partnerCode.trim()) {
        try { await attributeByCode(id, partnerCode.trim()) } catch (e) {
          setError(`${(e as Error).message} Clear the Partner ID box to continue without it.`)
          return
        }
      }
      await requestTrial(id, tiered ? planAddons : modules, pkgMode && !marketing ? pkg : undefined)
      await supabase.rpc('sehat_signup_set_plan_choice', { p_business: id, p_months: months, p_whatsapp: false })
        .then(() => undefined, () => undefined)
      setTrialAsked(true)
      setDone(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  // "Pay with Razorpay" — server creates the order (amount from pincodes),
  // Checkout runs, then the server verifies the signature before marking paid.
  const payWithRazorpay = async () => {
    setSubmitting(true); setError('')
    try {
      const id = await saveRegistration()
      if (!id) { setSubmitting(false); return }
      // A wrong GSTIN produces an invoice they cannot claim against, and it is
      // not correctable afterwards without a credit note. Stop here instead.
      if (gstinState === 'bad' || gstinState === 'partial') {
        setError('Please correct your GST number, or clear the field if you are not registered.')
        setSubmitting(false)
        return
      }
      if (marketing && !pkgMode && !whatsapp && !planAddons.includes('social')) {
        setError('The marketing plan needs WhatsApp Pro, Social media & website, or both.')
        setSubmitting(false)
        return
      }
      if (wantsPro && !proNumberOk) {
        setError('Enter the 10-digit number you want to use for WhatsApp Pro, or choose WhatsApp Basic.')
        setSubmitting(false)
        return
      }
      if (couponCode && price.couponError) {
        setError(`${price.couponError} Remove the coupon to continue without it.`)
        setSubmitting(false)
        return
      }
      // 0334: Care Partner referral. A partner's reserved number asks the owner
      // first (Yes / No); a typed Partner ID counts as a yes. businessReferral
      // never throws, so a database without the Partner Program changes nothing.
      const ref = await businessReferral(id)
      if (ref.state === 'pending') {
        setReferralAsk({ id, first_name: ref.first_name, city: ref.city })
        setSubmitting(false)
        return
      }
      if (partnerCode.trim() && ref.state === 'none') {
        try { await attributeByCode(id, partnerCode.trim()) } catch (e) {
          setError(`${(e as Error).message} Clear the Partner ID box to continue without it.`)
          setSubmitting(false)
          return
        }
      }
      const order = await createRazorpayOrder(zips, id, months, tiered ? [] : modules, {
        planAddons: tiered && coreVertical ? planAddons : undefined,
        planKind: tiered && coreVertical ? planKind : undefined,
        package: pkgMode && !marketing ? pkg : undefined,
        whatsappPlan: waPlan,
        whatsappProNumber: wantsPro ? proDigits : undefined,
        gstin: gstinState === 'ok' ? form.gstin : undefined,
        gstLegalName: form.gst_legal_name || undefined,
        billingAddress: form.address || undefined,
        whatsapp,
        couponCode: couponCode || undefined,
        autoRenew,
      })
      await loadRazorpayCheckout()
      const Razorpay = (window as unknown as { Razorpay: new (o: unknown) => { open: () => void } }).Razorpay
      const rzp = new Razorpay({
        key: order.keyId, amount: order.amount, currency: order.currency,
        order_id: order.orderId, name: 'Sehatsandhi Business',
        description: [verticalObj.label, `${zips.length} pincode${zips.length === 1 ? '' : 's'}`,
          ...(tiered
            ? planAddons.map(c => coreAddons.find(a => a.code === c)?.label ?? catalogue?.extras.find(a => a.code === c)?.label ?? c)
            : modules.map(c => careModules.find(m => m.code === c)?.label ?? c)), 'monthly'].join(' · '),
        // Razorpay wants a bare 10-digit number or +91XXXXXXXXXX with nothing
        // else in it. Our field is placeholdered "+91 ", so what people type
        // usually carries a country code and spaces — passed through raw, the
        // Checkout form can land in a state it will not advance out of.
        // An unusable value is dropped rather than sent: Checkout then just asks
        // for it, which is recoverable, where a malformed one is not.
        prefill: {
          name: form.owner_name || form.business_name,
          contact: (() => {
            const digits = (form.phone ?? '').replace(/\D/g, '')
            if (digits.length === 10) return digits
            if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`
            if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1)
            return undefined
          })(),
          email: form.email || undefined,
        },
        theme: { color: BIZ.green },
        // Don't offer to save the card. A business pays for a listing term once
        // and renews months later, so a stored card buys nothing — and the
        // tokenisation consent it triggers adds a second OTP screen ("Securely
        // saving your card") on top of the payment's own, which is a step to
        // lose people on.
        remember_customer: false,
        handler: async (r: RazorpayResponse) => {
          const v = await verifyRazorpayPayment({
            orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id,
            signature: r.razorpay_signature, paymentRowId: order.paymentRowId,
          })
          if (v.ok) {
            // The invoice is issued inside razorpay-verify, so its number comes
            // back with the confirmation — show it rather than making them wait
            // for the WhatsApp message.
            setInvoiceNumber(v.invoiceNumber ?? null)
            setInvoiceToken(v.invoiceToken ?? null)
            setPaid(true); setDone(true)
          }
          else setError('Payment could not be verified. If money was deducted, our team will reconcile it.')
        },
      })
      rzp.open()
    } catch (e) {
      setError(`Payment failed to start: ${(e as Error).message}`)
    } finally {
      setSubmitting(false)
    }
  }

  // The doctor path skips the vertical picker: they are a doctor, and asking
  // whether they are an ambulance service is noise. Numbering stays 2/3 so the
  // step bodies below need no special casing.
  const RAIL_STEPS = soloDoctor
    ? [
        { n: 2, label: 'Your details' },
        { n: 3, label: onCommission ? 'Review & activate' : 'Review & pay' },
      ]
    : [
        { n: 1, label: 'Service type' },
        { n: 2, label: 'Business details' },
        { n: 3, label: onCommission ? 'Review & activate' : 'Review & pay' },
      ]

  // Full-bleed at every width — the wizard IS the page, so it gets no outer
  // padding, border or card shadow. On desktop the dark rail runs the full
  // height against the cream content pane, matching the landing page's flat,
  // edge-to-edge sections rather than floating a card on a cream backdrop.
  return (
    <div style={{ background: BIZ.cream, fontFamily: font, minHeight: '100vh' }}>
      <SandboxAutofill onFill={fillSandbox} hint={verticalObj.label} />
      <div>
        {/* Tablet/mobile stepper (hidden on desktop, where the rail shows).
            Dots rather than numbered circles: numbers duplicated the "STEP n OF 4"
            kicker below and made every step look equally weighted. As dots, all
            four fit easily — the current one stretches into a pill and carries
            the only label, so progress reads at a glance without scrolling. */}
        <div className="flex lg:hidden items-center" style={{ background: BIZ.ink, padding: '7px 18px', gap: 7 }}>
          {/* The way home on a phone, where the rail (and its logo) is hidden. */}
          <Link to="/" aria-label="Sehatsandhi — home" style={{ flex: '0 0 auto', marginRight: 8, display: 'flex' }}>
            <img src="/logo-only-symbol.png" alt="" aria-hidden style={{ height: 28, width: 'auto', objectFit: 'contain', background: '#FBF7F0', borderRadius: 8, padding: 3 }} />
          </Link>
          {RAIL_STEPS.map(s => {
            const current = s.n === step
            const done = s.n < step
            return (
              <button key={s.n} onClick={() => goStep(s.n)} aria-current={current ? 'step' : undefined}
                aria-label={`Step ${s.n} of ${RAIL_STEPS.length}: ${s.label}`}
                style={{
                  // The dot is only 8px, so the button pads out to a ~44px tap
                  // target around it; negative margin keeps the dots visually
                  // tight despite the larger hit area.
                  display: 'flex', alignItems: 'center', gap: 9, background: 'none', border: 'none',
                  cursor: 'pointer', fontFamily: 'inherit', minWidth: 0,
                  padding: current ? '11px 0' : '11px 7px', margin: current ? 0 : '0 -7px',
                  flex: current ? '1 1 auto' : '0 0 auto',
                }}>
                <span style={{
                  // completed/current read green; upcoming stays a dim outline.
                  height: 8, width: current ? 22 : 8, borderRadius: 999, flex: '0 0 auto',
                  background: done || current ? BIZ.green : 'rgba(255,255,255,.22)',
                  transition: 'width .2s ease, background .2s ease',
                }} />
                {current && (
                  <span style={{ fontSize: 14, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' }}>{s.label}</span>
                )}
              </button>
            )
          })}
          <span style={{ fontSize: 13, fontWeight: 700, color: '#9fb3aa', flex: '0 0 auto', marginLeft: 'auto' }}>{step}/{RAIL_STEPS.length}</span>
        </div>

        <div style={{ background: BIZ.cream }} className="grid lg:grid-cols-[300px_1fr] lg:min-h-screen">
          {/* desktop step rail — sticky so it stays put while the form scrolls */}
          <div className="hidden lg:flex lg:flex-col lg:sticky lg:top-0 lg:h-screen" style={{ background: BIZ.ink, padding: '36px 30px' }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 36 }}>
              {/* full logo, centered + large. It's transparent, and its blue elements
                  need a light backing on the dark rail, so it sits on a cream chip. */}
              <Link to="/" aria-label="Sehatsandhi — home" className="inline-flex"><img src="/logo-tight.png" alt="Sehatsandhi" style={{ height: 132, width: 'auto', objectFit: 'contain', borderRadius: 16, background: '#FBF7F0', padding: '16px 20px' }} /></Link>
            </div>
            {RAIL_STEPS.map(s => (
              <button key={s.n} onClick={() => goStep(s.n)} style={{ display: 'flex', alignItems: 'center', gap: 13, width: '100%', background: 'none', border: 'none', cursor: 'pointer', padding: '11px 0', fontFamily: 'inherit', textAlign: 'left' }}>
                <span style={navCircle(s.n)}>{s.n}</span>
                <span style={{ fontSize: 14, fontWeight: 700, color: step === s.n ? '#fff' : '#e8efeb' }}>{s.label}</span>
              </button>
            ))}
            {/* marginTop:auto pins this to the bottom of the full-height rail */}
            <div style={{ marginTop: 'auto', background: 'rgba(255,255,255,.06)', borderRadius: 14, padding: 16 }}>
              <div style={{ fontSize: 12, color: '#8fa89d', fontWeight: 700, marginBottom: 6 }}>NEED HELP?</div>
              <div style={{ fontSize: 13, color: '#c9d6d0', lineHeight: 1.5 }}>Our team can register your business over a call in Hindi.</div>
            </div>
          </div>

          {/* step content — fills the pane at every width. padding/min-height are
              inline (not Tailwind) because inline styles win over utility
              classes, so they have to be fluid here. */}
          <div style={{ padding: 'clamp(22px,5.5vw,48px) clamp(18px,5vw,56px)', display: 'flex', flexDirection: 'column', minHeight: 'min(640px, 70vh)', width: '100%' }}>
            {done ? (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
                <CheckCircle2 style={{ width: 64, height: 64, color: BIZ.green, marginBottom: 16 }} />
                <h3 style={{ fontSize: 26, fontWeight: 800, color: BIZ.ink, margin: '0 0 8px' }}>{paid ? 'Payment received — listing active!' : trialAsked ? 'Free month requested' : 'Listing submitted!'}</h3>
                <p style={{ fontSize: 15, color: BIZ.muted, maxWidth: 440, margin: '0 0 24px' }}>
                  {trialAsked
                    ? `Our team will check your details and approve your ${trialDays || 30} free days. They start on the day we approve. Nothing is charged now.`
                    : <>Your {verticalObj.label} listing {paid ? `is now live — patients in ${form.own_district || 'your district'} can find you on WhatsApp, the app and the website.` : 'is pending review. Our team will WhatsApp you to activate it.'}</>}
                </p>
                {paid && invoiceToken && (
                  <div style={{ marginBottom: 20, background: BIZ.chipBg, border: '1px solid #cfe8dc', borderRadius: 16, padding: '16px 20px', maxWidth: 440 }}>
                    <div style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink }}>
                      Tax invoice {invoiceNumber ?? ''} is ready
                    </div>
                    <p style={{ fontSize: 13, color: BIZ.muted, margin: '4px 0 12px', lineHeight: 1.6 }}>
                      We've sent the link to your WhatsApp. You can open it any time and save it as a PDF.
                    </p>
                    {/* A plain link now: the new tab is the same build, so it
                        resolves the same backend. This used to need ?env= to
                        carry the choice across the tab boundary. */}
                    <a href={`/invoice/${invoiceToken}`}
                       target="_blank" rel="noreferrer"
                       style={{ display: 'inline-block', background: BIZ.green, color: '#fff', fontWeight: 800, fontSize: 14, padding: '10px 18px', borderRadius: 11 }}>
                      View invoice
                    </a>
                  </div>
                )}
                <Link to="/business/login" style={{ background: paid ? BIZ.green : '#fff', color: paid ? '#fff' : BIZ.green, border: `2px solid ${BIZ.green}`, fontWeight: 800, fontSize: 15, padding: '11px 26px', borderRadius: 12, marginBottom: paid ? 8 : 12 }}>
                  Log in to your dashboard
                </Link>
                {paid && loginIn !== null && loginIn > 0 && (
                  <p style={{ fontSize: 13, color: BIZ.muted, margin: 0 }}>Taking you to the login page in {loginIn}s…</p>
                )}
                {!paid && <a href={waLink} target="_blank" rel="noreferrer" style={{ background: BIZ.green, color: '#fff', fontWeight: 800, fontSize: 15, padding: '13px 28px', borderRadius: 12 }}>Message us on WhatsApp</a>}
              </div>
            ) : (
              <>
                {step === 1 && (
                  <>
                    <div style={{ flex: 1 }}>
                      <StepKicker n={RAIL_STEPS.findIndex(r => r.n === 1) + 1} of={RAIL_STEPS.length} />
                      <h3 style={h3Style}>What kind of business are you listing?</h3>
                      <p style={pStyle}>Choose the category patients will find you under.</p>
                      <div className="grid gap-3.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                        {VERTICALS.filter(v => insuranceOn || v.key !== 'insurance').map(v => {
                          const on = vertical === v.key
                          return (
                            <button key={v.key} onClick={() => setVertical(v.key)} style={{
                              display: 'flex', flexDirection: 'column', gap: 10, padding: 18, borderRadius: 16, cursor: 'pointer',
                              fontFamily: 'inherit', textAlign: 'left', background: '#fff',
                              border: `2px solid ${on ? BIZ.green : '#eee6d8'}`,
                              boxShadow: on ? '0 0 0 4px rgba(14,159,110,.12)' : 'none',
                            }}>
                              <span style={{ color: v.color }}><VerticalIcon vertical={v.key} size={30} /></span>
                              <span style={{ fontSize: 15, fontWeight: 800, color: BIZ.ink }}>{v.label}</span>
                              <span style={{ fontSize: 12.5, color: BIZ.mutedWarm }}>{v.sub}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                    <FooterBar error={error}><span /><button onClick={nextStep} style={btnPrimary}>Continue →</button></FooterBar>
                  </>
                )}

                {step === 2 && (
                  <>
                    <div style={{ flex: 1 }}>
                      <StepKicker n={RAIL_STEPS.findIndex(r => r.n === 2) + 1} of={RAIL_STEPS.length} />
                      <h3 style={h3Style}>{soloDoctor ? 'Tell us about yourself' : 'Tell us about your business'}</h3>
                      <p style={pStyle}>
                        {soloDoctor
                          ? <>Your own practice. If you also consult at a hospital, you can add that from your dashboard once you are set up.</>
                          : <>Listing as <strong style={{ color: BIZ.green }}>{verticalObj.label}</strong>. This is what patients will see.</>}
                      </p>
                      <div className="grid gap-[18px] grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
                        {/* Google Places when it is configured, the clinic
                            directory when it is not. Places wins where it can:
                            it is current, and it carries the phone number and
                            opening hours that the government directory simply
                            does not have — 1,655 addresses and not one phone.
                            The fallback is not a lesser feature so much as the
                            thing that keeps signup working if the key is missing
                            or Google is unreachable. */}
                        {placesConfigured() ? (
                          <PlacesSearch
                            label={soloDoctor ? 'Clinic / practice name *' : 'Business name *'}
                            placeholder="Start typing — e.g. Garg ENT"
                            hint={soloDoctor
                              ? 'Your clinic — pick it and we will fill in the address.'
                              : 'Pick your clinic and we will fill in the rest.'}
                            value={form.business_name ?? ''}
                            onChange={v => upd('business_name', v)}
                            onPick={d => {
                              upd('business_name', d.name)
                              upd('address', d.address)
                              upd('place_id', d.placeId)
                              // Where the business IS. Google already returned
                              // these and the wizard used to drop them, which
                              // is why every listing was filed at the front of
                              // its coverage array — see migration 0094.
                              if (d.pincode) upd('own_pin_code', d.pincode)
                              if (d.city) upd('own_city', d.city)
                              if (d.district) upd('own_district', d.district)
                              if (d.state) upd('own_state', d.state)
                              // Suggested, not assumed: the number Google lists
                              // is often a reception landline, and this field is
                              // the WhatsApp number we send login codes to.
                              if (d.phone && !form.phone) upd('phone', d.phone)
                              if (d.hours?.length) upd('working_hours', d.hours.join('; '))
                              // Clinics here name themselves after what they do —
                              // "SN Eye Hospital", "Garg ENT" — which is a better
                              // signal than Places' own category, where an eye
                              // hospital and a maternity home are both 'hospital'.
                              // Only ever a preselection; the dropdown is right
                              // there and they change it if this guessed wrong.
                              if (!form.speciality) {
                                const guess = guessSpeciality(d.name)
                                if (guess) upd('speciality', guess)
                                const label = SPECIALITIES.find(sp => sp.id === guess)?.en
                                if (label && !form.category && categoryOptions(vertical).includes(label)) upd('category', label)
                              }
                            }}
                          />
                        ) : (
                        <RegistrySearch
                          label={soloDoctor ? 'Clinic / practice name *' : 'Business name *'}
                          placeholder="e.g. Aggarwal Eye Care"
                          hint="Type a few letters and press Find — we may already have your address."
                          value={form.business_name ?? ''}
                          onChange={v => upd('business_name', v)}
                          onSearch={async q => {
                            const found = await searchClinicsByName(q)
                            return found.map(c => ({
                              ...c,
                              title: c.name,
                              subtitle: [c.address, c.pincode].filter(Boolean).join(' — ') || 'No address on record',
                            }))
                          }}
                          onPick={c => {
                            upd('business_name', c.name)
                            if (c.address) upd('address', c.address)
                          }}
                          emptyNote="No match — just carry on and type your details."
                        />
                        )}
                        <Field
                          label={soloDoctor ? 'Your full name *' : 'Owner / contact name'}
                          placeholder="e.g. Dr. Ramesh Aggarwal"
                          value={form.owner_name} onChange={v => upd('owner_name', v)} />
                        <Field label="WhatsApp number *" placeholder="+91 " value={form.phone} onChange={v => upd('phone', v)} type="tel" inputMode="tel" autoComplete="tel" />
                        {/* The speciality of the DOCTOR registering, which is
                            what patients match on. Only asked on the doctor
                            path: a clinic does not have a speciality, the
                            doctors who work there do — and they are added
                            through the picker below. */}
                        {soloDoctor ? (
                          <div>
                            <label style={{ display: 'block', fontSize: 13, fontWeight: 700, color: BIZ.ink, marginBottom: 7 }}>
                              Speciality *
                            </label>
                            <select value={form.speciality ?? ''}
                              onChange={e => upd('speciality', e.target.value)}
                              style={{
                                width: '100%', padding: '13px 14px', borderRadius: 12,
                                border: `1.5px solid ${BIZ.inputBorder}`, fontFamily: 'inherit',
                                fontSize: 15, color: form.speciality ? BIZ.ink : BIZ.mutedWarm, background: '#fff',
                              }}>
                              <option value="">Choose a speciality…</option>
                              {DOCTOR_SPECIALITIES.map(sp => (
                                <option key={sp.id} value={sp.id}>{sp.en}</option>
                              ))}
                            </select>
                            <p style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 6 }}>
                              This is what patients search by, so pick the one they would look for.
                            </p>
                            {form.speciality && (
                              <div style={{ marginTop: 12 }}>
                                <SpecialityChooser main={form.speciality} other={soloExtra.other} subs={soloExtra.subs}
                                  onChange={(other, subs) => setSoloExtra({ other, subs })} />
                              </div>
                            )}
                          </div>
                        ) : (
                          <div>
                            <label style={{ display: 'block', fontSize: 13, fontWeight: 700, color: '#3f4a44', marginBottom: 7 }}>
                              Category / speciality
                            </label>
                            <select value={form.category ?? ''}
                              onChange={e => upd('category', e.target.value)}
                              style={{
                                width: '100%', padding: '12px 14px', borderRadius: 12,
                                border: `1px solid ${BIZ.inputBorder}`, fontFamily: 'inherit',
                                fontSize: 16, color: form.category ? BIZ.ink : BIZ.mutedWarm, background: '#fdfbf6',
                              }}>
                              <option value="">{vertical === 'lab' ? 'What kind of lab?' : 'Choose a category…'}</option>
                              {categoryOptions(vertical).map(c => <option key={c} value={c}>{c}</option>)}
                              {vertical !== 'lab' && <option value={OTHER_CATEGORY}>Other (type it in)</option>}
                            </select>
                            {/* (0255's question follows this block.) */}
                            {form.category === OTHER_CATEGORY && (
                              <input value={form.category_other ?? ''} onChange={e => upd('category_other', e.target.value)}
                                placeholder="Type your category" maxLength={80}
                                style={{ width: '100%', marginTop: 8, padding: '12px 14px', border: `1px solid ${BIZ.inputBorder}`, borderRadius: 12, fontSize: 16, fontFamily: 'inherit', outline: 'none', background: '#fdfbf6' }} />
                            )}
                          </div>
                        )}
                        {/* 0255: how they heard of us — optional, and what a marketing partner's credit rests on. */}
                        <div style={{ marginTop: 14 }}>
                          <label style={{ display: 'block', fontSize: 13, fontWeight: 700, color: BIZ.ink, marginBottom: 6 }}>
                            How did you hear about Sehatsandhi? <span style={{ fontWeight: 400, color: BIZ.mutedWarm }}>(optional)</span>
                          </label>
                          <select value={form.heard ?? ''} onChange={e => upd('heard', e.target.value)}
                            style={{ width: '100%', padding: '12px 14px', borderRadius: 12, border: `1px solid ${BIZ.inputBorder}`, fontFamily: 'inherit', fontSize: 16, color: form.heard ? BIZ.ink : BIZ.mutedWarm, background: '#fdfbf6' }}>
                            <option value="">Choose…</option>
                            {HEARD_FROM.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                          </select>
                          {(form.heard === 'other' || form.heard === 'sehatsandhi_person' || form.heard === 'another_doctor') && (
                            <input value={form.heard_detail ?? ''} onChange={e => upd('heard_detail', e.target.value)} maxLength={120}
                              placeholder={form.heard === 'other' ? 'Where?' : 'Their name, if you remember'}
                              style={{ width: '100%', marginTop: 8, padding: '12px 14px', border: `1px solid ${BIZ.inputBorder}`, borderRadius: 12, fontSize: 16, fontFamily: 'inherit', outline: 'none', background: '#fdfbf6' }} />
                          )}
                        </div>
                        {/* Doctors search the Indian Medical Register by name and
                            get their own registration number back, which is
                            easier than finding the certificate. A business types
                            its own licence number, which we cannot check. */}
                        {soloDoctor ? (
                          <RegistrySearch
                            label="Find your registration"
                            placeholder="Your name, as registered"
                            hint="Search the medical register by name — or leave this blank."
                            value={form.doctor_search ?? ''}
                            onChange={v => upd('doctor_search', v)}
                            onSearch={async q => {
                              const found = await searchDoctorsByName(q)
                              return found.map(d => ({
                                ...d,
                                title: d.name,
                                subtitle: `${d.council} · Reg ${d.regNo}${d.year ? ` · ${d.year}` : ''}`,
                              }))
                            }}
                            onPick={d => {
                              upd('reg_number', d.regNo)
                              upd('smc_id', String(d.smcId))
                              upd('doctor_search', d.name)
                            }}
                            emptyNote="Not found — type it in the box below instead."
                          />
                        ) : (
                          <Field label={`${verticalObj.label} registration no. (if any)`} placeholder="e.g. HR-12345" value={form.reg_number} onChange={v => upd('reg_number', v)} />
                        )}
                        {/* The register is not complete — it has nobody who
                            qualified in the last few months, and the search only
                            matches how a council chose to spell someone. Typing
                            the number has to stay possible. */}
                        {soloDoctor && (
                          <Field label="Registration number"
                            placeholder={form.reg_number ? '' : 'or type it — e.g. HR-12345'}
                            value={form.reg_number} onChange={v => upd('reg_number', v)} />
                        )}
                        <EmailAndPassword
                          email={form.email ?? ''}
                          onEmail={v => upd('email', v)}
                          state={signIn}
                          onState={setSignIn}
                          locked={passwordSaved}
                        />
                        {phoneCheckOn && (
                          <PhoneVerify phone={form.phone ?? ''} verifiedPhone={verifiedPhone}
                            onVerified={setVerifiedPhone} emailVerified={emailVerified} />
                        )}
                        {/* The owner may be a doctor or not. A doctor is found the
                            same way as any other — on Sehatsandhi already, or in
                            the medical register — so their registration number
                            and details come filled in, and they are added to the
                            doctors list once rather than typed twice. A
                            non-doctor owner needs no registration number. */}
                        {hasPractitioners(vertical) && !soloDoctor && (
                          <div className="sm:col-span-2 xl:col-span-3" style={{ border: `1px solid ${BIZ.border}`, borderRadius: 14, padding: '14px 16px', background: '#fff' }}>
                            <label style={{ display: 'flex', gap: 10, alignItems: 'center', cursor: 'pointer' }}>
                              <input type="checkbox" checked={ownerIsDoctor}
                                onChange={e => {
                                  ownerBoxTouched.current = true
                                  setOwnerIsDoctor(e.target.checked)
                                  if (!e.target.checked) setPractitioners(list => list.filter(d => !d.is_owner))
                                }}
                                style={{ width: 18, height: 18, accentColor: BIZ.green, cursor: 'pointer' }} />
                              <span style={{ fontSize: 14.5, fontWeight: 700, color: BIZ.ink }}>The owner is a doctor who sees patients here</span>
                            </label>
                            {ownerIsDoctor && form.owner_name?.trim() ? (
                              <OwnerDoctorCard
                                name={form.owner_name}
                                phone={form.phone ?? ''}
                                email={form.email ?? ''}
                                suggestedSpeciality={guessSpeciality(form.business_name ?? '') || undefined}
                                value={practitioners.find(d => d.is_owner)}
                                onChange={d => setPractitioners(list => {
                                  const rest = list.filter(x => !x.is_owner)
                                  return d ? [{ ...d, is_owner: true }, ...rest] : rest
                                })}
                              />
                            ) : ownerIsDoctor ? (
                              <div style={{ marginTop: 12 }}>
                                <PractitionerPicker
                                  single
                                  label="Find the owner — by name or registration number"
                                  added={practitioners.filter(d => d.is_owner)}
                                  onAdd={d => {
                                    setPractitioners(list => [{ ...d, is_owner: true }, ...list.filter(x => !x.is_owner)])
                                    upd('owner_name', d.name)
                                  }}
                                  onRemove={() => setPractitioners(list => list.filter(d => !d.is_owner))}
                                  clinicPhone={form.phone}
                                  clinicEmail={form.email}
                                />
                              </div>
                            ) : (
                              <p style={{ fontSize: 12.5, color: BIZ.mutedWarm, margin: '6px 0 0 28px' }}>
                                Not a doctor? Leave this unticked — no registration number is needed, and you add your doctors below.
                              </p>
                            )}
                          </div>
                        )}
                        <div className="sm:col-span-2 xl:col-span-3">
                          {/* Also a lookup, in address mode rather than business
                              mode. Picking the clinic by name fills this in, but
                              two cases leave it to be typed: a clinic with no
                              Google listing of its own, and one whose listed
                              address is out of date. Both are the moment someone
                              is typing a street name into a phone, which is
                              exactly when suggestions help most.
                              A street always exists in Places even when the
                              business on it does not, so this finds things the
                              name search cannot. */}
                          {placesConfigured() ? (
                            <PlacesSearch
                              mode="address"
                              label="Full address"
                              placeholder="Start typing your address — anywhere in India"
                              hint="Pick the nearest street or locality, then add your shop or building number."
                              value={form.address ?? ''}
                              onChange={v => upd('address', v)}
                              onPick={d => {
                                upd('address', d.address)
                                // The address search returns the same components
                                // the business search does; taking them here too
                                // means a clinic that typed its own name still
                                // gets filed in the right town.
                                if (d.pincode) upd('own_pin_code', d.pincode)
                                if (d.city) upd('own_city', d.city)
                                if (d.district) upd('own_district', d.district)
                                if (d.state) upd('own_state', d.state)
                              }}
                            />
                          ) : (
                            <Field label="Full address" placeholder="Shop / building, area, city" value={form.address} onChange={v => upd('address', v)} />
                          )}

                          {/* Where the business IS. Google fills these in when
                              they picked themselves from the search; this is
                              for everyone else, and for correcting it.
                              NOT required — a signup that fails because
                              somebody does not know their own pincode costs
                              more than a blank column, and admin can fix it.
                              Coverage is unaffected: the plan still sells every
                              area, this is only the branch's own address. */}
                          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', marginTop: 12 }}>
                            <Field label="Your pincode" placeholder="e.g. 411005" inputMode="numeric"
                              value={form.own_pin_code} onChange={v => upd('own_pin_code', v.replace(/\D/g, '').slice(0, 6))} />
                            <Field label="Town / city" placeholder="e.g. Pune"
                              value={form.own_city} onChange={v => upd('own_city', v)} />
                            <Field label="State" placeholder="e.g. Maharashtra"
                              value={form.own_state} onChange={v => upd('own_state', v)} />
                          </div>
                          <p style={{ fontSize: 12.5, color: BIZ.mutedWarm, marginTop: 8, lineHeight: 1.6 }}>
                            We list businesses across India. This is where you are —
                            separate from the areas your listing reaches, which the plan covers in full.
                          </p>
                        </div>
                      </div>

                      {/* The doctors who work here.
                          This used to exist only for hospitals, because only a
                          hospital's consultants became rows of their own — a
                          clinic's doctors had nowhere to go. Both are the same
                          thing now, so a clinic can name its doctors too, and
                          either can attach somebody who already works elsewhere
                          instead of creating a second copy of them. */}
                      {hasPractitioners(vertical) && !soloDoctor && (
                        <div style={{ marginTop: 28, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <div style={{ fontSize: 16, fontWeight: 800, color: BIZ.ink, marginBottom: 4 }}>
                            Your doctors
                          </div>
                          <p style={{ fontSize: 13.5, color: BIZ.muted, margin: '0 0 16px', lineHeight: 1.6 }}>
                            Add each doctor who sees patients here. Every one gets their own profile, so a
                            patient searching for a cardiologist in your area finds them by name.
                            {tiered
                              ? quote && <> Your plan follows the number of doctors: <strong>{quote.tier_label}</strong>, up to {quote.doctors_included}.</>
                              : describeDoctorRate(plan) && <> {describeDoctorRate(plan)}</>}
                          </p>

                          {practitioners.some(d => d.is_owner) && (
                            <p style={{ fontSize: 13, color: BIZ.chipText, margin: '0 0 12px' }}>
                              ✓ {practitioners.find(d => d.is_owner)!.name} (owner) is included. Add any other doctors below.
                            </p>
                          )}
                          {/* 0178: a clinic has at most 3 doctors, owner included — more is a hospital. */}
                          {/* Not under the plans by doctors (0274): there the plan grows with the doctors instead. */}
                          {!tiered && vertical === 'clinic' && practitioners.length >= CLINIC_MAX_DOCTORS && (
                            <p style={{ fontSize: 13, color: '#b45309', margin: '0 0 12px' }}>
                              A clinic can have up to {CLINIC_MAX_DOCTORS} doctors. For more, go back and register as a Hospital.
                            </p>
                          )}
                          <PractitionerPicker
                            added={practitioners.filter(d => !d.is_owner)}
                            onAdd={d => {
                              if (!tiered && vertical === 'clinic' && practitioners.length >= CLINIC_MAX_DOCTORS) {
                                setError(`A clinic can have up to ${CLINIC_MAX_DOCTORS} doctors. For more, register as a Hospital.`); return
                              }
                              setPractitioners(list => [...list, d])
                            }}
                            onRemove={i => {
                              const target = practitioners.filter(d => !d.is_owner)[i]
                              setPractitioners(list => list.filter(d => d !== target))
                            }}
                            clinicPhone={ownerIsDoctor ? undefined : form.phone}
                          />

                          {namedHospitalDoctors > 0 && (
                            <div style={{ marginTop: 14, fontSize: 13.5, color: BIZ.ink }}>
                              <strong>{namedHospitalDoctors}</strong> doctor
                              {namedHospitalDoctors === 1 ? '' : 's'} added
                              {price.doctorBilling === 'per_doctor' && price.doctorMultiplier > 1 && (
                                <span style={{ color: BIZ.mutedWarm }}>
                                  {' '}· {price.doctorMultiplier} × {money((plan.monthly_price ?? 0))}
                                  {' '}= <strong style={{ color: BIZ.ink }}>{money(price.monthlyTotal)}/month</strong>
                                </span>
                              )}
                              {price.extraDoctors > 0 && (
                                <span style={{ color: BIZ.mutedWarm }}>
                                  {' '}· {price.extraDoctors} beyond the {price.includedDoctors} included
                                  {' '}= <strong style={{ color: BIZ.ink }}>+{money(price.extraDoctorCost)}/month</strong>
                                </span>
                              )}
                            </div>
                          )}
                          <p style={{ fontSize: 12.5, color: BIZ.mutedWarm, marginTop: 10, lineHeight: 1.6 }}>
                            You can add or remove doctors later from your dashboard — the price follows.
                          </p>
                        </div>
                      )}
                    </div>
                    <FooterBar error={error}>
                      <button onClick={prevStep} style={btnBack}>← Back</button>
                      <button onClick={nextStep} style={btnPrimary}>Continue →</button>
                    </FooterBar>
                  </>
                )}

                {step === 3 && (
                  <>
                    <div style={{ flex: 1 }}>
                      <StepKicker n={RAIL_STEPS.findIndex(r => r.n === 3) + 1} of={RAIL_STEPS.length} />
                      <h3 style={h3Style}>{onCommission ? 'Review & activate' : 'Review & pay'}</h3>
                      <p style={pStyle}>Confirm your listing. Your team can adjust coverage later on WhatsApp.</p>
                      {/* 0309: the OPD plan, or marketing only — software can be added later from Plan. */}
                      {/* 0348: the simple price list — three packages, or Patient Connect on its own. */}
                      {pkgMode && !onCommission && (
                        <div style={{ marginBottom: 18 }}>
                          <div style={{ fontSize: 15, fontWeight: 800, color: BIZ.ink, marginBottom: 10 }}>Choose your package</div>
                          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
                            {([
                              ...packageRows.map(p => {
                                const k = p.code.replace('pkg_', '') as 'clinic' | 'clinic_plus' | 'hospital'
                                const incl = p.includes ?? []
                                return [k, p.label, `${money(p.monthly_price)}/month`,
                                  `Up to ${p.max_doctors} doctors · ${p.staff_included} staff logins · OPD, billing, prescriptions and records, with your listing and WhatsApp booking` +
                                  (incl.includes('ipd') ? ` · IPD (${p.beds_included} beds), pharmacy and pathology lab` : '')] as [string, string, string, string]
                              }),
                              ['connect', 'Patient Connect only', `${money(catalogue?.extras.find(a => a.code === 'connect')?.price_pkg ?? 0)}/month`,
                                'No clinic software: listed on Sehatsandhi and the WhatsApp bot, with your own WhatsApp number and your own website. Add a package any time.'] as [string, string, string, string],
                            ]).map(([k, label, price, desc]) => {
                              const on = k === 'connect' ? marketing : !marketing && pkg === k
                              return (
                                <button key={k} type="button" onClick={() => choosePackage(k as 'clinic' | 'clinic_plus' | 'hospital' | 'connect')} style={{
                                  textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', padding: '14px 16px', borderRadius: 14, background: on ? '#f3faf6' : '#fff',
                                  border: `2px solid ${on ? BIZ.green : '#e9e2d5'}`,
                                }}>
                                  <strong style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 14.5, color: BIZ.ink }}>
                                    <span>{label}</span><span style={{ color: on ? BIZ.green : BIZ.ink, whiteSpace: 'nowrap' }}>{price}</span>
                                  </strong>
                                  <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 6, lineHeight: 1.55 }}>{desc}</span>
                                </button>
                              )
                            })}
                          </div>
                          {!marketing && pkgRow && (
                            <p style={{ fontSize: 12.5, color: BIZ.mutedWarm, margin: '10px 2px 0', lineHeight: 1.6 }}>
                              WhatsApp on the Sehatsandhi number is included — prescriptions, bills and reports to your patients (200 free messages a month).
                              {' '}Each doctor beyond {pkgRow.max_doctors}: {money(pkgRow.extra_doctor_price)}/month
                              {pkgHasIpd && <> · each bed beyond {pkgRow.beds_included}: {money(catalogue?.settings.ipd_bed_price ?? 0)}/month</>}.
                            </p>
                          )}
                        </div>
                      )}
                      {tiered && coreVertical && !onCommission && !pkgMode && (
                        <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', marginBottom: 18 }}>
                          {([
                            ['software', 'Clinic software + listing', 'OPD queue, prescriptions, patient records and bills — with your listing on Sehatsandhi and WhatsApp booking. Add IPD, lab or pharmacy any time.'],
                            ['marketing', 'Marketing only', 'Listed on Sehatsandhi and the WhatsApp bot, with WhatsApp Pro on your own number and/or your own website. Add the clinic software any time.'],
                          ] as ['software' | 'marketing', string, string][]).map(([k, label, desc]) => {
                            const on = planKind === k
                            return (
                              <button key={k} type="button" onClick={() => chooseKind(k)} style={{
                                textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', padding: '14px 16px', borderRadius: 14, background: on ? '#f3faf6' : '#fff',
                                border: `2px solid ${on ? BIZ.green : '#e9e2d5'}`,
                              }}>
                                <strong style={{ display: 'block', fontSize: 14.5, color: BIZ.ink }}>{label}</strong>
                                <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 4, lineHeight: 1.55 }}>{desc}</span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                      <div style={{ background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, overflow: 'hidden' }}>
                        <ReviewRow label="Service type" value={verticalObj.label} />
                        <ReviewRow label="Business name" value={form.business_name || form.owner_name || '—'} />
                        {!soloDoctor && form.category && (
                          <ReviewRow label="Category" value={form.category === OTHER_CATEGORY ? (form.category_other?.trim() || OTHER_CATEGORY) : form.category} />
                        )}
                        {/* Coverage was never asked for, so it is stated rather
                            than described as a selection — this is the only
                            place a business sees how wide their listing runs
                            before they pay for it. */}
                        <ReviewRow label="Total reach" value={`${num(price.residents)} residents`} />
                        {onCommission
                          ? <ReviewRow label="Plan" value="Free — launch offer" />
                          : <ReviewRow label="Plan" value={quote ? quote.tier_label : flatPlan ? plan.label : (price.topTier?.tier_name ?? '—')} />}
                        {typePriced && (price.lineItems ?? []).map(li => (
                          <ReviewRow key={li.label} label={li.label} value={li.amount < 0 ? `− ${money(-li.amount)}` : money(li.amount)} />
                        ))}
                        {!typePriced && !onCommission && (
                          <>
                            <ReviewRow label="Monthly price" value={`${money(price.monthlyTotal)}/mo`} />
                            {(price.moduleTotal ?? 0) > 0 && (
                              <ReviewRow
                                label="Systems included"
                                value={(price.modules ?? []).map(m => `${m.label} ${money(m.monthly_price)}`).join(' · ')}
                              />
                            )}
                          </>
                        )}
                        {payableToday > 0 && price.tax?.applied && (
                          <>
                            <ReviewRow label="Taxable value" value={`${money(price.total)}`} />
                            {price.tax.interState
                              ? <ReviewRow label={`IGST @ ${price.tax.rate}%`} value={`${money(price.tax.igst)}`} />
                              : <>
                                  <ReviewRow label={`CGST @ ${price.tax.rate / 2}%`} value={`${money(price.tax.cgst)}`} />
                                  <ReviewRow label={`SGST @ ${price.tax.rate / 2}%`} value={`${money(price.tax.sgst)}`} />
                                </>}
                          </>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '20px 22px', background: '#f7f3ea' }}>
                          <span style={{ fontSize: 15, fontWeight: 700, color: BIZ.ink }}>Due today</span>
                          <span style={{ fontSize: 26, fontWeight: 800, color: BIZ.green }}>
                            {money(payableToday)}
                          </span>
                        </div>
                        {!onCommission && price.tax?.applied && (
                          <div style={{ padding: '0 22px 16px', fontSize: 12.5, color: BIZ.mutedWarm, background: '#f7f3ea' }}>
                            Includes {price.tax.rate}% GST. A tax invoice is issued as soon as payment succeeds —
                            we'll WhatsApp you the link and you can download it any time.
                          </div>
                        )}
                      </div>

                      {/* The buyer's own GSTIN. Optional, and only worth showing
                          while we are actually charging GST — without it the
                          18% is a cost to them; with it they claim it back as
                          input credit, so the field pays for itself. */}
                      {!onCommission && price.tax?.applied && (
                        <div style={{ marginTop: 20, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <div style={{ fontSize: 15, fontWeight: 800, color: BIZ.ink, marginBottom: 4 }}>
                            Your GST number <span style={{ fontWeight: 600, color: BIZ.mutedWarm }}>— optional</span>
                          </div>
                          <p style={{ fontSize: 13, color: BIZ.muted, margin: '0 0 12px', lineHeight: 1.6 }}>
                            If your business is GST registered, add it and we will print it on your tax invoice.
                            You can then claim the {money((price.tax?.taxTotal ?? 0))} GST back as
                            input credit. Leave it blank if you are not registered — the price does not change either way.
                          </p>
                          <input
                            value={form.gstin ?? ''}
                            onChange={e => setForm(f => ({ ...f, gstin: e.target.value.toUpperCase().replace(/\s/g, '') }))}
                            maxLength={15}
                            placeholder="22AAAAA0000A1Z5"
                            style={{
                              width: '100%', maxWidth: 280, padding: '11px 13px', borderRadius: 11,
                              border: `2px solid ${gstinState === 'bad' ? '#d94848' : gstinState === 'ok' ? BIZ.green : BIZ.inputBorder}`,
                              fontFamily: 'inherit', fontSize: 15, fontWeight: 700, letterSpacing: '.04em',
                              textTransform: 'uppercase', color: BIZ.ink, background: '#fff',
                            }} />
                          {/* Say which state it implies. A wrong first two digits
                              is the commonest GSTIN typo and it silently changes
                              the tax split between CGST/SGST and IGST. */}
                          {gstinState === 'ok' && (
                            <div style={{ fontSize: 13, color: BIZ.green, fontWeight: 700, marginTop: 8 }}>
                              ✓ Valid{buyerStateName ? ` · registered in ${buyerStateName}` : ''}
                              {price.tax?.interState
                                ? ' · your invoice will show IGST'
                                : ' · your invoice will show CGST + SGST'}
                            </div>
                          )}
                          {gstinState === 'bad' && (
                            <div style={{ fontSize: 13, color: '#d94848', fontWeight: 700, marginTop: 8 }}>
                              That does not look like a valid GSTIN — please check it against your GST certificate.
                            </div>
                          )}
                        </div>
                      )}

                      {/* The term. Drawn only when the plan actually prices terms
                          (migration 0082); a monthly plan shows nothing here and
                          behaves exactly as it did before. Prices come from
                          plan_terms and are totals for the whole term, never a
                          monthly rate to be multiplied. */}
                      {(!onCommission || whatsapp) && shownTerms.length > 0 && (
                        <div style={{ marginTop: 20, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <div style={{ fontSize: 15, fontWeight: 800, color: BIZ.ink, marginBottom: 4 }}>
                            How long would you like to pay for?
                          </div>
                          <p style={{ fontSize: 13, color: BIZ.muted, margin: '0 0 14px', lineHeight: 1.6 }}>
                            Introductory pricing. Paid once, upfront, for the whole term.
                          </p>
                          <div style={{ display: 'grid', gap: 10 }}>
                            {shownTerms.map(t => {
                              const on = t.months === months
                              // 2 Nov 2026: one price per term — the plan (or website) and
                              // WhatsApp together — with the split below and one saving for both.
                              const wa = pkgMode ? 0 : whatsapp ? waPrice(t) : 0
                              const term1 = shownTerms.find(x => x.months === 1)
                              const waSaving = !pkgMode && whatsapp && term1 ? Math.max(0, waPrice(term1) * t.months - wa) : 0
                              const planSaving = quote ? Math.round(quote.monthly * (t.months - factorFor(t.months))) : 0
                              const baseNote = quote ? (planSaving + waSaving > 0 ? `Save ${money(planSaving + waSaving)}` : null) : t.savings_note
                              // The free first month counts inside the year, not on top of it.
                              const saveNote = pkgMode && trialDays > 0 && t.months === 12
                                ? `${baseNote ? baseNote + ' · ' : ''}includes your free first month` : baseNote
                              const planPart = marketing ? 'Website' : 'Plan'
                              return (
                                <label key={t.months} style={{
                                  display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer',
                                  padding: '13px 15px', borderRadius: 13,
                                  border: `2px solid ${on ? BIZ.green : '#e9e2d5'}`,
                                  background: on ? '#f3faf6' : '#fff',
                                }}>
                                  <input
                                    type="radio"
                                    name="plan-term"
                                    checked={on}
                                    onChange={() => setMonths(t.months)}
                                    style={{ width: 18, height: 18, marginTop: 2, accentColor: BIZ.green, cursor: 'pointer' }}
                                  />
                                  <span style={{ flex: 1 }}>
                                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                      <strong style={{ fontSize: 14.5, color: BIZ.ink }}>{t.label ?? termLabel(t.months)}</strong>
                                      <strong style={{ fontSize: 14.5, color: on ? BIZ.green : BIZ.ink, whiteSpace: 'nowrap' }}>
                                        {money(t.price + wa)}
                                      </strong>
                                    </span>
                                    {/* These prices are quoted EX-GST, so the figure
                                        above is not what leaves their account. Saying
                                        so on the option itself — not only in the review
                                        rows further down — is the difference between an
                                        offer and a surprise on the statement. Uses the
                                        same localTax() the quote and the invoice use, so
                                        the three cannot disagree. */}
                                    {(() => {
                                      const tt = localTax(t.price + (whatsapp ? waPrice(t) : 0), tax, form.gstin)
                                      return tt.applied ? (
                                        <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 3 }}>
                                          + {tt.rate}% GST · {money(tt.grandTotal)} payable today
                                        </span>
                                      ) : null
                                    })()}
                                    {wa > 0 && (
                                      <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 3 }}>
                                        {t.price > 0 ? `${planPart} ${money(t.price)} + ` : ''}WhatsApp {waPlan === 'pro' ? 'Pro ' : ''}{money(wa)}
                                      </span>
                                    )}
                                    {saveNote && (
                                      <span style={{ display: 'block', fontSize: 12.5, color: BIZ.green, fontWeight: 700, marginTop: 3 }}>
                                        {saveNote}
                                      </span>
                                    )}
                                  </span>
                                </label>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      {/* WhatsApp add-on (0117). Ticked by default (0119); charged every
                          term while ticked. Messages are extra, from a wallet. */}
                      {typePriced && !pkgMode && (
                        <div style={{ marginTop: 20, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <label style={{ display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
                            <input type="checkbox" checked={whatsapp} onChange={e => setWhatsapp(e.target.checked)}
                              style={{ width: 18, height: 18, marginTop: 2, accentColor: BIZ.green, cursor: 'pointer' }} />
                            <span style={{ flex: 1 }}>
                              <strong style={{ fontSize: 14.5, color: BIZ.ink }}>{marketing ? 'WhatsApp Pro — your own number' : 'Add WhatsApp messaging'}</strong>
                              <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 4, lineHeight: 1.6 }}>
                                Charged every term while you keep it. Untick it if you do not want it.
                              </span>
                            </span>
                          </label>
                          {whatsapp && (
                            <div style={{ display: 'grid', gap: 10, marginTop: 14 }}>
                              {([
                                ['basic', 'WhatsApp Basic', 'From the Sehatsandhi number. Send camp, notice and health-tip messages to patients who agreed to hear from you; each message is paid from a wallet you top up.'],
                                ['pro', 'WhatsApp Pro', 'From your clinic\'s own number, in your clinic\'s name. Welcome messages, prescriptions and bills after each visit, rating requests and follow-up reminders go out automatically. Meta charges your own card for the messages.'],
                              ] as ['basic' | 'pro', string, string][]).filter(([code]) => !marketing || code === 'pro').map(([code, label, desc]) => {
                                const on = waPlan === code
                                return (
                                  <label key={code} style={{
                                    display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer',
                                    padding: '13px 15px', borderRadius: 13,
                                    border: `2px solid ${on ? BIZ.green : '#e9e2d5'}`, background: on ? '#f3faf6' : '#fff',
                                  }}>
                                    <input type="radio" name="wa-plan" checked={on} onChange={() => setWaPlan(code)}
                                      style={{ width: 18, height: 18, marginTop: 2, accentColor: BIZ.green, cursor: 'pointer' }} />
                                    <span style={{ flex: 1 }}>
                                      <span style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                        <strong style={{ fontSize: 14.5, color: BIZ.ink }}>{label}</strong>
                                        <strong style={{ fontSize: 14.5, color: on ? BIZ.green : BIZ.ink, whiteSpace: 'nowrap' }}>
                                          {money(termNow ? (code === 'pro' ? (termNow.whatsapp_pro_price ?? (termNow.whatsapp_price ?? 0) * 2) : (termNow.whatsapp_price ?? 0)) : 0)}
                                          {' '}{termLabel(months).toLowerCase()}
                                        </strong>
                                      </span>
                                      <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 3, lineHeight: 1.6 }}>{desc}</span>
                                    </span>
                                  </label>
                                )
                              })}
                              {waPlan === 'pro' && (
                                <div style={{ background: '#fffaf0', border: '1px solid #f1dfb8', borderRadius: 13, padding: '14px 15px' }}>
                                  <label style={{ fontSize: 13.5, fontWeight: 800, color: BIZ.ink, display: 'block', marginBottom: 6 }}>
                                    The number for WhatsApp Pro
                                  </label>
                                  <input value={proNumber} onChange={e => setProNumber(e.target.value)}
                                    type="tel" inputMode="tel" placeholder="98765 43210" maxLength={16}
                                    style={{
                                      width: '100%', maxWidth: 260, padding: '11px 13px', borderRadius: 11,
                                      border: `2px solid ${proNumber && !proNumberOk ? '#d94848' : proNumberOk ? BIZ.green : BIZ.inputBorder}`,
                                      fontFamily: 'inherit', fontSize: 15, fontWeight: 700, color: BIZ.ink, background: '#fff',
                                    }} />
                                  <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 12.5, color: '#6b5a33', lineHeight: 1.6 }}>
                                    <li><strong>WhatsApp must not be active on this number</strong> — neither WhatsApp nor WhatsApp Business. If it is, delete the WhatsApp account on it first (in WhatsApp: Settings → Account → Delete account).</li>
                                    <li>It must be able to receive an SMS or a call, for Meta's verification code.</li>
                                    <li>Use a number other than the one you registered with above, so your own WhatsApp keeps working.</li>
                                    <li>After payment you connect it from your dashboard in a few minutes. Until then, automatic messages go from the Sehatsandhi number.</li>
                                  </ul>
                                  {proNumberOk && phoneKey(form.phone ?? '') === proDigits && (
                                    <p style={{ fontSize: 12.5, color: '#b45309', margin: '8px 0 0' }}>
                                      This is the number you registered with. If WhatsApp is on it, it cannot be used for Pro until you delete that WhatsApp account.
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Coupon (0117). Checked by the server; takes money off the
                          Sehatsandhi subscription only. */}
                      {typePriced && (price.subscriptionTotal ?? 0) > 0 && (
                        <div style={{ marginTop: 20, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <div style={{ fontSize: 15, fontWeight: 800, color: BIZ.ink, marginBottom: 8 }}>Have a coupon code?</div>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <input value={couponInput} onChange={e => setCouponInput(e.target.value.toUpperCase())}
                              placeholder="e.g. DIWALI30" maxLength={40}
                              style={{ flex: 1, padding: '10px 12px', borderRadius: 10, border: `1px solid ${BIZ.inputBorder}`, fontFamily: 'inherit', fontSize: 14 }} />
                            {couponCode
                              ? <button onClick={() => { setCouponCode(''); setCouponInput('') }} style={btnBack}>Remove</button>
                              : <button onClick={() => setCouponCode(couponInput.trim())} disabled={!couponInput.trim()} style={btnBack}>Apply</button>}
                          </div>
                          {couponCode && price.coupon && (
                            <p style={{ fontSize: 13, color: BIZ.green, fontWeight: 700, margin: '8px 0 0' }}>
                              {price.coupon.label}: − {money(price.coupon.discount)}
                            </p>
                          )}
                          {couponCode && price.couponError && (
                            <p style={{ fontSize: 13, color: '#b42318', margin: '8px 0 0' }}>{price.couponError}</p>
                          )}
                        </div>
                      )}

                      {/* 0334: introduced by a Care Partner? Optional; hidden while the program is off. */}
                      {typePriced && (price.subscriptionTotal ?? 0) > 0 && <PartnerIdField value={partnerCode} onChange={setPartnerCode} />}

                      {/* Clinical systems. Bought per month per business and
                          switched on the moment the payment clears — 0060.
                          NOT multiplied by consultant headcount: a ward system
                          is one system whoever is using it. */}
                      {tiered && coreVertical && !pkgMode && coreAddons.length > 0 && catalogue && (
                        <div style={{ marginTop: 20, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <div style={{ fontSize: 15, fontWeight: 800, color: BIZ.ink, marginBottom: 4 }}>
                            {marketing ? 'Your website' : 'Add to your plan'}
                          </div>
                          <p style={{ fontSize: 13, color: BIZ.muted, margin: '0 0 14px', lineHeight: 1.6 }}>
                            {marketing
                              ? 'Your website, made and hosted for you — on your own domain if you have one, otherwise on Sehatsandhi — with your Facebook and Instagram pages on it.'
                              : <>The OPD system comes with every plan. Tick what else you run — it is switched on as soon
                                as this payment clears, and you can add or drop add-ons later from your dashboard.
                                Two add-ons: {Number(catalogue.settings.bundle2_pct)}% off them; three or more: {Number(catalogue.settings.bundle3_pct)}% off
                                (Social media & website is not part of the bundle).</>}
                          </p>
                          <div style={{ display: 'grid', gap: 10 }}>
                            {coreAddons.map(a => {
                              // 0286: IPD includes the pharmacy.
                              const included = a.code === 'pharmacy' && planAddons.includes('ipd')
                              const on = included || planAddons.includes(a.code)
                              return (
                                <label key={a.code} style={{
                                  display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer',
                                  padding: '13px 15px', borderRadius: 13,
                                  border: `2px solid ${on ? BIZ.green : '#e9e2d5'}`,
                                  background: on ? '#f3faf6' : '#fff',
                                }}>
                                  <input type="checkbox" checked={on} disabled={included}
                                    onChange={() => setPlanAddons(prev => prev.includes(a.code) ? prev.filter(c => c !== a.code) : [...prev, a.code])}
                                    style={{ width: 18, height: 18, marginTop: 2, accentColor: BIZ.green, cursor: 'pointer' }} />
                                  <span style={{ flex: 1 }}>
                                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                      <strong style={{ fontSize: 14.5, color: BIZ.ink }}>{a.label}</strong>
                                      <strong style={{ fontSize: 14.5, color: on ? BIZ.green : BIZ.ink, whiteSpace: 'nowrap' }}>{included ? 'Included with IPD' : `${money(a.monthly_price)}/mo`}</strong>
                                    </span>
                                    {a.description && <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 3, lineHeight: 1.5 }}>{a.description}</span>}
                                    {a.code === 'ipd' && (
                                      <span style={{ display: 'block', fontSize: 12.5, color: BIZ.mutedWarm, marginTop: 3 }}>
                                        {catalogue.settings.ipd_beds_included} beds included · {money(catalogue.settings.ipd_bed_price)}/month a bed beyond
                                      </span>
                                    )}
                                  </span>
                                </label>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      {/* 0348: the extras this package can take, and the number for Patient Connect. */}
                      {pkgMode && (extraRows.length > 0 || marketing) && (
                        <div style={{ marginTop: 20, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <div style={{ fontSize: 15, fontWeight: 800, color: BIZ.ink, marginBottom: 4 }}>{marketing ? 'Your own WhatsApp number' : 'Extras'}</div>
                          {!marketing && (
                            <p style={{ fontSize: 13, color: BIZ.muted, margin: '0 0 14px', lineHeight: 1.6 }}>
                              Tick what you want on top of your package. You can add these later from your dashboard.
                            </p>
                          )}
                          <div style={{ display: 'grid', gap: 10 }}>
                            {extraRows.map(a => {
                              const on = planAddons.includes(a.code)
                              return (
                                <label key={a.code} style={{
                                  display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer', padding: '13px 15px', borderRadius: 13,
                                  border: `2px solid ${on ? BIZ.green : '#e9e2d5'}`, background: on ? '#f3faf6' : '#fff',
                                }}>
                                  <input type="checkbox" checked={on}
                                    onChange={() => setPlanAddons(prev => prev.includes(a.code) ? prev.filter(c => c !== a.code) : [...prev, a.code])}
                                    style={{ width: 18, height: 18, marginTop: 2, accentColor: BIZ.green, cursor: 'pointer' }} />
                                  <span style={{ flex: 1 }}>
                                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                      <strong style={{ fontSize: 14.5, color: BIZ.ink }}>{a.label}</strong>
                                      <strong style={{ fontSize: 14.5, color: on ? BIZ.green : BIZ.ink, whiteSpace: 'nowrap' }}>+ {money(a.price_pkg ?? 0)}/mo</strong>
                                    </span>
                                    {a.description && <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 3, lineHeight: 1.5 }}>{a.description}</span>}
                                  </span>
                                </label>
                              )
                            })}
                          </div>
                          {wantsPro && (
                            <div style={{ background: '#fffaf0', border: '1px solid #f1dfb8', borderRadius: 13, padding: '14px 15px', marginTop: 14 }}>
                              <label style={{ fontSize: 13.5, fontWeight: 800, color: BIZ.ink, display: 'block', marginBottom: 6 }}>
                                The number for your own WhatsApp
                              </label>
                              <input value={proNumber} onChange={e => setProNumber(e.target.value)}
                                type="tel" inputMode="tel" placeholder="98765 43210" maxLength={16}
                                style={{
                                  width: '100%', maxWidth: 260, padding: '11px 13px', borderRadius: 11,
                                  border: `2px solid ${proNumber && !proNumberOk ? '#d94848' : proNumberOk ? BIZ.green : BIZ.inputBorder}`,
                                  fontFamily: 'inherit', fontSize: 15, fontWeight: 700, color: BIZ.ink, background: '#fff',
                                }} />
                              <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 12.5, color: '#6b5a33', lineHeight: 1.6 }}>
                                <li><strong>WhatsApp must not be active on this number</strong> — neither WhatsApp nor WhatsApp Business. If it is, delete the WhatsApp account on it first.</li>
                                <li>It must be able to receive an SMS or a call, for Meta's verification code.</li>
                                <li>Use a number other than the one you registered with, so your own WhatsApp keeps working.</li>
                                <li>After payment you connect it from your dashboard in a few minutes. Until then, messages go from the Sehatsandhi number.</li>
                              </ul>
                            </div>
                          )}
                        </div>
                      )}

                      {/* The free systems — only while the plans by doctors are off. */}
                      {!tiered && !onCommission && vertical !== 'pharmacy' && vertical !== 'ambulance' && vertical !== 'insurance' && careModules.length > 0 && (
                        <div style={{ marginTop: 20, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <div style={{ fontSize: 15, fontWeight: 800, color: BIZ.ink, marginBottom: 4 }}>
                            Which systems do you want? <span style={{ color: BIZ.green }}>Free</span>
                          </div>
                          <p style={{ fontSize: 13, color: BIZ.muted, margin: '0 0 14px', lineHeight: 1.6 }}>
                            Included free with your plan. Tick what you want and it is switched on
                            in your dashboard as soon as this payment clears — you can change your mind later.
                          </p>
                          <div style={{ display: 'grid', gap: 10 }}>
                            {careModules.map(m => {
                              const on = modules.includes(m.code)
                              return (
                                <label key={m.code} style={{
                                  display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer',
                                  padding: '13px 15px', borderRadius: 13,
                                  border: `2px solid ${on ? BIZ.green : '#e9e2d5'}`,
                                  background: on ? '#f3faf6' : '#fff',
                                }}>
                                  <input
                                    type="checkbox"
                                    checked={on}
                                    onChange={() => setModules(prev =>
                                      prev.includes(m.code) ? prev.filter(c => c !== m.code) : [...prev, m.code])}
                                    style={{ width: 18, height: 18, marginTop: 2, accentColor: BIZ.green, cursor: 'pointer' }}
                                  />
                                  <span style={{ flex: 1 }}>
                                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                      <strong style={{ fontSize: 14.5, color: BIZ.ink }}>{m.label}</strong>
                                      <strong style={{ fontSize: 14.5, color: on ? BIZ.green : BIZ.ink, whiteSpace: 'nowrap' }}>
                                        {m.monthly_price > 0 ? `${money(m.monthly_price)}/mo` : 'Free'}
                                      </strong>
                                    </span>
                                    {m.description && (
                                      <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 3, lineHeight: 1.55 }}>
                                        {m.description}
                                      </span>
                                    )}
                                  </span>
                                </label>
                              )
                            })}
                          </div>

                          {/* The arithmetic, spelled out. With GST on, the
                              monthly total is the taxable value and not the
                              amount charged — one "=" across both would be
                              wrong by the tax. */}
                          {!typePriced && (
                          <div style={{ fontSize: 13, color: BIZ.mutedWarm, marginTop: 13, lineHeight: 1.7, borderTop: `1px solid ${BIZ.border}`, paddingTop: 11 }}>
                            Listing {money(price.monthlyTotal - (price.moduleTotal ?? 0))}
                            {(price.moduleTotal ?? 0) > 0 && <> + systems {money(price.moduleTotal ?? 0)}</>}
                            {' = '}{money(price.monthlyTotal)} a month
                            {price.tax?.applied && <> + {price.tax.rate}% GST {money(price.tax.taxTotal)}</>}
                            <br />
                            <strong style={{ color: BIZ.ink, fontSize: 15 }}>
                              {money((price.tax?.applied ? price.tax.grandTotal : price.monthlyTotal))}
                            </strong> payable today, then monthly
                          </div>
                          )}
                        </div>
                      )}

                      {/* Auto-renewal. Ticked by default, as asked — which is only
                          defensible because unticking it is one click here and a
                          toggle in the dashboard afterwards. Unticked means no
                          mandate is taken at all and we remind them instead, by
                          email and on WhatsApp, 15 days before the term ends
                          (migration 0083). */}
                      {payableToday > 0 && (
                        <div style={{ marginTop: 20, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: '20px 22px' }}>
                          <label style={{ display: 'flex', gap: 12, alignItems: 'flex-start', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={autoRenew}
                              onChange={e => setAutoRenew(e.target.checked)}
                              style={{ width: 18, height: 18, marginTop: 2, accentColor: BIZ.green, cursor: 'pointer' }}
                            />
                            <span style={{ flex: 1 }}>
                              <strong style={{ fontSize: 14.5, color: BIZ.ink, display: 'block' }}>
                                Renew automatically
                              </strong>
                              <span style={{ display: 'block', fontSize: 12.5, color: BIZ.muted, marginTop: 4, lineHeight: 1.6 }}>
                                {autoRenew
                                  ? `We will renew for another ${months} months at ${money(price.total)} plus GST when this term ends, and tell you before we charge. You can turn this off at any time from your dashboard.`
                                  : 'We will not charge you again. We will email and WhatsApp you 15 days before your plan ends so you can renew yourself.'}
                              </span>
                            </span>
                          </label>
                        </div>
                      )}

                      {onCommission ? (
                        <>
                          {/* No payment on this plan — so this card and its checkbox
                              are where the commission term is stated and accepted. */}
                          <div style={{ marginTop: 20, background: BIZ.chipBg, border: `1px solid #cfe8dc`, borderRadius: 18, padding: '20px 22px' }}>
                            <div style={{ fontSize: 17, fontWeight: 800, color: BIZ.ink }}>
                              {PARTNER_OFFER.badge}
                            </div>
                            <p style={{ fontSize: 14, color: BIZ.muted, lineHeight: 1.6, margin: '8px 0 0' }}>
                              {PARTNER_OFFER.body} No card is needed.
                            </p>
                            <p style={{ fontSize: 13, color: BIZ.mutedWarm, lineHeight: 1.6, margin: '10px 0 0' }}>
                              {PARTNER_OFFER.later(leadFee)} {verticalObj.commissionNote}
                            </p>
                            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 16, cursor: 'pointer' }}>
                              <input type="checkbox" checked={acceptedTerms}
                                onChange={e => { setAcceptedTerms(e.target.checked); if (e.target.checked) setError('') }}
                                style={{ width: 18, height: 18, accentColor: BIZ.green, marginTop: 1, flex: '0 0 auto', cursor: 'pointer' }} />
                              <span style={{ fontSize: 13.5, color: BIZ.ink, fontWeight: 600, lineHeight: 1.5 }}>
                                I understand listing is free, and that I pay ₹{leadFee} from my prepaid wallet for each lead I choose to accept.
                              </span>
                            </label>
                          </div>
                          <div style={{ marginTop: 20 }}>
                            {/* Chose the WhatsApp add-on: that is paid for today. */}
                            {whatsapp && payableToday > 0 ? (
                              <button onClick={() => { if (!acceptedTerms) { setError('Please tick the box to confirm the partner terms.'); return } payWithRazorpay() }}
                                disabled={submitting || !acceptedTerms || !backendReady}
                                style={{ ...btnPrimary, width: '100%', justifyContent: 'center', display: 'inline-flex', alignItems: 'center', gap: 8, opacity: submitting || !acceptedTerms ? 0.6 : 1 }}>
                                {submitting && <Loader2 className="w-4 h-4 animate-spin" />} Pay {money(payableToday)} with Razorpay
                              </button>
                            ) : (
                              <button onClick={activateOnWhatsApp} disabled={submitting || !acceptedTerms}
                                style={{ ...btnWhatsApp, opacity: submitting || !acceptedTerms ? 0.6 : 1, cursor: submitting || !acceptedTerms ? 'not-allowed' : 'pointer' }}>
                                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <WaGlyph />} Activate on WhatsApp
                              </button>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          {referralAsk && (
                            <ReferralQuestion businessId={referralAsk.id} who={referralAsk}
                              onDone={() => { setReferralAsk(null); payWithRazorpay() }} />
                          )}
                          {trialDays > 0 && !marketing && TRIAL_VERTICALS.includes(vertical) && (
                            <div style={{ marginTop: 20, background: BIZ.chipBg, border: '1px solid #cfe8dc', borderRadius: 18, padding: '20px 22px' }}>
                              <div style={{ fontSize: 17, fontWeight: 800, color: BIZ.ink }}>Your first month is free</div>
                              <p style={{ fontSize: 13.5, color: BIZ.muted, lineHeight: 1.6, margin: '6px 0 14px' }}>
                                {trialDays} days with the plan and add-ons you picked, starting when we approve you. No payment now.
                                Pay after that to carry on; your records are kept either way. WhatsApp messaging and the social media
                                add-on are not part of the free month: pay your full plan at any time and they start that day,
                                with your free days still counting. For new businesses, once per mobile number.
                              </p>
                              <button onClick={startTrial} disabled={submitting} style={{ ...btnPrimary, width: '100%', justifyContent: 'center', display: 'inline-flex', alignItems: 'center', gap: 8, opacity: submitting ? 0.6 : 1 }}>
                                {submitting && <Loader2 className="w-4 h-4 animate-spin" />} Start free month
                              </button>
                              <p style={{ fontSize: 12.5, color: BIZ.mutedWarm, margin: '12px 0 0', textAlign: 'center' }}>Or pay now instead:</p>
                            </div>
                          )}
                          <div className="grid gap-3 sm:grid-cols-2" style={{ marginTop: 20 }}>
                            <button onClick={activateOnWhatsApp} disabled={submitting} style={{ ...btnWhatsApp, opacity: submitting ? 0.6 : 1 }}>
                              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <WaGlyph />} Activate on WhatsApp
                            </button>
                            <button onClick={payWithRazorpay} disabled={submitting || !backendReady} style={{ ...btnPrimary, width: '100%', justifyContent: 'center', display: 'inline-flex', alignItems: 'center', gap: 8, opacity: submitting || !backendReady ? 0.6 : 1 }}>
                              {submitting && <Loader2 className="w-4 h-4 animate-spin" />} Pay with Razorpay
                            </button>
                          </div>
                          {!backendReady && (
                            <p style={{ fontSize: 12.5, color: BIZ.mutedWarm, marginTop: 10 }}>Razorpay checkout activates once the Supabase Edge Functions are deployed. Until then, use “Activate on WhatsApp”.</p>
                          )}
                        </>
                      )}
                    </div>
                    <FooterBar error={error}>
                      <button onClick={prevStep} style={btnBack}>← Back</button>
                      <span />
                    </FooterBar>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Below the wizard, not inside it: this is the page that takes payment,
          so the refund policy and the entity being paid have to be reachable
          from it without leaving the flow. */}
      <SiteFooter />
    </div>
  )
}

// ── small presentational helpers ──
const h3Style: React.CSSProperties = { fontSize: 'clamp(21px,5.2vw,26px)', fontWeight: 800, color: BIZ.ink, margin: '8px 0 6px', letterSpacing: '-.02em' }
const pStyle: React.CSSProperties = { fontSize: 15, color: BIZ.muted, margin: '0 0 26px' }
// minHeight 48 keeps every wizard button a full touch target on phones.
const btnPrimary: React.CSSProperties = { background: BIZ.green, color: '#fff', fontWeight: 800, fontSize: 15, padding: '13px clamp(20px,5vw,28px)', minHeight: 48, borderRadius: 12, border: 'none', cursor: 'pointer', fontFamily: 'inherit' }
const btnBack: React.CSSProperties = { background: '#fff', color: '#3f4a44', fontWeight: 700, fontSize: 15, padding: '13px clamp(18px,4.5vw,24px)', minHeight: 48, borderRadius: 12, border: `1px solid ${BIZ.inputBorder}`, cursor: 'pointer', fontFamily: 'inherit' }
const btnWhatsApp: React.CSSProperties = { background: '#25D366', color: '#fff', fontWeight: 800, fontSize: 15, padding: '13px 20px', minHeight: 48, borderRadius: 12, border: 'none', cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%' }

function StepKicker({ n, of }: { n: number; of: number }) {
  return <div style={{ fontSize: 13, fontWeight: 700, color: BIZ.mutedWarm, letterSpacing: '.06em' }}>STEP {n} OF {of}</div>
}

function FooterBar({ children, error }: { children: React.ReactNode; error?: string }) {
  return (
    <div style={{ paddingTop: 24, borderTop: `1px solid ${BIZ.border}`, marginTop: 24 }}>
      {error && <div style={{ fontSize: 13, color: '#b91c1c', marginBottom: 12 }}>{error}</div>}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>{children}</div>
    </div>
  )
}

function WaGlyph() {
  return <svg viewBox="0 0 24 24" fill="currentColor" style={{ width: 18, height: 18 }}><path d="M12 2a10 10 0 0 0-8.6 15L2 22l5.2-1.4A10 10 0 1 0 12 2Zm5.6 14.2c-.2.6-1.4 1.2-2 1.3-.5.1-1.1.1-1.8-.1-.4-.1-.9-.3-1.6-.6-2.8-1.2-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.8 0-1.3.7-1.9.9-2.2.2-.2.5-.3.7-.3h.5c.2 0 .4 0 .6.5.2.5.7 1.8.8 1.9.1.1.1.3 0 .5l-.5.6-.4.4c-.2.2-.3.4-.1.7.2.3.9 1.4 1.9 2.2 1.3 1 2.3 1.4 2.6 1.5.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l1.7.9c.2.1.4.2.4.3.1.1.1.6-.1 1.2Z" /></svg>
}

function Field({ label, placeholder, value, onChange, type = 'text', inputMode, autoComplete }: {
  label: string; placeholder: string; value?: string; onChange: (v: string) => void
  type?: string; inputMode?: 'text' | 'tel' | 'email' | 'numeric'; autoComplete?: string
}) {
  return (
    <label style={{ display: 'block' }}>
      <span style={{ fontSize: 13, fontWeight: 700, color: '#3f4a44', display: 'block', marginBottom: 7 }}>{label}</span>
      {/* 16px font is required: iOS Safari auto-zooms the page on focus for
          anything smaller, which leaves the user zoomed into the form. */}
      <input value={value || ''} onChange={e => onChange(e.target.value)} placeholder={placeholder}
        type={type} inputMode={inputMode} autoComplete={autoComplete}
        style={{ width: '100%', padding: '12px 14px', border: `1px solid ${BIZ.inputBorder}`, borderRadius: 12, fontSize: 16, fontFamily: 'inherit', outline: 'none', background: '#fdfbf6' }} />
    </label>
  )
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '18px clamp(16px,4vw,22px)', borderBottom: '1px solid #f0ebe0' }}>
      <span style={{ fontSize: 14, color: BIZ.muted, flex: '0 0 auto' }}>{label}</span>
      <span style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink, textAlign: 'right', minWidth: 0, overflowWrap: 'anywhere' }}>{value}</span>
    </div>
  )
}
