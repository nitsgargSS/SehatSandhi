import { useInsuranceEnabled } from '../../hooks/useInsurance'
import { useTrialDays } from '../../lib/trialApi'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import SiteHeader, { HeaderLink, HeaderCta, shopIcon, loginIcon, PAGE } from '../../components/SiteHeader'
import SiteFooter from '../../components/SiteFooter'
import { BIZ, VERTICALS, PARTNER_OFFER } from './shared'
import VerticalIcon from './VerticalIcon'
import WhatsAppBotMock from './WhatsAppBotMock'
import ReachSnapshot from './ReachSnapshot'
import CareSystems from './CareSystems'
import BusinessFeatures from './BusinessFeatures'
import { usePricing, monthlyAppliesTo } from '../../hooks/usePricing'
import { usePlanCatalogue } from '../../hooks/usePlanCatalogue'
import TieredPricing from './TieredPricing'
import WebsitePlans from './WebsitePlans'
import { useTaxSettings } from '../../hooks/useTaxSettings'
import { money } from '../../lib/format'
import { getLeadFee } from '../../lib/insuranceApi'

// Design 2a — "List your business" marketing landing, desktop-first, Warm Care look.
// Colors are the exact design values (kept off the site's teal/navy theme on purpose).
//
// Pricing is read live from the active plan, never hardcoded — switching plans in
// admin changes this page with no deploy. Under a flat plan it shows one price
// card; under tier pricing it shows the population grid. Once the plans by
// number of doctors are switched on (plan_settings.tiered_live, 0272), those
// replace both — TieredPricing. Pharmacies, insurance
// advisors and ambulance services get a partner-programme section instead of a
// rate card: free to join during the launch offer.

const font = "'Manrope','Noto Sans Devanagari',system-ui,sans-serif"

// What each category gets out of being listed. This is what the six separate
// /for-* marketing pages said; they are gone, and the Partners section below
// says it here instead. Keyed by VerticalKey so the cards stay in step with
// VERTICALS rather than being a second list that can drift from it.
const VERTICAL_TITLES: Record<string, string> = {
  clinic: 'Doctors & clinics', hospital: 'Hospitals', pharmacy: 'Pharmacies',
  lab: 'Diagnostic labs', insurance: 'Insurance agents', ambulance: 'Ambulance services',
}
const VERTICAL_BLURBS: Record<string, string> = {
  clinic: 'Patients in your pincodes find you on WhatsApp and book a time — no app for them to install, no call for you to miss.',
  hospital: 'Every consultant gets their own profile and calendar, under one hospital listing and one bill.',
  pharmacy: 'Medicine orders from patients in the PIN codes you deliver to: accept, send your price with any delivery fee, and deliver once they approve. Stock, bills and your team included — no commission on orders.',
  lab: 'Test bookings arrive with the patient details, and you can offer home sample collection.',
  insurance: 'Families near you who are looking for health cover, as leads. List free and pay a flat fee only for the leads you accept — each one yours alone. No cut of your commission.',
  ambulance: 'Requests from the PIN codes you serve, on your drivers\' phones the moment they come in — emergencies, transfers and scheduled trips. Listing fee only, no commission on trips.',
}

export default function BusinessLanding() {
  const trialDays = useTrialDays()
  // 0311: insurance advisors are not offered while insurance is switched off —
  // which also empties the partner programme (insurance was its only member).
  const insuranceOn = useInsuranceEnabled()
  const SHOWN = VERTICALS.filter(v => insuranceOn || v.key !== 'insurance')
  const { plan, tiers, verticals, terms } = usePricing()
  // 0192: what an insurance lead costs — said where the partner offer is.
  const [leadFee, setLeadFee] = useState(100)
  useEffect(() => { getLeadFee().then(setLeadFee).catch(() => {}) }, [])
  const tax = useTaxSettings()
  const flatPlan = plan.mode !== 'pincode_tiers'
  const flatPrice = plan.monthly_price ?? 0
  // The plans by number of doctors, when switched on. Until the catalogue has
  // loaded this is false, which shows the old plan — what checkout charges on a
  // project where the switch is off.
  const catalogue = usePlanCatalogue()
  const tiered = !!catalogue?.settings.tiered_live

  // Say on the card what the number does and does not include, so the figure
  // here and the figure at checkout are never a surprise to each other.
  const gstNote = !tax.enabled ? null
    : plan.price_includes_gst ? `incl. ${tax.rate}% GST`
    : `+ ${tax.rate}% GST`

  // The partner programme: the categories that join free rather than buy
  // pincodes (pharmacy, insurance, ambulance) — unless a plan has put one on
  // the monthly fee, in which case the price card above already covers it.
  const partners = SHOWN
    .filter(v => v.partnerHeadline && !monthlyAppliesTo(plan, verticals.find(r => r.vertical === v.key)))
  const monthlyVerticals = SHOWN
    .filter(v => monthlyAppliesTo(plan, verticals.find(r => r.vertical === v.key)))

  const verticalNoun = (key: string) =>
    key === 'clinic' ? 'Doctors & clinics' : key === 'hospital' ? 'Hospitals'
      : key === 'pharmacy' ? 'Pharmacies' : key === 'lab' ? 'Labs'
        : key === 'insurance' ? 'Insurance agents' : 'Ambulance services'

  return (
    <div style={{ background: BIZ.cream, fontFamily: font }}>
      {/* Sticky, because every link but two is an anchor into this page:
          scrolling to Pricing and then wanting Partners should not mean
          scrolling back up. The logo goes home, to the patient side — it is how
          someone who followed a business link gets across. */}
      <SiteHeader sticky>
        <HeaderLink href="#how">How it works</HeaderLink>
        <HeaderLink href="#systems">OPD &amp; IPD</HeaderLink>
        <HeaderLink href="#website">Website</HeaderLink>
        <HeaderLink href="#features">Features</HeaderLink>
        <HeaderLink href="#pricing">Pricing</HeaderLink>
        <HeaderLink href="#partners">Partners</HeaderLink>
        <HeaderCta to="/business/register" icon={shopIcon}>List your business</HeaderCta>
        <HeaderCta to="/business/login" icon={loginIcon}>Log in</HeaderCta>
      </SiteHeader>

      {/* hero */}
      {/* items-start, not center: the coverage card grows with a place's pincode
          list, and centring left the headline sinking below a blank top half. On
          wide screens the headline stays in view while the card scrolls. */}
      <div className="mx-auto grid gap-10 items-start lg:grid-cols-[1.15fr_.85fr]" style={{ maxWidth: PAGE.maxWidth, padding: 'clamp(28px,7vw,56px) ' + PAGE.padX }}>
        <div className="lg:sticky lg:top-28 lg:pt-10">
          <div style={{ display: 'inline-block', background: BIZ.chipBg, color: BIZ.chipText, fontSize: 13, fontWeight: 700, padding: '6px 12px', borderRadius: 999, marginBottom: 18 }}>Live now · rolling out across India, pincode by pincode</div>
          <h1 style={{ fontSize: 'clamp(30px,7.5vw,46px)', lineHeight: 1.1, fontWeight: 800, color: BIZ.ink, margin: '0 0 18px', letterSpacing: '-.03em' }}>Reach every patient in your pincodes.</h1>
          <p style={{ fontSize: 'clamp(16px,4vw,18px)', color: BIZ.muted, lineHeight: 1.55, margin: '0 0 28px', maxWidth: 520 }}>
            Doctors, hospitals, pharmacies, labs, insurers and ambulance services get discovered by families nearby — over WhatsApp &amp; SMS.
            {flatPlan
              ? ' Every pincode in your district, covered in one plan.'
              : ' Choose your pincodes, pay only for the audience you reach.'}
          </p>
          {/* on phones the CTA goes full-width so it's an easy thumb target */}
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            <Link to="/business/register" className="max-sm:w-full max-sm:justify-center max-sm:flex" style={{ background: BIZ.green, color: '#fff', fontWeight: 800, fontSize: 16, padding: '15px 26px', borderRadius: 14, textAlign: 'center' }}>List your business</Link>
            <a href="#pricing" style={{ fontSize: 14, fontWeight: 700, color: BIZ.green }}>See pricing →</a>
          </div>
        </div>
        <ReachSnapshot tiered={tiered} />
      </div>

      {/* trust strip */}
      <div style={{ display: 'flex', justifyContent: 'center', gap: 'clamp(16px,5vw,48px)', padding: '20px clamp(16px,4vw,40px)', background: BIZ.creamAlt, borderTop: `1px solid ${BIZ.border}`, borderBottom: `1px solid ${BIZ.border}`, flexWrap: 'wrap', textAlign: 'center' }}>
        {['6 service categories',
          flatPlan ? 'One plan, every pincode' : 'Pay by audience, not per click',
          'WhatsApp & SMS delivery', 'Villages to tier-1 cities'].map(s => (
          <span key={s} style={{ fontSize: 14, fontWeight: 700, color: '#3f4a44' }}>{s}</span>
        ))}
      </div>

      {/* how it works */}
      <div id="how" className="mx-auto" style={{ maxWidth: PAGE.maxWidth, padding: 'clamp(28px,7vw,56px) ' + PAGE.padX }}>
        <h2 style={{ fontSize: 'clamp(23px,5.5vw,28px)', fontWeight: 800, color: BIZ.ink, textAlign: 'center', margin: '0 0 8px', letterSpacing: '-.02em' }}>How zipcode reach works</h2>
        <p style={{ fontSize: 15, color: BIZ.muted, textAlign: 'center', margin: '0 0 36px' }}>Three steps to start appearing for patients around you.</p>
        <div className="grid gap-5 md:grid-cols-3">
          {[
            { n: '1', t: 'Pick your pincodes', d: 'Select any number of pincodes — villages, towns or full cities — where you want patients to find you.' },
            { n: '2', t: 'We show you to those users', d: 'When a patient in your pincodes needs your category, you appear in their WhatsApp options.' },
            tiered
              ? { n: '3', t: 'A plan sized to you', d: 'Your plan follows the number of doctors you have, and covers every pincode you pick. See pricing below.' }
            : flatPlan
              ? { n: '3', t: 'One simple plan', d: 'A single monthly plan covers every pincode you pick, for as many months as you pay upfront. See pricing below.' }
              : { n: '3', t: 'Pay by audience size', d: 'Your fee scales with how many users live in your chosen pincodes. Bigger reach, higher premium.' },
          ].map(s => (
            <div key={s.n} style={{ background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: 'clamp(20px,5vw,26px)' }}>
              <div style={{ width: 40, height: 40, borderRadius: 12, background: BIZ.green, color: '#fff', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16 }}>{s.n}</div>
              <div style={{ fontSize: 18, fontWeight: 800, color: BIZ.ink, marginBottom: 8 }}>{s.t}</div>
              <div style={{ fontSize: 14, color: BIZ.muted, lineHeight: 1.55 }}>{s.d}</div>
            </div>
          ))}
        </div>
      </div>

      {/* The OPD and IPD systems. Placed directly after "how it works" and
          ahead of the category grid on purpose: reach is what brings a clinic
          to the page, but the software is the thing that makes it stay, and it
          should be read before the price rather than after it. */}
      <CareSystems catalogue={catalogue} />

      {/* 0282/0283: a website for every business; the own name plan makes it theirs. */}
      <WebsitePlans catalogue={catalogue} />

      {/* The full feature list: multi-clinic doctors, the doctor's own practice,
          the pharmacy, billing, reports, the team. */}
      <BusinessFeatures tiered={tiered} />

      {/* verticals — this is what /partners used to be. That page was a second
          six-card grid of the same categories, one click further from signing
          up; these cards were the same six but inert. Merged: the cards carry
          the line that said what each vertical gets, and link to the page
          written for it. */}
      <div id="partners" className="mx-auto pb-10" style={{ maxWidth: PAGE.maxWidth, paddingLeft: PAGE.padX, paddingRight: PAGE.padX, scrollMarginTop: 90 }}>
        <h2 style={{ fontSize: 'clamp(23px,5.5vw,28px)', fontWeight: 800, color: BIZ.ink, textAlign: 'center', margin: '0 0 8px', letterSpacing: '-.02em' }}>Who can list</h2>
        <p style={{ fontSize: 15, color: BIZ.muted, textAlign: 'center', margin: '0 0 28px' }}>
          Six kinds of business, and what each one gets out of being listed.
        </p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {SHOWN.map(v => (
            <div key={v.key}
              style={{ background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 16, padding: 20 }}>
              <span style={{ color: v.color, display: 'inline-flex' }}><VerticalIcon vertical={v.key} /></span>
              <div style={{ fontSize: 16, fontWeight: 800, color: BIZ.ink, marginTop: 10 }}>{VERTICAL_TITLES[v.key]}</div>
              <div style={{ fontSize: 14, color: BIZ.muted, marginTop: 6, lineHeight: 1.5 }}>{VERTICAL_BLURBS[v.key]}</div>
            </div>
          ))}
        </div>
      </div>

      {/* pricing — the monthly plan, then the partner programme */}
      <div id="pricing" className="mx-auto pb-14" style={{ maxWidth: PAGE.maxWidth, paddingLeft: PAGE.padX, paddingRight: PAGE.padX }}>
        <h2 style={{ fontSize: 'clamp(23px,5.5vw,28px)', fontWeight: 800, color: BIZ.ink, textAlign: 'center', margin: '0 0 8px', letterSpacing: '-.02em' }}>
          {tiered ? (catalogue?.packages.length === 3 ? 'Three simple packages' : 'Plans sized to your clinic') : flatPlan ? plan.label : 'Pay for reach, not clicks'}
        </h2>
        <p style={{ fontSize: 15, color: BIZ.muted, textAlign: 'center', margin: '0 0 36px' }}>
          {tiered
            ? (catalogue?.packages.length === 3
                ? 'Clinic, Clinic Plus or Hospital — each with the OPD system, WhatsApp on our number and a free website. Add only what you need.'
                : 'Priced by the number of doctors, with the OPD system and a free website in every plan. Add IPD (pharmacy included), lab, or your own name as you need them.')
            : plan.description
              ?? 'Every pincode has a monthly price set by its population tier. Your total is the sum of the pincodes you pick.'}
          {trialDays > 0 && <><br /><b style={{ color: BIZ.green }}>First month free</b> for new clinics, hospitals, labs and pharmacies, after approval.</>}
        </p>

        {tiered && catalogue ? (
          <TieredPricing catalogue={catalogue} gstNote={gstNote}
            ambulancePrice={flatPlan && monthlyVerticals.some(v => v.key === 'ambulance') ? flatPrice : null} />
        ) : flatPlan ? (
          /* ── Flat plan: one price card, not a tier grid ── */
          <>
            <div style={{ maxWidth: 560, margin: '0 auto' }}>
              <div style={{
                background: BIZ.green, borderRadius: 22, padding: 'clamp(26px,6vw,36px)',
                textAlign: 'center', boxShadow: '0 30px 60px -30px rgba(14,159,110,.6)',
              }}>
                <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: '.12em', textTransform: 'uppercase', color: '#d6f2e6' }}>
                  {plan.mode === 'flat_all_pincodes' ? 'All pincodes included' : 'Per pincode'}
                </div>
                <div style={{ fontSize: 'clamp(40px,11vw,60px)', fontWeight: 800, color: '#fff', letterSpacing: '-.03em', marginTop: 10, lineHeight: 1 }}>
                  {money(flatPrice)}
                  <span style={{ fontSize: 'clamp(15px,4vw,18px)', fontWeight: 600, color: '#d6f2e6' }}>/month</span>
                  {gstNote && (
                    <span style={{ fontSize: 'clamp(13px,3.4vw,15px)', fontWeight: 600, color: '#d6f2e6' }}> {gstNote}</span>
                  )}
                </div>
                {plan.mode === 'flat_all_pincodes' && (
                  <div style={{ fontSize: 15, color: '#eafaf3', marginTop: 14, lineHeight: 1.6 }}>
                    Pick one pincode or twenty — the price is the same. Your fee does not go up as your reach does.
                  </div>
                )}
                {/* The terms, priced.
                    ₹1,000 a month is the rate; what a business actually pays is
                    a term total, and the annual one is a discount on the rate
                    rather than a multiple of it — ₹10,000, not ₹12,000. Showing
                    only the monthly figure understated the offer AND misstated
                    the annual price, so the terms are drawn from plan_terms and
                    priced. A plan with no terms falls back to the old line. */}
                {terms.length > 0 ? (
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap', marginTop: 20 }}>
                    {terms.map(t => (
                      <div key={t.months} style={{ background: 'rgba(255,255,255,.16)', borderRadius: 14, padding: '12px 18px', minWidth: 132 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: '#d6f2e6' }}>{t.label ?? `${t.months} months`}</div>
                        <div style={{ fontSize: 'clamp(20px,5vw,25px)', fontWeight: 800, color: '#fff', letterSpacing: '-.02em', lineHeight: 1.2 }}>
                          {money(t.price)}
                        </div>
                        {t.savings_note && (
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: '#bff0d8', marginTop: 2 }}>{t.savings_note}</div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : plan.max_months > plan.min_months && (
                  <div style={{ display: 'inline-block', marginTop: 18, background: 'rgba(255,255,255,.16)', color: '#fff', fontSize: 14, fontWeight: 700, padding: '8px 14px', borderRadius: 999 }}>
                    Pay for as few as {plan.min_months} month{plan.min_months === 1 ? '' : 's'} — you choose the term
                  </div>
                )}
              </div>
            </div>
            <p style={{ fontSize: 13.5, color: BIZ.mutedWarm, textAlign: 'center', marginTop: 22, maxWidth: 640, marginLeft: 'auto', marginRight: 'auto', lineHeight: 1.6 }}>
              Your rate is held for the months you pay for, so it will not change mid-term even when this offer ends.
              {terms.length > 0
                ? ` Pick ${terms.map(t => t.label ?? `${t.months} months`).join(' or ')} at checkout — you see the total before you pay.`
                : ` Choose any term from ${plan.min_months} to ${plan.max_months} months at checkout — you see the total before you pay.`}
              {gstNote && !plan.price_includes_gst && ` GST at ${tax.rate}% is added on top and a tax invoice is issued with every payment.`}
              {monthlyVerticals.length === SHOWN.length && ' This applies to every category — doctors, hospitals, pharmacies, labs and ambulance services.'}
            </p>
          </>
        ) : (
          /* ── Tier plan: the population grid ── */
          <>
            <div className="grid gap-5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
              {tiers.map(tier => {
                const hot = tier.mostPicked
                return (
                  <div key={tier.tier_number} style={{
                    background: hot ? BIZ.green : '#fff',
                    border: hot ? 'none' : `1px solid ${BIZ.border}`,
                    borderRadius: 18, padding: 'clamp(22px,5vw,28px)', position: 'relative',
                    boxShadow: hot ? '0 30px 60px -30px rgba(14,159,110,.6)' : 'none',
                  }}>
                    {hot && <div style={{ position: 'absolute', top: -11, left: 28, background: BIZ.ink, color: '#fff', fontSize: 11, fontWeight: 800, padding: '4px 10px', borderRadius: 999 }}>MOST PICKED</div>}
                    <div style={{ fontSize: 15, fontWeight: 800, color: hot ? '#fff' : BIZ.green, marginBottom: 6 }}>{tier.tier_name} pincode</div>
                    <div style={{ fontSize: 13, color: hot ? '#d6f2e6' : BIZ.mutedWarm, marginBottom: 16 }}>{tier.popLabel}</div>
                    <div style={{ fontSize: 'clamp(28px,7vw,34px)', fontWeight: 800, color: hot ? '#fff' : BIZ.ink, letterSpacing: '-.02em' }}>{money(tier.monthly_price)}<span style={{ fontSize: 15, fontWeight: 600, color: hot ? '#d6f2e6' : BIZ.mutedWarm }}>/mo</span></div>
                    {tier.blurb && (
                      <div style={{ fontSize: 13, color: hot ? '#eafaf3' : BIZ.muted, marginTop: 16, lineHeight: 1.6 }}>{tier.blurb}</div>
                    )}
                  </div>
                )
              })}
            </div>
            <p style={{ fontSize: 13.5, color: BIZ.mutedWarm, textAlign: 'center', marginTop: 22 }}>
              Your total is the sum of every pincode you pick{gstNote ? `, ${gstNote}` : ''}, for the term you choose at checkout.
              {' '}<strong style={{ color: BIZ.ink }}>Premium placement slots</strong> (top of your category in a pincode) are an optional weekly add-on.
            </p>
          </>
        )}

        {/* Partner programme — insurance advisors since 0189/0191 moved
            pharmacies and ambulance services to the listing fee (any vertical
            the plan does not bill monthly shows here). Free to list; the flat
            lead fee is one line of fine print (PARTNER_OFFER), never the headline. */}
        {partners.length > 0 && (
          <>
            <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: '.12em', textTransform: 'uppercase', color: '#4f7a68', textAlign: 'center', margin: '56px 0 8px' }}>
              Partner programme
            </div>
            <h3 style={{ fontSize: 'clamp(21px,5vw,26px)', fontWeight: 800, color: BIZ.ink, textAlign: 'center', margin: '0 0 10px', letterSpacing: '-.02em' }}>
              {partners.map(p => verticalNoun(p.key)).join(', ')}
            </h3>
            <p style={{ fontSize: 15, color: BIZ.muted, textAlign: 'center', margin: '0 auto 26px', maxWidth: 640, lineHeight: 1.6 }}>
              Sehatsandhi brings you patients and families from your own area who need what you offer. {PARTNER_OFFER.body}
            </p>
            <div className={`grid gap-5 grid-cols-1 ${partners.length === 1 ? 'max-w-md mx-auto' : partners.length === 2 ? 'md:grid-cols-2' : 'md:grid-cols-3'}`}>
              {partners.map(v => (
                <div key={v.key} style={{ background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 18, padding: 'clamp(22px,5vw,28px)', display: 'flex', flexDirection: 'column' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                    <span style={{ color: v.color, display: 'inline-flex' }}><VerticalIcon vertical={v.key} /></span>
                    <span style={{ fontSize: 14, fontWeight: 800, color: BIZ.mutedWarm }}>{verticalNoun(v.key)}</span>
                  </div>
                  <div style={{ fontSize: 19, fontWeight: 800, color: BIZ.ink, lineHeight: 1.3, letterSpacing: '-.01em' }}>{v.partnerHeadline}</div>
                  <ul style={{ margin: '14px 0 0', padding: 0, listStyle: 'none', display: 'grid', gap: 10, flex: 1 }}>
                    {(v.partnerPoints ?? []).map(pt => (
                      <li key={pt} style={{ display: 'flex', gap: 9, fontSize: 14, color: BIZ.muted, lineHeight: 1.55 }}>
                        <span style={{ color: BIZ.green, fontWeight: 800, flex: '0 0 auto' }}>✓</span><span>{pt}</span>
                      </li>
                    ))}
                  </ul>
                  <div style={{ fontSize: 13, color: BIZ.chipText, fontWeight: 800, background: BIZ.chipBg, alignSelf: 'flex-start', padding: '5px 11px', borderRadius: 999, marginTop: 18 }}>
                    {PARTNER_OFFER.badge}
                  </div>
                  <Link to="/business/register" style={{ marginTop: 14, color: BIZ.green, fontWeight: 800, fontSize: 14.5 }}>
                    Register free →
                  </Link>
                </div>
              ))}
            </div>
            <p style={{ fontSize: 13, color: BIZ.mutedWarm, textAlign: 'center', marginTop: 22, maxWidth: 680, marginLeft: 'auto', marginRight: 'auto', lineHeight: 1.6 }}>
              {PARTNER_OFFER.later(leadFee)}
            </p>
          </>
        )}
      </div>

      {/* WhatsApp booking demo (design 3a) */}
      <div className="mx-auto pb-6" style={{ maxWidth: PAGE.maxWidth, paddingLeft: PAGE.padX, paddingRight: PAGE.padX }}>
        <div style={{ display: 'grid', gap: 40, alignItems: 'center' }} className="lg:grid-cols-[1fr_auto]">
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: '.14em', textTransform: 'uppercase', color: '#4f7a68' }}>Patient booking flow</div>
            <h2 style={{ fontSize: 'clamp(24px,6vw,30px)', fontWeight: 800, color: BIZ.ink, margin: '10px 0 12px', letterSpacing: '-.02em' }}>Booking happens inside WhatsApp</h2>
            <p style={{ fontSize: 16, color: BIZ.muted, lineHeight: 1.6, maxWidth: 520 }}>Patients tap a service and land in this AISensy-powered thread. Try it — tap the reply chips to walk a full booking: clinic type, speciality, then the verified clinics in their own pincode, a slot and a confirmation. Every reply maps to your schema: chosen clinic, slot &amp; fee become an appointment, and the reminder goes out over SMS + WhatsApp.</p>
            <Link to="/business/booking-demo" style={{ display: 'inline-block', marginTop: 18, color: BIZ.green, fontWeight: 800, fontSize: 15 }}>See the full booking demo →</Link>
          </div>
          <div className="flex justify-center min-w-0"><WhatsAppBotMock /></div>
        </div>
      </div>

      {/* cta band */}
      <div className="mx-auto pb-16" style={{ maxWidth: PAGE.maxWidth, paddingLeft: PAGE.padX, paddingRight: PAGE.padX }}>
        <div style={{ background: 'linear-gradient(120deg,#14201c,#1f3a30)', borderRadius: 22, padding: 'clamp(28px,7vw,44px) clamp(20px,5vw,44px)', textAlign: 'center' }}>
          <h3 style={{ fontSize: 'clamp(23px,5.5vw,28px)', fontWeight: 800, color: '#fff', margin: '0 0 10px', letterSpacing: '-.02em' }}>Ready to reach patients near you?</h3>
          <p style={{ fontSize: 16, color: '#b9c9c1', margin: '0 0 24px' }}>Set up your listing in under 5 minutes. No upfront cost to register.</p>
          <Link to="/business/register" className="max-sm:block" style={{ display: 'inline-block', background: BIZ.green, color: '#fff', fontWeight: 800, fontSize: 16, padding: '15px 30px', borderRadius: 14 }}>Start onboarding</Link>
        </div>
      </div>

      <SiteFooter />
    </div>
  )
}
