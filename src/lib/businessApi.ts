import { activeConfig } from './env'
import { supabase } from './supabase'

// Client wrappers for the business Edge Functions. Pricing is always fetched
// from the server (compute-price) — the wizard uses the returned total for
// display AND the same server recomputes it for the Razorpay charge, so the
// two can't diverge and the client can't tamper with the amount.

export type PricingMode = 'flat_all_pincodes' | 'flat_per_pincode' | 'pincode_tiers'

export interface PriceLine {
  pin_code: string
  area_name: string
  population: number
  tier_number: number
  tier_name: string
  monthly_price: number
}

export interface PriceResult {
  pincodes: string[]
  count: number
  residents: number
  topTier: { tier_number: number; tier_name: string } | null
  breakdown: PriceLine[]

  /** Which pricing plan produced this quote. */
  planCode: string | null
  planLabel: string | null
  mode: PricingMode

  /** Clinical systems bought on top of the listing. Priced per business. */
  modules: CareModuleLine[]
  moduleTotal: number

  /**
   * WARNING: total is NOT always monthlyTotal × months. Since 0082 a plan can
   * price a term outright — ₹10,000 for twelve months of a ₹1,000/month plan —
   * and then termPrice wins. monthlyTotal stays the headline rate to advertise.
   *
   * Read `total` (or tax.grandTotal) for anything shown as an amount payable.
   * Recomputing it from monthlyTotal silently overcharges on a discounted term.
   */
  monthlyTotal: number
  months: number
  total: number
  /** The plan_terms price behind `total`, or null when priced monthly. */
  termPrice: number | null
  defaultMonths: number
  minMonths: number
  maxMonths: number

  /** Commission is independent of the monthly fee — a vertical can owe both. */
  doctorCount: number
  includedDoctors: number
  extraDoctors: number
  extraDoctorCost: number
  doctorBilling: string
  doctorMultiplier: number
  monthlyApplies: boolean
  commissionPercent: number
  commissionBasis: string | null
  commissionSuspended: boolean

  /** GST on the term. `total` is pre-tax; tax.grandTotal is what gets charged. */
  tax: TaxBreakdown
  priceIncludesGst: boolean

  // 0117: prices by business type
  pricingSource?: 'type' | 'plan'
  subscriptionTotal?: number
  whatsappAvailable?: boolean
  whatsappSelected?: boolean
  whatsappTotal?: number
  coupon?: { code: string; label: string; discount: number } | null
  couponError?: string | null
  lineItems?: { label: string; amount: number }[]
  terms?: { months: number; price: number; label: string | null; savings_note: string | null; whatsapp_price?: number; whatsapp_pro_price?: number }[]
  /** 0272: the plan by number of doctors that priced this, when those plans are on. */
  plan?: {
    live: boolean; family: string; tier: string; tier_label: string
    doctors: number; doctors_included: number; addons: string[]; bundle_pct: number
    monthly: number; months: number; factor: number
    /** 0348: 'packages' on the simple price list; the package code and the extras it took. */
    model?: string; package?: string; extras?: string[]
  } | null
}

export interface TaxBreakdown {
  applied: boolean
  rate: number
  taxableValue: number
  cgst: number
  sgst: number
  igst: number
  taxTotal: number
  grandTotal: number
  placeOfSupply: string | null
  interState: boolean
}

// Resolved per call from env.ts, not captured at module load, so these requests
// always hit the same backend the Supabase client is writing to. Reading
// import.meta.env directly here would let the two drift apart — creating
// listing rows in one project while charging through another's Razorpay keys.
async function callFn<T>(name: string, payload: unknown, authToken?: string): Promise<T> {
  const { url, anon } = activeConfig()
  if (!url || !anon) throw new Error(`${name} unavailable: Supabase is not configured`)

  const res = await fetch(`${url}/functions/v1/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // The caller's own session token where there is one — admin-pricing reads
      // it to identify the admin. apikey stays the anon key either way: that is
      // the project credential, separate from who is calling.
      Authorization: `Bearer ${authToken || anon}`,
      apikey: anon,
    },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    // The edge functions return a JSON body explaining the refusal (e.g.
    // commission_vertical, or a month-bound violation). Surfacing it turns an
    // opaque "failed: 400" into something a tester can act on.
    let detail = ''
    try {
      const body = await res.json()
      detail = body?.message || body?.error || ''
    } catch { /* non-JSON error body */ }
    throw new Error(detail ? `${name} failed: ${detail}` : `${name} failed: ${res.status}`)
  }
  return res.json() as Promise<T>
}

// `vertical` is a quote-time hint so a pharmacy sees its own terms before its
// business row exists. Once businessId is known the server reads the vertical
// off that row instead, so the hint can never change what's charged. `months` is
// clamped server-side to the active plan's bounds.
export const computePrice = (
  pincodes: string[],
  businessId?: string | null,
  vertical?: string | null,
  months?: number | null,
  /** Doctors typed into the wizard, before the business exists to count them. */
  doctorCount?: number | null,
  /** care_modules codes ticked in the wizard. Priced server-side, never here. */
  modules?: string[] | null,
  /** 0117: the WhatsApp add-on and a coupon code, both checked server-side. */
  choices: { whatsapp?: boolean; couponCode?: string; whatsappPlan?: 'basic' | 'pro'; planAddons?: string[]; planKind?: 'software' | 'marketing'; package?: string } = {},
) => callFn<PriceResult>('compute-price', { pincodes, businessId, vertical, months, doctorCount, modules, ...choices })

export interface RazorpayOrder {
  orderId: string
  amount: number
  currency: string
  keyId: string
  paymentRowId: string
  monthlyTotal: number
  periodMonths: number
  total: number
  tax: TaxBreakdown
  planCode: string | null
  planLabel: string | null
  termStart: string
  termEnd: string
}

/** A doctor being registered alongside a business, before either row exists. */
export interface DraftPractitioner {
  name: string
  speciality: string
  /** 0221: up to two more specialities, and the problems they treat. */
  other_specialities?: string[]
  sub_specialities?: string[]
  qualification?: string
  phone?: string
  /** Mandatory since 0079 for anyone not already on the platform — it is their sign-in. */
  email?: string
  reg_number?: string
  smc_id?: number
  consultation_fee?: number
  /** Set when the wizard matched an existing person rather than typing a new one. */
  practitioner_id?: string
  /** The business's owner, added from the owner field rather than the doctors list. */
  is_owner?: boolean
}

export interface CareModuleLine {
  code: string
  label: string
  monthly_price: number
}

/** A module as offered in the wizard, before anything is chosen. */
export interface CareModule extends CareModuleLine {
  description: string | null
}

/**
 * The systems a business can buy alongside its listing.
 *
 * Read straight from care_modules, which is publicly readable — the wizard has
 * to draw prices before anyone has signed in. The price shown here is only ever
 * for display: compute-price and razorpay-order both re-read it server-side, so
 * a tampered response changes the label and never the charge.
 */
export async function listCareModules(): Promise<CareModule[]> {
  const { data, error } = await supabase
    .from('care_modules')
    .select('code, label, description, monthly_price')
    .eq('is_enabled', true)
    .order('sequence')
  if (error) throw new Error(error.message)
  return (data ?? []) as CareModule[]
}

export interface BuyerGstDetails {
  /** The buyer's own GSTIN, so they can claim the 18% back as input credit. */
  gstin?: string
  gstLegalName?: string
  billingAddress?: string
  /** 0117: checkout choices, re-priced and checked by razorpay-order. */
  whatsapp?: boolean
  /** 0262: Basic or Pro, when WhatsApp is ticked. */
  whatsappPlan?: 'basic' | 'pro'
  couponCode?: string
  autoRenew?: boolean
  /** 0272: plan add-ons ticked at signup (ipd, pathology…), when the plans by doctors are on. */
  planAddons?: string[]
  /** 0262: the number the clinic will connect for WhatsApp Pro, ten digits. Kept for setting it up. */
  whatsappProNumber?: string
  /** 0309: the marketing plan (no OPD plan) or the OPD plan, for a clinic or hospital. */
  planKind?: 'software' | 'marketing'
  /** 0348: 'clinic' | 'clinic_plus' | 'hospital' on the simple price list. */
  package?: string
}

// Signup calls this anonymously (no login exists yet); the dashboard passes the
// owner's session token, which razorpay-order checks against the business.
export const createRazorpayOrder = (
  pincodes: string[], businessId: string, periodMonths = 1,
  modules: string[] = [], gst: BuyerGstDetails = {}, authToken?: string,
) =>
  callFn<RazorpayOrder>('razorpay-order', { pincodes, businessId, periodMonths, modules, ...gst }, authToken)

export interface WhatsappAddonQuote {
  ok: true
  /** 0262: the plan quoted, and whether it is Basic → Pro for the rest of the term. */
  plan?: 'basic' | 'pro'
  upgrading?: boolean
  termMonths: number; termLabel: string; termStart: string; termEnd: string
  daysLeft: number; daysInTerm: number; fullFee: number; amount: number
  tax: { taxableValue: number; taxTotal: number; grandTotal: number; rate: number; applied: boolean }
  orderId?: string; amountPaise?: number; currency?: string; keyId?: string; paymentRowId?: string
}

/** WhatsApp added to a plan already paid for: its fee alone, pro rata to the plan's end. */
export const whatsappAddon = (businessId: string, action: 'quote' | 'order', authToken: string, plan: 'basic' | 'pro' = 'basic') =>
  callFn<WhatsappAddonQuote>('whatsapp-addon-order', { businessId, action, plan }, authToken)

// ── 0178: in-clinic test add-ons ──────────────────────────────────────────

export interface AddonPrice { code: 'pathology' | 'radiology' | 'cardiology'; label: string; monthly_price: number; is_enabled: boolean; sort_order: number }

export async function getAddonPrices(): Promise<AddonPrice[]> {
  const { data, error } = await supabase.from('addon_prices').select('*').order('sort_order')
  if (error) throw new Error(error.message)
  return (data ?? []) as AddonPrice[]
}

export interface LabAddonQuote extends Omit<WhatsappAddonQuote, 'fullFee'> {
  code: string; label: string; monthly: number; fullFee: number
}

/** A paid add-on bought mid-term: its monthly price × the term, pro rata to the plan's end. */
export const labAddon = (businessId: string, code: string, action: 'quote' | 'order', authToken: string) =>
  callFn<LabAddonQuote>('lab-addon-order', { businessId, code, action }, authToken)

/** 0272: an add-on (ipd, pathology, diagnostics, pharmacy) bought mid-term — the difference to the plan, pro rata. */
export const planAddon = (businessId: string, code: string, action: 'quote' | 'order', authToken: string) =>
  callFn<LabAddonQuote>('plan-addon-order', { businessId, code, action }, authToken)

export const verifyRazorpayPayment = (args: {
  orderId: string
  paymentId: string
  signature: string
  paymentRowId?: string
}) => callFn<{
  ok: boolean
  status?: string
  error?: string
  /** Issued inside razorpay-verify, so the wizard can show it immediately. */
  invoiceNumber?: string | null
  invoiceToken?: string | null
  invoiceError?: string | null
}>('razorpay-verify', args)

// ── Admin pricing writes ──
// Never over the anon key alone: an anon write policy on pricing would let
// anyone holding the public bundle re-price the platform. The function
// authorises the signed-in admin's own session token, and falls back to the
// server-only ADMIN_PRICING_KEY when there is no session (scripts, break glass).
export const adminPricing = async <T>(
  key: string, action: string, args: Record<string, unknown> = {},
): Promise<T> => {
  const { data: { session } } = await supabase.auth.getSession()
  return callFn<T>(
    'admin-pricing',
    { key, action, actor: 'admin', ...args },
    session?.access_token,
  )
}

// Lazily inject the Razorpay Checkout script (self-contained; no bundler dep).
let rzpLoading: Promise<void> | null = null
export function loadRazorpayCheckout(): Promise<void> {
  if ((window as unknown as { Razorpay?: unknown }).Razorpay) return Promise.resolve()
  if (rzpLoading) return rzpLoading
  rzpLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://checkout.razorpay.com/v1/checkout.js'
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('Razorpay Checkout failed to load'))
    document.body.appendChild(s)
  })
  return rzpLoading
}

// Are the business/payment Edge Functions reachable? Used to gracefully hide
// the "Pay with Razorpay" path in a dev setup with no Supabase configured.
// A function, not a constant: the answer depends on which backend is active,
// and that is only known at render time.
export const businessBackendConfigured = (): boolean => {
  const { url, anon } = activeConfig()
  return Boolean(url && anon)
}

/**
 * Wipe all user-generated data from the sandbox database.
 *
 * Only ever reaches the sandbox project — the function is deployed there and
 * stays inert anywhere SANDBOX_PURGE_ENABLED is unset. Reference data
 * (pricing, service areas) is preserved; see supabase/tables.config.yaml.
 */
export const purgeSandbox = (token: string) =>
  callFn<{ ok: boolean; results: Record<string, string>; authUsersDeleted?: number }>(
    'sandbox-purge',
    { token, confirm: 'PURGE SANDBOX' },
  )

/**
 * Before asking for an email code: creates the login for an address a business
 * or doctor registered with, if it has none yet (0128). Best effort — the code
 * request that follows is what the person sees succeed or fail.
 */
export const prepareEmailLogin = (email: string): Promise<void> =>
  callFn<{ ok: boolean }>('email-login-prepare', { email }).then(() => undefined, () => undefined)

/**
 * After a sign-in that proved the address: link the doctor and business
 * records registered to it (link-my-login). Best effort — the owner's own
 * listing is found by email regardless.
 */
export const linkMyLogin = async (): Promise<void> => {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return
  await callFn('link-my-login', {}, session.access_token).then(() => undefined, () => undefined)
}

/**
 * A login code on WhatsApp (clinic-otp). Errors come back as the function's own
 * sentinel (WHATSAPP_UNREACHABLE, DELIVERY_FAILED…) or sentence, without the
 * "clinic-otp failed:" prefix, so the form can word them.
 */
export const clinicOtp = (payload: { action: 'request' | 'verify'; phone: string; code?: string }) =>
  callFn<{ message?: string; devCode?: string; tokenHash?: string }>('clinic-otp', payload)
    .catch((e: Error) => { throw new Error(e.message.replace(/^clinic-otp failed: /, '')) })

/** What to tell someone when clinic-otp returns one of its sentinels. Shared by
 *  the website's sign-in form and the app's login. */
export const WHATSAPP_CODE_ERRORS: Record<string, string> = {
  WHATSAPP_UNREACHABLE:
    "We couldn't reach that number on WhatsApp. Use the email code instead, or call us on +91 87087 18705.",
  DELIVERY_UNAVAILABLE:
    'We cannot send WhatsApp codes right now. This is a problem at our end — use the email code, or call us on +91 87087 18705.',
  DELIVERY_FAILED:
    'We could not send your code just now. Try again in a minute, or use the email code.',
}

/** WhatsApp-number verification at signup (0130). Off until PHONE_VERIFY_ENABLED is set. */
export const phoneVerify = async (action: 'status' | 'send' | 'verify', phone?: string, code?: string) => {
  const { data: { session } } = await supabase.auth.getSession()
  return callFn<{ enabled?: boolean; ok?: boolean; verified?: boolean }>(
    'phone-verify', { action, phone, code }, session?.access_token)
}

export interface DoctorAddonQuote {
  ok: true; doctor: string; perMonth: number; termMonths: number; termLabel: string; termEnd: string
  daysLeft: number; daysInTerm: number; fullTerm: number; amount: number
  tax: { taxableValue: number; taxTotal: number; grandTotal: number; rate: number; applied: boolean }
  orderId?: string; amountPaise?: number; currency?: string; keyId?: string; paymentRowId?: string
}

/** A doctor added mid-term (0140): their extra fee pro rata to the plan's end. */
export const doctorAddon = async (businessId: string, practitionerId: string, action: 'quote' | 'order') => {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Please sign in again.')
  return callFn<DoctorAddonQuote>('doctor-addon-order', { businessId, practitionerId, action }, session.access_token)
}
