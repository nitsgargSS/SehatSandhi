// Shared server-side pricing. Both compute-price (for the UI's live summary) and
// razorpay-order (for the amount actually charged) call this, so the price the
// business sees and the price they pay can never diverge, and neither is ever
// taken from the client.
//
// Two independent questions get answered here:
//
//   1. What do they pay per month?  → the ACTIVE PLAN decides the shape:
//        flat_all_pincodes — one price, however many pincodes they pick
//        flat_per_pincode  — that price for each pincode
//        pincode_tiers     — each pincode priced by its population tier
//      multiplied by the number of months they choose to pay upfront.
//
//   2. Do we also take a commission?  → vertical_billing decides, per vertical,
//      independently of the above. A vertical can pay monthly, a commission,
//      both, or neither. The active plan can suspend commission while it runs.
//
// The vertical is read from the business row whenever a businessId is
// known. The client's hint is only trusted before that row exists, for a quote.
import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { applyGst, extractGst, resolveRecipientState, resolveTaxSettings, TaxBreakdown } from './tax.ts'
import { applyHeadcount, headcountFor } from './headcount.ts'

export type PricingMode = 'flat_all_pincodes' | 'flat_per_pincode' | 'pincode_tiers'

/**
 * A term length that carries its own total, rather than being a monthly rate
 * multiplied out. Introduced by 0082 because the annual launch price (₹10,000
 * for 12 months) is a discount on ₹1,000/month and monthly × months cannot
 * express it.
 */
export interface PlanTerm {
  months: number
  /** Total for the whole term, whole rupees, taxed like the plan says. */
  price: number
  label: string | null
  savings_note: string | null
  /** Almost always false — see the 0082 header. */
  multiplies_headcount: boolean
  /** WhatsApp add-on for this term (0117), whole rupees. Absent on plan_terms. */
  whatsapp_price?: number
  /** 0262: WhatsApp Pro instead — the clinic's own number and automatic messages. */
  whatsapp_pro_price?: number
}

/** One priced line of what is being bought, pre-GST. Copied onto the invoice. */
export interface LineItem {
  label: string
  amount: number
}

export interface ModuleLine {
  code: string
  label: string
  monthly_price: number
}

export interface PriceLine {
  pin_code: string
  area_name: string
  population: number
  tier_number: number
  tier_name: string
  monthly_price: number
}

export interface PricingPlan {
  code: string
  label: string
  description: string | null
  mode: PricingMode
  monthly_price: number | null
  default_months: number
  min_months: number
  max_months: number
  applies_to_verticals: string[] | null
  suspend_commission: boolean
  price_includes_gst: boolean
  /** Consultants covered by the base price, before extra_doctor_price applies. */
  included_doctors: number
  /** ₹/month per consultant beyond included_doctors. Used by base_plus_extra. */
  extra_doctor_price: number
  /** How headcount affects the bill: none | per_doctor | base_plus_extra. */
  doctor_billing: string
}

export interface PriceResult {
  // coverage
  pincodes: string[]
  count: number
  residents: number
  topTier: { tier_number: number; tier_name: string } | null
  breakdown: PriceLine[]

  // which plan produced this quote
  planCode: string | null
  planLabel: string | null
  mode: PricingMode

  // Clinical systems bought alongside the listing. Priced per business per
  // month and NOT multiplied by consultant headcount — see moduleTotal below.
  modules: ModuleLine[]
  moduleTotal: number

  // money
  //
  // WARNING: total is NOT always monthlyTotal × months. When the plan prices the
  // chosen term explicitly (plan_terms, 0082) termPrice wins and total is that
  // figure — ₹10,000 for twelve months of a ₹1,000/month plan. monthlyTotal
  // remains the headline rate worth advertising ("from ₹1,000 a month"), so the
  // two deliberately disagree on a discounted term.
  //
  // `total` is the authority. Anything deriving a charge, an invoice line or a
  // Razorpay amount must read total (or grandTotal after tax) and must never
  // recompute it from monthlyTotal.
  monthlyTotal: number
  months: number
  total: number
  /** The plan_terms price used, or null when priced the old monthly way. */
  termPrice: number | null
  /** Every term on offer, for drawing the choice. Empty on legacy plans. */
  terms: PlanTerm[]
  defaultMonths: number
  minMonths: number
  maxMonths: number

  // headcount — a hospital is billed for its consultants, a solo practice is not
  doctorCount: number
  includedDoctors: number
  extraDoctors: number
  extraDoctorCost: number
  doctorBilling: string
  /** Headcount the coverage price is multiplied by. 1 for everything but per_doctor. */
  doctorMultiplier: number

  // commission, independent of the monthly fee above
  monthlyApplies: boolean
  commissionPercent: number
  commissionBasis: string | null
  commissionSuspended: boolean

  // GST on the term total. `total` above is the pre-tax figure; grandTotal is
  // what the customer actually pays.
  tax: TaxBreakdown
  priceIncludesGst: boolean

  // ── 0117: prices by business type ──
  /** 'type' when vertical_term_prices priced this; 'plan' for the old single plan. */
  pricingSource: 'type' | 'plan'
  /** The Sehatsandhi subscription for the term, before any coupon. */
  subscriptionTotal: number
  whatsappAvailable: boolean
  whatsappSelected: boolean
  whatsappTotal: number
  /** 0262: which WhatsApp plan was priced, when one was selected. */
  whatsappPlan: 'basic' | 'pro'
  /** 0272: the plan by doctors and its add-ons, when the plans are live. Null: the old pricing. */
  plan: PlanQuote | null
  /** 0178: paid in-clinic test add-ons renewed with this term, and their total. */
  addonCodes: string[]
  addonTotal: number
  coupon: { code: string; label: string; discount: number } | null
  couponError: string | null
  lineItems: LineItem[]
}

export interface VerticalBilling {
  vertical: string
  monthlyEnabled: boolean
  commissionEnabled: boolean
  commissionPercent: number
  commissionBasis: string | null
  /** 0117: doctors covered by the subscription, then extraDoctorPrice/month each. */
  includedDoctors?: number
  extraDoctorPrice?: number
}

// Used only when the DB has not been set up yet, so a fresh project still
// prices sanely. Errs toward NOT charging a commission vertical a monthly fee.
const FALLBACK_VERTICALS: Record<string, VerticalBilling> = {
  clinic:    { vertical: 'clinic',    monthlyEnabled: true,  commissionEnabled: false, commissionPercent: 0,  commissionBasis: null },
  hospital:  { vertical: 'hospital',  monthlyEnabled: true,  commissionEnabled: false, commissionPercent: 0,  commissionBasis: null },
  lab:       { vertical: 'lab',       monthlyEnabled: true,  commissionEnabled: false, commissionPercent: 0,  commissionBasis: null },
  pharmacy:  { vertical: 'pharmacy',  monthlyEnabled: true,  commissionEnabled: false, commissionPercent: 0,  commissionBasis: null },
  insurance: { vertical: 'insurance', monthlyEnabled: false, commissionEnabled: false, commissionPercent: 0,  commissionBasis: null },
  ambulance: { vertical: 'ambulance', monthlyEnabled: true,  commissionEnabled: false, commissionPercent: 0,  commissionBasis: null },
}

const FALLBACK_PLAN: PricingPlan = {
  code: 'pincode_tiers', label: 'Pay for reach — priced by pincode', description: null,
  mode: 'pincode_tiers', monthly_price: null,
  default_months: 1, min_months: 1, max_months: 12,
  applies_to_verticals: null, suspend_commission: false, price_includes_gst: false,
  // Headcount pricing off in the fallback: a stale or unreachable plans table
  // must never invent a per-doctor charge nobody agreed to.
  included_doctors: 1, extra_doctor_price: 0, doctor_billing: 'none',
}

/** The plan in force right now: manual override, else the first open plan in the queue. */
export async function resolveActivePlan(supabase: SupabaseClient): Promise<PricingPlan> {
  const { data } = await supabase.from('active_pricing_plan').select('*').maybeSingle()
  const p = data as Record<string, unknown> | null
  if (!p || !p.code) return FALLBACK_PLAN
  return {
    code: String(p.code),
    label: String(p.label ?? p.code),
    description: (p.description as string) ?? null,
    mode: (p.mode as PricingMode) ?? 'pincode_tiers',
    monthly_price: p.monthly_price === null || p.monthly_price === undefined ? null : Number(p.monthly_price),
    default_months: Number(p.default_months ?? 1),
    min_months: Number(p.min_months ?? 1),
    max_months: Number(p.max_months ?? 12),
    applies_to_verticals: (p.applies_to_verticals as string[]) ?? null,
    suspend_commission: Boolean(p.suspend_commission),
    price_includes_gst: Boolean(p.price_includes_gst),
    included_doctors: Number(p.included_doctors ?? 1),
    extra_doctor_price: Number(p.extra_doctor_price ?? 0),
    doctor_billing: String(p.doctor_billing ?? 'none'),
  }
}

/**
 * Billable doctors at a business: its active affiliations in the doctor role.
 *
 * Each business pays for the doctors it advertises, so a visiting consultant at
 * four hospitals counts once for each of them — every one is separately listing,
 * and separately profiting from, that doctor.
 */
export async function resolveDoctorCount(
  supabase: SupabaseClient,
  businessId?: string | null,
): Promise<number> {
  if (!businessId) return 0
  const { data, error } = await supabase.rpc('sehat_business_doctor_count', { p_business_id: businessId })
  if (error || data == null) return 0
  return Number(data) || 0
}

/**
 * Which vertical this request is for, and how that vertical is billed.
 *
 * With a businessId the vertical is read off that row — the client's hint is
 * ignored, so nobody can talk their way onto a cheaper plan. The hint is only
 * used pre-signup, where no money moves.
 *
 * This used to map doctors.speciality through a hardcoded table, because the
 * vertical had nowhere of its own to live and 'PHARMACY' was stored as though it
 * were a medical speciality. It is a column now.
 */
export async function resolveVerticalBilling(
  supabase: SupabaseClient,
  businessId?: string | null,
  verticalHint?: string | null,
): Promise<VerticalBilling> {
  let vertical: string | null = null

  if (businessId) {
    const { data: biz } = await supabase
      .from('businesses').select('vertical').eq('id', businessId).maybeSingle()
    vertical = (biz as { vertical?: string } | null)?.vertical ?? null
  }
  if (!vertical && verticalHint) vertical = String(verticalHint)
  if (!vertical) vertical = 'clinic'

  const { data: row } = await supabase
    .from('vertical_billing')
    .select('vertical, monthly_enabled, commission_enabled, commission_percent, commission_basis, included_doctors, extra_doctor_price')
    .eq('vertical', vertical)
    .eq('is_active', true)
    .maybeSingle()

  if (row) {
    const r = row as {
      vertical: string
      monthly_enabled: boolean | null
      commission_enabled: boolean | null
      commission_percent: number | string | null
      commission_basis: string | null
      included_doctors?: number | null
      extra_doctor_price?: number | null
    }
    return {
      vertical: r.vertical,
      monthlyEnabled: r.monthly_enabled !== false,
      commissionEnabled: Boolean(r.commission_enabled),
      commissionPercent: Number(r.commission_percent ?? 0),
      commissionBasis: r.commission_basis,
      includedDoctors: Number(r.included_doctors ?? 0),
      extraDoctorPrice: Number(r.extra_doctor_price ?? 0),
    }
  }
  return FALLBACK_VERTICALS[vertical] ?? FALLBACK_VERTICALS.clinic
}

/** Clamp a requested term to what the plan allows. Never trust the client's months. */
export function clampMonths(plan: PricingPlan, requested?: number | null): number {
  // Falls back to the SHORTEST term, not default_months. default_months only
  // badges one option as best value in the picker (see migration 0010); using it
  // here would let an admin's marketing highlight decide how many months a
  // business is charged for when the client sends nothing — the amount charged
  // must never exceed what was explicitly asked for.
  const n = Number.isFinite(requested) && (requested as number) > 0
    ? Math.floor(requested as number)
    : plan.min_months
  return Math.min(plan.max_months, Math.max(plan.min_months, n))
}

/** The enabled terms for a plan, cheapest-sequenced first. Empty on legacy plans. */
export async function resolvePlanTerms(
  supabase: SupabaseClient,
  planCode: string | null,
): Promise<PlanTerm[]> {
  if (!planCode) return []
  const { data, error } = await supabase
    .from('plan_terms')
    .select('months, price, label, savings_note, multiplies_headcount, sequence')
    .eq('plan_code', planCode)
    .eq('is_enabled', true)
    .order('sequence')
    .order('months')
  // A plan priced the old way has no rows, and so does a database where 0082
  // has not been applied. Both mean "price it monthly", so a failure here must
  // not take the quote down with it.
  if (error) return []
  return (data ?? []).map((t: Record<string, unknown>) => ({
    months: Number(t.months),
    price: Number(t.price),
    label: (t.label as string) ?? null,
    savings_note: (t.savings_note as string) ?? null,
    multiplies_headcount: Boolean(t.multiplies_headcount),
  }))
}

/**
 * Snap a requested term to one that is actually on offer.
 *
 * clampMonths would happily return 9 for a plan whose bounds are 6..12, and
 * there is no ₹ figure for nine months — the buyer would be quoted a term that
 * does not exist. With terms present the answer must be one of them, so an
 * unrecognised request falls back to the SHORTEST, for the same reason
 * clampMonths does: never charge for more than was asked for.
 */
export function resolveTermMonths(
  plan: PricingPlan,
  terms: PlanTerm[],
  requested?: number | null,
): number {
  if (!terms.length) return clampMonths(plan, requested)
  const asked = Number.isFinite(requested) ? Math.floor(requested as number) : NaN
  const hit = terms.find((t) => t.months === asked)
  if (hit) return hit.months
  return terms.reduce((min, t) => (t.months < min ? t.months : min), terms[0].months)
}

/**
 * Turn the codes a buyer ticked into priced lines.
 *
 * The PRICE comes from the database every time, never from the request — the
 * client sends codes and nothing else, so a tampered payload can select a
 * different module but never a different amount. Unknown codes and disabled
 * ones fall out silently, which is what should happen when a module is retired
 * while somebody has the wizard open.
 */
export async function resolveModules(
  supabase: SupabaseClient,
  requested?: string[] | null,
): Promise<ModuleLine[]> {
  const codes = Array.from(new Set(
    (requested ?? []).filter((c): c is string => typeof c === 'string' && c.length < 40),
  ))
  if (!codes.length) return []

  const { data } = await supabase
    .from('care_modules')
    .select('code, label, monthly_price')
    .in('code', codes)
    .eq('is_enabled', true)
    .order('sequence')

  return (data ?? []).map((m: { code: string; label: string; monthly_price: number }) => ({
    code: m.code,
    label: m.label,
    monthly_price: Number(m.monthly_price ?? 0),
  }))
}

// ── 0272: plans by doctors, and add-ons ─────────────────────────────────────
export interface PlanQuoteLine { kind: 'plan' | 'doctors' | 'staff' | 'addon' | 'bundle' | 'beds'; code?: string; label: string; monthly: number; amount: number }
export interface PlanQuote {
  live: boolean; family: string; tier: string; tier_label: string
  doctors: number; doctors_included: number; staff: number; staff_included: number; beds: number
  addons: string[]; bundle_pct: number; monthly: number; months: number; factor: number
  lines: PlanQuoteLine[]; total: number
  /** 0348: 'packages' for a business on the simple price list (legacy ones have none). */
  model?: string; package?: string; extras?: string[]
}

/** The plan quote (sehat_plan_quote), or null when the plans are not live or do not price this business type. */
export async function resolvePlanQuote(supabase: SupabaseClient, q: {
  businessId: string | null; months: number; vertical: string; addons: string[] | null
  doctors: number | null; staff: number | null; beds: number | null; labKind: string | null
  /** 0309: 'marketing' quotes a clinic without the OPD plan; null = the business's own. */
  planKind?: 'software' | 'marketing' | null
  /** 0348: 'clinic' | 'clinic_plus' | 'hospital' on the simple price list; null = from the business or its add-ons. */
  pkg?: string | null
}): Promise<PlanQuote | null> {
  // A renewal with no choice sent prices what the owner chose to renew (null: what is on now).
  let addons = q.addons
  if (addons === null && q.businessId) {
    const { data: b } = await supabase.from('businesses').select('renewal_plan_addons').eq('id', q.businessId).maybeSingle()
    addons = (b?.renewal_plan_addons as string[] | null) ?? null
  }
  const { data, error } = await supabase.rpc('sehat_plan_quote', {
    p_business: q.businessId, p_months: q.months, p_addons: addons, p_vertical: q.vertical,
    p_doctors: q.doctors, p_staff: q.staff, p_beds: q.beds, p_lab_kind: q.labKind, p_kind: q.planKind ?? null,
    p_package: ['clinic', 'clinic_plus', 'hospital'].includes(String(q.pkg)) ? q.pkg : null,
  })
  // Missing function (0272 not applied) or not live: the old pricing.
  if (error || !data || !(data as PlanQuote).live) return null
  const d = data as PlanQuote
  return { ...d, monthly: Number(d.monthly), total: Number(d.total), lines: (d.lines ?? []).map(l => ({ ...l, monthly: Number(l.monthly), amount: Number(l.amount) })) }
}

/** A type's own price list (0117). Empty = price it the old way, off the plan. */
export async function resolveTypeTerms(supabase: SupabaseClient, vertical: string): Promise<PlanTerm[]> {
  const { data, error } = await supabase
    .from('vertical_term_prices')
    .select('*')
    .eq('vertical', vertical)
    .eq('is_enabled', true)
    .order('months')
  // Missing table (0117 not applied) means the old way, not an outage.
  if (error) return []
  const rows = (data ?? []) as { months: number; subscription_price: number; whatsapp_price: number; whatsapp_pro_price?: number | null; label: string | null }[]
  const monthly = rows.find(r => r.months === 1)?.subscription_price ?? 0
  return rows.map(r => {
    const saving = monthly * r.months - r.subscription_price
    return {
      months: r.months,
      price: Number(r.subscription_price),
      label: r.label,
      savings_note: r.months > 1 && saving > 0 ? `Save ₹${saving.toLocaleString('en-IN')}` : null,
      multiplies_headcount: false,
      whatsapp_price: Number(r.whatsapp_price),
      // 0262: twice Basic where no Pro price has been set.
      whatsapp_pro_price: r.whatsapp_pro_price != null ? Number(r.whatsapp_pro_price) : Number(r.whatsapp_price) * 2,
    }
  })
}

/**
 * Check a coupon and work out what it takes off the SUBSCRIPTION (decided
 * 25 Sep 2026: never the WhatsApp fee, the doctor extra or GST).
 *
 *   percentage   — that percent of the subscription; with duration_months, only
 *                  for that many of the term's months
 *   fixed_amount — that many rupees, at most the subscription
 *   free_months  — that many months of the term free, pro rata
 *
 *   applies_to first_payment  — only a business's first paid listing payment
 *              first_n_months — only within duration_months of registering
 *              ongoing        — any payment
 *
 * One redemption per business per code. The use is counted by fulfilment once
 * the money arrives, not here — a quote costs nothing.
 */
export async function resolveCoupon(
  supabase: SupabaseClient,
  rawCode: string | null | undefined,
  ctx: { businessId: string | null; subscription: number; months: number },
): Promise<{ coupon: { code: string; label: string; discount: number } | null; error: string | null }> {
  const code = (rawCode ?? '').trim().toUpperCase()
  if (!code) return { coupon: null, error: null }
  const { data: c } = await supabase.from('discount_codes').select('*').ilike('code', code).maybeSingle()
  const row = c as Record<string, unknown> | null
  if (!row || !row.is_active) return { coupon: null, error: 'That coupon code is not valid.' }
  const today = new Date().toISOString().slice(0, 10)
  if (row.valid_from && String(row.valid_from) > today) return { coupon: null, error: 'That coupon is not active yet.' }
  if (row.valid_until && String(row.valid_until) < today) return { coupon: null, error: 'That coupon has expired.' }
  if (row.max_uses != null && Number(row.current_uses ?? 0) >= Number(row.max_uses)) {
    return { coupon: null, error: 'That coupon has been fully used.' }
  }

  const appliesTo = String(row.applies_to ?? 'first_payment')
  const duration = row.duration_months == null ? null : Number(row.duration_months)
  if (ctx.businessId) {
    const { count: usedByMe } = await supabase.from('payments')
      .select('id', { count: 'exact', head: true })
      .eq('business_id', ctx.businessId).eq('status', 'paid').ilike('coupon_code', code)
    if ((usedByMe ?? 0) > 0) return { coupon: null, error: 'You have already used this coupon.' }
    if (appliesTo === 'first_payment') {
      const { count: paid } = await supabase.from('payments')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', ctx.businessId).eq('status', 'paid').eq('type', 'listing')
      if ((paid ?? 0) > 0) return { coupon: null, error: 'This coupon is only for a first payment.' }
    }
    if (appliesTo === 'first_n_months' && duration) {
      const { data: b } = await supabase.from('businesses').select('created_at').eq('id', ctx.businessId).maybeSingle()
      const since = b ? new Date(String((b as { created_at: string }).created_at)) : new Date()
      const limit = new Date(since); limit.setMonth(limit.getMonth() + duration)
      if (limit < new Date()) return { coupon: null, error: `This coupon was for the first ${duration} months only.` }
    }
  }

  const value = Number(row.discount_value ?? 0)
  const type = String(row.discount_type)
  const sub = ctx.subscription
  let discount = 0
  let label = code
  if (type === 'percentage') {
    const pct = Math.min(100, Math.max(0, value))
    const share = duration && appliesTo !== 'first_n_months' ? Math.min(duration, ctx.months) / ctx.months : 1
    discount = sub * (pct / 100) * share
    label = `${code} — ${pct}% off${share < 1 ? ` for ${duration} month${duration === 1 ? '' : 's'}` : ''}`
  } else if (type === 'fixed_amount') {
    discount = Math.min(Math.max(0, value), sub)
    label = `${code} — ₹${Math.round(value).toLocaleString('en-IN')} off`
  } else if (type === 'free_months') {
    const free = Math.min(Math.max(0, Math.floor(value)), ctx.months)
    discount = sub * free / ctx.months
    label = `${code} — ${free} month${free === 1 ? '' : 's'} free`
  }
  // Whole rupees: an invoice line of ₹3,333.33 off reads like an error.
  discount = Math.round(Math.min(discount, sub))
  if (discount <= 0) return { coupon: null, error: 'That coupon does not apply to this plan.' }
  return { coupon: { code, label, discount }, error: null }
}

export async function computePrice(
  supabase: SupabaseClient,
  rawPincodes: string[],
  businessId?: string | null,
  verticalHint?: string | null,
  requestedMonths?: number | null,
  doctorCountHint?: number | null,
  /** care_modules codes the buyer ticked. Unknown or disabled codes are ignored. */
  requestedModules?: string[] | null,
  /** 0117: the WhatsApp add-on and a coupon code. */
  extra: {
    whatsapp?: boolean | null; couponCode?: string | null; whatsappPlan?: 'basic' | 'pro' | null
    /** 0272: the add-ons chosen (ipd, pathology, diagnostics, pharmacy); null = what is on now. */
    planAddons?: string[] | null
    /** 0272: before there is a business — staff, beds and a lab's kind, for the quote only. */
    staffHint?: number | null; bedsHint?: number | null; labKind?: string | null
    /** 0309: the marketing plan (no OPD plan) or the OPD plan; null = the business's own. */
    planKind?: 'software' | 'marketing' | null
    /** 0348: the package chosen at signup or renewal. */
    pkg?: string | null
  } = {},
): Promise<PriceResult> {
  const [plan, vb, taxSettings, recipientState, resolvedCount, tickedModules] = await Promise.all([
    resolveActivePlan(supabase),
    resolveVerticalBilling(supabase, businessId, verticalHint),
    resolveTaxSettings(supabase),
    resolveRecipientState(supabase, businessId),
    resolveDoctorCount(supabase, businessId),
    resolveModules(supabase, requestedModules),
  ])
  // 0189/0191/0192: a pharmacy, ambulance service or insurance advisor has no OPD or IPD to buy — whatever was ticked is dropped,
  // and the businesses trigger keeps both switched off regardless.
  const moduleLines = ['pharmacy', 'ambulance', 'insurance'].includes(vb.vertical) ? [] : tickedModules

  // With a listing, the headcount comes from the database and the client cannot
  // influence it — that is the number charged. Without one, a hospital is still
  // filling in the wizard and has no row to count, so the quote uses what they
  // have typed. Same shape as verticalHint: display-only, ignored the moment a
  // businessId resolves, and never able to decide an amount charged.
  // Restricted to the hospital vertical. A solo practice has no consultants to
  // count, and without this guard a crafted request could inflate its own quote
  // — harmless to the amount charged, which always comes from the database, but
  // it would show a doctor a price that is not theirs.
  const doctorCount = businessId
    ? resolvedCount
    : (vb.vertical === 'hospital'
        ? Math.max(0, Math.floor(Number(doctorCountHint) || 0))
        : 0)

  // Terms depend on which plan resolved, so this cannot join the Promise.all
  // above. One indexed lookup on a two-row table.
  // A type's own price list wins over the single plan (0117).
  const typeTerms = await resolveTypeTerms(supabase, vb.vertical)
  const byType = typeTerms.length > 0
  const terms = byType ? typeTerms : await resolvePlanTerms(supabase, plan.code)
  const months = resolveTermMonths(plan, terms, requestedMonths)
  const term = terms.find((t) => t.months === months) ?? null

  // Does the monthly fee apply to this vertical at all? Two gates: the plan must
  // cover the vertical, and the vertical must be on monthly billing — unless the
  // plan is a flat offer that explicitly suspends commission, which is what
  // "₹1,000 for everyone" means.
  const planCoversVertical = !plan.applies_to_verticals
    || plan.applies_to_verticals.includes(vb.vertical)
  const flatPlan = plan.mode !== 'pincode_tiers'
  const monthlyApplies = byType
    ? (term?.price ?? 0) > 0
    : planCoversVertical && (vb.monthlyEnabled || (flatPlan && plan.suspend_commission))

  // By type, commission is exactly what admin set for the type.
  const commissionSuspended = !byType && plan.suspend_commission && planCoversVertical
  const commissionPercent = vb.commissionEnabled && !commissionSuspended ? vb.commissionPercent : 0
  const commissionBasis = commissionPercent > 0 ? vb.commissionBasis : null

  // Headcount terms come from _shared/headcount.ts, which the wizard and the
  // clinic dashboard also use — the three used to compute this separately, and
  // one of them went on quoting the superseded model.
  const hc = headcountFor(plan, doctorCount)
  // By type: included doctors free, then a flat extra per doctor per month.
  const typeExtraDoctors = byType ? Math.max(0, doctorCount - (vb.includedDoctors ?? 0)) : 0
  const typeExtraCost = byType ? typeExtraDoctors * (vb.extraDoctorPrice ?? 0) : 0
  const doctorMultiplier = byType ? 1 : hc.multiplier
  const extraDoctors = byType ? typeExtraDoctors : hc.extraDoctors
  const extraDoctorCost = byType ? typeExtraCost : hc.extraCost

  const planFields = {
    planCode: plan.code,
    planLabel: plan.label,
    mode: plan.mode,
    months,
    terms,
    termPrice: term ? term.price : null,
    defaultMonths: plan.default_months,
    minMonths: plan.min_months,
    maxMonths: plan.max_months,
    monthlyApplies,
    commissionPercent,
    commissionBasis,
    commissionSuspended,
    doctorCount,
    includedDoctors: byType ? (vb.includedDoctors ?? 0) : plan.included_doctors,
    extraDoctors,
    extraDoctorCost,
    doctorBilling: byType ? ((vb.extraDoctorPrice ?? 0) > 0 ? 'base_plus_extra' : 'none') : plan.doctor_billing,
    doctorMultiplier,
  }

  const pincodes = [...new Set(rawPincodes.map(String))]
  if (!pincodes.length) {
    return {
      pincodes: [], count: 0, residents: 0, topTier: null, breakdown: [],
      // Pre-existing omission, caught when this file was first type-checked:
      // PriceResult requires both, and leaving them undefined crashes any
      // caller that maps over priced.modules for a quote with no pincodes yet.
      modules: [], moduleTotal: 0,
      monthlyTotal: 0, total: 0,
      tax: applyGst(0, taxSettings, recipientState),
      priceIncludesGst: plan.price_includes_gst,
      pricingSource: byType ? 'type' : 'plan',
      subscriptionTotal: 0, whatsappAvailable: byType, whatsappSelected: false, whatsappTotal: 0, whatsappPlan: 'basic', plan: null,
      addonCodes: [], addonTotal: 0,
      coupon: null, couponError: null, lineItems: [],
      ...planFields,
    }
  }

  const { data: areas, error: aErr } = await supabase
    .from('service_areas')
    .select('pin_code, area_name, population, tier_number')
    .in('pin_code', pincodes)
    .eq('is_active', true)
  if (aErr) throw new Error(`service_areas: ${aErr.message}`)

  const tierNums = [...new Set((areas ?? []).map((a: { tier_number: number }) => a.tier_number))]
  const { data: tiers, error: tErr } = await supabase
    .from('pricing_tiers')
    .select('tier_number, tier_name, monthly_price')
    .in('tier_number', tierNums.length ? tierNums : [-1])
  if (tErr) throw new Error(`pricing_tiers: ${tErr.message}`)

  const tierByNum = new Map(
    (tiers ?? []).map((t: { tier_number: number; tier_name: string; monthly_price: number }) => [t.tier_number, t]),
  )

  // Per-business negotiated price. business_pricing_overrides is a flat
  // custom_monthly_price per business (not the per-tier shape schema.sql
  // describes — that version was never applied), so this overrides the whole
  // monthly total rather than individual tier prices. Applies under any mode: a
  // negotiated price is negotiated regardless of how the list price is derived.
  let customMonthly: number | null = null
  if (businessId) {
    const { data: ov } = await supabase
      .from('business_pricing_overrides')
      .select('custom_monthly_price, valid_from, valid_until')
      .eq('business_id', businessId)
      .eq('is_active', true)
    const today = new Date().toISOString().slice(0, 10)
    const live = (ov ?? []).find((o: { custom_monthly_price: number | null; valid_from: string | null; valid_until: string | null }) =>
      o.custom_monthly_price != null
      && (!o.valid_from || o.valid_from <= today)
      && (!o.valid_until || o.valid_until >= today))
    if (live) customMonthly = Number((live as { custom_monthly_price: number }).custom_monthly_price)
  }

  const flatPerPincode = plan.mode === 'flat_per_pincode' ? (plan.monthly_price ?? 0) : null

  let residents = 0
  let tierSum = 0
  let topTier: { tier_number: number; tier_name: string; monthly_price: number } | null = null

  const breakdown: PriceLine[] = (areas ?? []).map(
    (a: { pin_code: string; area_name: string; population: number | null; tier_number: number }) => {
      const tier = tierByNum.get(a.tier_number)
      const tierPrice = tier?.monthly_price ?? 0

      // What this single line costs under the active mode. Under
      // flat_all_pincodes coverage is free per line — the listing is one price —
      // so the line shows ₹0 rather than a number nobody is charged.
      let linePrice = 0
      if (monthlyApplies) {
        if (plan.mode === 'pincode_tiers') linePrice = tierPrice
        else if (flatPerPincode !== null) linePrice = flatPerPincode
      }

      if (monthlyApplies && plan.mode === 'pincode_tiers') tierSum += tierPrice
      residents += a.population ?? 0

      if (plan.mode === 'pincode_tiers' && monthlyApplies
          && (!topTier || tierPrice > topTier.monthly_price)) {
        topTier = {
          tier_number: a.tier_number,
          tier_name: tier?.tier_name ?? `Tier ${a.tier_number}`,
          monthly_price: tierPrice,
        }
      }

      return {
        pin_code: a.pin_code,
        area_name: a.area_name,
        population: a.population ?? 0,
        tier_number: a.tier_number,
        tier_name: tier?.tier_name ?? `Tier ${a.tier_number}`,
        monthly_price: linePrice,
      }
    },
  )

  let monthlyTotal = 0
  if (monthlyApplies) {
    if (customMonthly !== null) monthlyTotal = customMonthly
    else if (plan.mode === 'flat_all_pincodes') monthlyTotal = plan.monthly_price ?? 0
    else if (plan.mode === 'flat_per_pincode') monthlyTotal = (plan.monthly_price ?? 0) * breakdown.length
    else monthlyTotal = tierSum

    // Consultants past the included headcount. Added after the coverage price,
    // not folded into it, so the invoice can show "reach" and "consultants" as
    // separate lines — a hospital querying its bill is almost always querying
    // the headcount rather than the pincodes.
    //
    // A negotiated customMonthly is deliberately left alone by both models: it
    // is a whole-price agreement, and silently scaling or adding to it would
    // break the deal that was struck.
    if (customMonthly === null) monthlyTotal = applyHeadcount(monthlyTotal, hc)
  }

  // AFTER applyHeadcount, and that ordering is the whole point. A ward system
  // is one system whether three consultants use it or nine, so multiplying it
  // by headcount would quote a nine-doctor hospital ninety thousand a month for
  // IPD. Added to a negotiated customMonthly too: that agreement was about
  // coverage, and a module bought later is a separate thing being bought.
  const moduleTotal = moduleLines.reduce((sum, m) => sum + m.monthly_price, 0)
  monthlyTotal += moduleTotal

  // What the term actually costs.
  //
  // With a plan_terms row the price is the row, not the arithmetic: ₹10,000 for
  // twelve months, never ₹1,000 × 12. Charged as written and NOT multiplied by
  // consultant headcount unless the term says so, because an offer sold as
  // "₹6,000 for 6 months" cannot quietly become ₹54,000 for a nine-consultant
  // hospital — the same reasoning that keeps the care modules off the multiplier.
  //
  // A negotiated customMonthly still wins: that is a struck deal about this one
  // business, and a list-price term must not override it.
  //
  // Modules are added per month on top either way. They are ₹0 since 0082, so
  // this contributes nothing today, but a term price should not silently swallow
  // a module that is given a price again later.
  let termTotal: number
  let subscriptionTotal = 0
  let whatsappTotal = 0
  let couponRes: { coupon: { code: string; label: string; discount: number } | null; error: string | null } =
    { coupon: null, error: null }
  const lineItems: LineItem[] = []
  // 0157: a clinic given WhatsApp free is never charged the fee, even with it ticked.
  let waComplimentary = false
  if (byType && extra.whatsapp && businessId) {
    const { data: wa } = await supabase.from('business_wa_accounts')
      .select('complimentary').eq('business_id', businessId).maybeSingle()
    waComplimentary = Boolean((wa as { complimentary?: boolean } | null)?.complimentary)
  }
  let whatsappSelected = byType && Boolean(extra.whatsapp) && !waComplimentary
  let waPlan: 'basic' | 'pro' = extra.whatsappPlan === 'pro' ? 'pro' : 'basic'

  // 0178: the paid in-clinic test add-ons this business keeps renew with the
  // plan, at today's price per month × the term's months.
  let addons: { code: string; label: string; monthly: number }[] = []
  if (byType && businessId) {
    const { data: bz } = await supabase.from('businesses').select('renewal_addons').eq('id', businessId).maybeSingle()
    const codes = ((bz as { renewal_addons?: string[] } | null)?.renewal_addons ?? [])
    if (codes.length) {
      const { data: ap } = await supabase.from('addon_prices').select('code, label, monthly_price, is_enabled').in('code', codes)
      addons = ((ap ?? []) as { code: string; label: string; monthly_price: number; is_enabled: boolean }[])
        .filter(a => a.is_enabled && Number(a.monthly_price) > 0)
        .map(a => ({ code: a.code, label: a.label, monthly: Number(a.monthly_price) }))
    }
  }
  let addonTotal = 0

  // 0272: plans by doctors, staff and beds, with paid add-ons — once switched on.
  let planQuote: PlanQuote | null = null
  if (byType) {
    planQuote = await resolvePlanQuote(supabase, {
      businessId: businessId ?? null, months, vertical: vb.vertical,
      addons: extra.planAddons ?? null,
      doctors: businessId ? null : Math.max(0, Math.floor(Number(doctorCountHint) || 0)) || null,
      staff: businessId ? null : (extra.staffHint ?? null), beds: businessId ? null : (extra.bedsHint ?? null),
      labKind: extra.labKind ?? null, planKind: extra.planKind ?? null, pkg: extra.pkg ?? null,
    })
  }

  // 0348: on the simple price list WhatsApp is not a separate purchase. Every
  // package includes the shared number (the 200 free messages a month, then the
  // wallet); Patient Connect, an extra, is the own number — Pro — and its price is
  // already a line of the quote, so no WhatsApp fee is added on top.
  const packagesModel = Boolean(byType && planQuote && planQuote.model === 'packages')
  if (packagesModel && planQuote) {
    whatsappSelected = true
    waPlan = planQuote.extras?.includes('connect') ? 'pro' : 'basic'
  }

  if (byType && planQuote) {
    // The plan (and extra doctors and staff) is the subscription — a negotiated
    // price still wins, and the coupon touches only this; the add-ons follow.
    const termName = termLabel(months)
    const subLines = planQuote.lines.filter(l => l.kind !== 'addon' && l.kind !== 'bundle')
    const addonLines = planQuote.lines.filter(l => l.kind === 'addon' || l.kind === 'bundle')
    subscriptionTotal = customMonthly !== null ? customMonthly * months : subLines.reduce((t, l) => t + l.amount, 0)
    addonTotal = addonLines.reduce((t, l) => t + l.amount, 0)
    whatsappTotal = packagesModel || !whatsappSelected ? 0 : waPlan === 'pro' ? (term?.whatsapp_pro_price ?? 0) : (term?.whatsapp_price ?? 0)
    couponRes = await resolveCoupon(supabase, extra.couponCode, { businessId: businessId ?? null, subscription: subscriptionTotal, months })
    const discount = couponRes.coupon?.discount ?? 0
    if (customMonthly !== null) lineItems.push({ label: `Sehatsandhi subscription (agreed price) — ${termName}`, amount: subscriptionTotal })
    else for (const l of subLines) if (l.amount !== 0) lineItems.push({ label: `${l.label} — ${termName}`, amount: l.amount })
    for (const l of addonLines) if (l.amount !== 0) lineItems.push({ label: `${l.label} — ${termName}`, amount: l.amount })
    if (whatsappTotal > 0) lineItems.push({
      label: waPlan === 'pro'
        ? `WhatsApp Pro — own number and automatic messages — ${termName}`
        : `WhatsApp Business Verification & Activation Fee — ${termName}`,
      amount: whatsappTotal,
    })
    if (discount > 0 && couponRes.coupon) lineItems.push({ label: `Coupon ${couponRes.coupon.label}`, amount: -discount })
    termTotal = Math.max(0, subscriptionTotal + addonTotal + whatsappTotal - discount)
  } else if (byType) {
    // Subscription for the term (a negotiated price still wins), the doctor
    // extra, any modules, the WhatsApp add-on if chosen, less the coupon — which
    // only ever touches the subscription.
    subscriptionTotal = customMonthly !== null ? customMonthly * months : (term?.price ?? 0)
    const doctorTotal = typeExtraCost * months
    const moduleTermTotal = moduleTotal * months
    whatsappTotal = !whatsappSelected ? 0 : waPlan === 'pro' ? (term?.whatsapp_pro_price ?? 0) : (term?.whatsapp_price ?? 0)
    couponRes = await resolveCoupon(supabase, extra.couponCode, { businessId: businessId ?? null, subscription: subscriptionTotal, months })
    const discount = couponRes.coupon?.discount ?? 0

    const termName = termLabel(months)
    if (subscriptionTotal > 0) lineItems.push({ label: `Sehatsandhi subscription — ${termName}`, amount: subscriptionTotal })
    if (doctorTotal > 0) lineItems.push({ label: `Additional doctors — ${typeExtraDoctors} × ₹${vb.extraDoctorPrice}/month × ${months}`, amount: doctorTotal })
    if (moduleTermTotal > 0) lineItems.push({ label: `Clinical systems — ${termName}`, amount: moduleTermTotal })
    if (whatsappTotal > 0) lineItems.push({
      label: waPlan === 'pro'
        ? `WhatsApp Pro — own number and automatic messages — ${termName}`
        : `WhatsApp Business Verification & Activation Fee — ${termName}`,
      amount: whatsappTotal,
    })
    for (const a of addons) {
      lineItems.push({ label: `${a.label} add-on — ₹${a.monthly}/month × ${months}`, amount: a.monthly * months })
      addonTotal += a.monthly * months
    }
    if (discount > 0 && couponRes.coupon) lineItems.push({ label: `Coupon ${couponRes.coupon.label}`, amount: -discount })

    termTotal = Math.max(0, subscriptionTotal + doctorTotal + moduleTermTotal + whatsappTotal + addonTotal - discount)
  } else if (term && customMonthly === null && monthlyApplies) {
    const base = term.multiplies_headcount ? applyHeadcount(term.price, hc) : term.price
    termTotal = base + moduleTotal * months
  } else {
    termTotal = monthlyTotal * months
  }
  // The headline monthly rate: by type, the type's 1-month subscription.
  if (byType) monthlyTotal = planQuote ? planQuote.monthly : typeTerms.find(t => t.months === 1)?.price ?? Math.round(subscriptionTotal / months)
  if (!byType) {
    subscriptionTotal = termTotal
    if (termTotal > 0) lineItems.push({ label: `Business listing services — ${months} month${months === 1 ? '' : 's'}`, amount: termTotal })
  }

  // Tax applies to the whole term, not one month, since the term is what gets
  // charged and invoiced in a single transaction.
  const tax = plan.price_includes_gst
    ? extractGst(termTotal, taxSettings, recipientState)
    : applyGst(termTotal, taxSettings, recipientState)

  return {
    pincodes: breakdown.map((b) => b.pin_code),
    count: breakdown.length,
    residents,
    topTier: topTier ? { tier_number: topTier.tier_number, tier_name: topTier.tier_name } : null,
    breakdown,
    modules: moduleLines,
    moduleTotal,
    monthlyTotal,
    total: termTotal,
    tax,
    priceIncludesGst: plan.price_includes_gst,
    pricingSource: byType ? 'type' : 'plan',
    subscriptionTotal,
    whatsappAvailable: byType,
    whatsappSelected,
    whatsappTotal,
    whatsappPlan: waPlan,
    plan: planQuote,
    addonCodes: addons.map(a => a.code),
    addonTotal,
    coupon: couponRes.coupon,
    couponError: couponRes.error,
    lineItems,
    ...planFields,
  }
}

/**
 * A term by its plain name — "Monthly", not "1 month", which read as a one-off
 * month rather than a recurring charge (decided 26 Sep 2026). Mirrored in
 * src/hooks/usePricing.ts for the wizard.
 */
export function termLabel(months: number): string {
  if (months === 1) return 'Monthly'
  if (months === 3) return 'Quarterly'
  if (months === 6) return 'Half-yearly'
  if (months === 12) return 'Yearly'
  return `${months} months`
}
