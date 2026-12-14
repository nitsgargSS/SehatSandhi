import { lazy, Suspense, useEffect, useState } from 'react'
import AnalyticsConsent from './components/AnalyticsConsent'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { LanguageProvider } from './i18n/LanguageContext'
import { supabase } from './lib/supabase'
import { track } from './lib/analytics'
import { gaPageView } from './lib/ga'
import { startLocationTracking } from './lib/location'
import PatientHome from './pages/PatientHome'
import StagingBanner from './components/StagingBanner'

// Loaded on demand. Everything used to ship in one 865 kB chunk, so a patient
// opening the homepage from a WhatsApp link downloaded the admin dashboard, the
// billing screens and the signup wizard before seeing anything. PatientHome
// stays eager — it is the first paint for almost everyone who arrives.
const Browse = lazy(() => import('./pages/Browse'))
const DoctorsMeet = lazy(() => import('./pages/DoctorsMeet'))
const MeetAsk = lazy(() => import('./pages/MeetAsk'))
const DemoClinic = lazy(() => import('./pages/DemoClinic'))
const MeetWall = lazy(() => import('./pages/MeetWall'))
const SpecialityLanding = lazy(() => import('./pages/SpecialityLanding'))
const DoctorLogin = lazy(() => import('./pages/doctor/Login'))
import PasswordGate from './components/PasswordGate'
import { fetchPasswordState, mustChangeNow } from './lib/passwordState'
import { waLink, captureFirstTouch } from './lib/firstTouch'

// Where this visitor first came from — kept once, before any link is drawn (0210).
captureFirstTouch()
const DoctorDashboard = lazy(() => import('./pages/doctor/Dashboard'))
const OpdSlipPage = lazy(() => import('./pages/doctor/OpdSlipPage'))
const QrPosterPage = lazy(() => import('./pages/doctor/QrPosterPage'))
const PharmacyBillPage = lazy(() => import('./pages/doctor/PharmacyBillPage'))
const IpdMedicineStatement = lazy(() => import('./pages/doctor/IpdMedicineStatement'))
const LabReportPage = lazy(() => import('./pages/LabReportPage'))
const OrderTrack = lazy(() => import('./pages/OrderTrack'))
const CheckinPage = lazy(() => import('./pages/CheckinPage'))
const AmbulanceTrack = lazy(() => import('./pages/AmbulanceTrack'))
const InsuranceTrack = lazy(() => import('./pages/InsuranceTrack'))
const EmiTrack = lazy(() => import('./pages/EmiTrack'))
const MyEmi = lazy(() => import('./pages/my/MyEmi'))
// 0331: Care Partner Program.
const PartnerLanding = lazy(() => import('./pages/partner/PartnerPages').then(m => ({ default: m.PartnerLanding })))
const PartnerHowItWorks = lazy(() => import('./pages/partner/PartnerPages').then(m => ({ default: m.PartnerHowItWorks })))
const PartnerLogin = lazy(() => import('./pages/partner/PartnerPages').then(m => ({ default: m.PartnerLogin })))
const PartnerRegister = lazy(() => import('./pages/partner/PartnerPages').then(m => ({ default: m.PartnerRegister })))
const PartnerLearn = lazy(() => import('./pages/partner/PartnerLearn'))
const PartnerHelp = lazy(() => import('./pages/partner/PartnerHelp'))
const PartnerModuleQuiz = lazy(() => import('./pages/partner/PartnerQuiz').then(m => ({ default: m.PartnerModuleQuiz })))
const PartnerFinalExam = lazy(() => import('./pages/partner/PartnerQuiz').then(m => ({ default: m.PartnerFinalExam })))
const PartnerCertify = lazy(() => import('./pages/partner/PartnerAccount').then(m => ({ default: m.PartnerCertify })))
const PartnerRenew = lazy(() => import('./pages/partner/PartnerAccount').then(m => ({ default: m.PartnerRenew })))
const PartnerRefresher = lazy(() => import('./pages/partner/PartnerQuiz').then(m => ({ default: m.PartnerRefresher })))
const PartnerAgreement = lazy(() => import('./pages/partner/PartnerAccount').then(m => ({ default: m.PartnerAgreement })))
const PartnerDashboard = lazy(() => import('./pages/partner/PartnerAccount').then(m => ({ default: m.PartnerDashboard })))
const PartnerTickets = lazy(() => import('./pages/partner/PartnerAccount').then(m => ({ default: m.PartnerTickets })))
const VerifyPartnerPage = lazy(() => import('./pages/partner/PartnerAccount').then(m => ({ default: m.VerifyPartnerPage })))
const LabFilePage = lazy(() => import('./pages/LabFilePage'))
const DoctorProfile = lazy(() => import('./pages/doctor/Profile'))
// 0282: a business's website, at /s/<slug> until <slug>.sehatsandhi.com is wired.
const SiteFromPath = lazy(() => import('./site/SiteApp').then(m => ({ default: m.SiteFromPath })))
const BusinessLanding = lazy(() => import('./pages/business/BusinessLanding'))
const BusinessRegister = lazy(() => import('./pages/business/BusinessRegister'))
const WhatsAppBookingDemo = lazy(() => import('./pages/business/WhatsAppBookingDemo'))
const InvoicePage = lazy(() => import('./pages/InvoicePage'))
const JoinPage = lazy(() => import('./pages/JoinPage'))
const PrescriptionPage = lazy(() => import('./pages/PrescriptionPage'))
const DischargeSummaryPage = lazy(() => import('./pages/DischargeSummaryPage'))
const BillPage = lazy(() => import('./pages/BillPage'))
const AdminLogin = lazy(() => import('./pages/admin/Login'))
const AdminDashboard = lazy(() => import('./pages/admin/Dashboard'))
// Legal/company pages. Linked from SiteFooter on every public page, and
// submitted directly to Meta and Razorpay, so each needs a stable public URL.
const About = lazy(() => import('./pages/About'))
// 0312: Sehatsandhi International — patients from abroad.
const IntlStatic = () => import('./pages/international/IntlStatic')
const IntlData = () => import('./pages/international/IntlData')
const IntlQuoteMod = () => import('./pages/international/IntlQuote')
const IntlHome = lazy(() => IntlStatic().then(m => ({ default: m.IntlHome })))
const IntlFaq = lazy(() => IntlStatic().then(m => ({ default: m.IntlFaq })))
const IntlPlanTrip = lazy(() => IntlStatic().then(m => ({ default: m.IntlPlanTrip })))
const IntlChecklists = lazy(() => IntlStatic().then(m => ({ default: m.IntlChecklists })))
const IntlHowWeCheck = lazy(() => IntlStatic().then(m => ({ default: m.IntlHowWeCheck })))
const IntlCompare = lazy(() => IntlData().then(m => ({ default: m.IntlCompare })))
const IntlTreatments = lazy(() => IntlData().then(m => ({ default: m.IntlTreatments })))
const IntlTreatment = lazy(() => IntlData().then(m => ({ default: m.IntlTreatment })))
const IntlHospitals = lazy(() => IntlData().then(m => ({ default: m.IntlHospitals })))
const IntlHospital = lazy(() => IntlData().then(m => ({ default: m.IntlHospital })))
const IntlCosts = lazy(() => IntlData().then(m => ({ default: m.IntlCosts })))
const IntlQuote = lazy(() => IntlQuoteMod().then(m => ({ default: m.IntlQuote })))
const IntlTrack = lazy(() => IntlQuoteMod().then(m => ({ default: m.IntlTrack })))
const AuditPage = lazy(() => import('./pages/international/AuditPage'))
const IntlSavings = lazy(() => import('./pages/international/IntlSavings'))
const IntlPartners = lazy(() => import('./pages/international/IntlPartners'))
const IntlArticles = lazy(() => import('./pages/international/IntlArticles').then(m => ({ default: m.IntlArticles })))
const IntlArticle = lazy(() => import('./pages/international/IntlArticles').then(m => ({ default: m.IntlArticle })))
const Contact = lazy(() => import('./pages/Contact'))
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy'))
const Terms = lazy(() => import('./pages/Terms'))
const RefundPolicy = lazy(() => import('./pages/RefundPolicy'))
const DataDeletion = lazy(() => import('./pages/DataDeletion'))
const DeleteAccount = lazy(() => import('./pages/DeleteAccount'))
// Patients on the website (sehatsandhi.com/my) — the app's patient side.
const MyHome = lazy(() => import('./pages/my/MyHome'))
const MyRequests = lazy(() => import('./pages/my/MyHome').then(m => ({ default: m.MyRequests })))
const MyRecords = lazy(() => import('./pages/my/MyRecords'))
const MyChat = lazy(() => import('./pages/my/MyRecords').then(m => ({ default: m.MyChat })))
const MyOrder = lazy(() => import('./pages/my/MyForms').then(m => ({ default: m.MyOrder })))
const MyAmbulance = lazy(() => import('./pages/my/MyForms').then(m => ({ default: m.MyAmbulance })))
const MyInsurance = lazy(() => import('./pages/my/MyForms').then(m => ({ default: m.MyInsurance })))
const MyRate = lazy(() => import('./pages/my/MyForms').then(m => ({ default: m.MyRate })))
const MyBook = lazy(() => import('./pages/my/MyBook'))
const CampsPage = lazy(() => import('./pages/my/MyBook').then(m => ({ default: m.Camps })))

// ── SECURITY: Admin URL is intentionally non-obvious ──
// Never link this path from Navbar, Footer, sitemap,
// or any public page. Bookmark it privately.
const ADMIN_PATH = 'ng-ctrl-2026'

// Gate on a real Supabase session plus admin_users membership, not on a
// sessionStorage flag anyone could set from the console. Both checks are
// asynchronous, so the guard renders nothing until it knows — bouncing to the
// login page while the session is still loading would sign the admin out on
// every refresh.
//
// This is defence in depth, not the defence itself: RLS is what actually stops
// a non-admin reading anything (migration 0012). Editing this component in
// devtools gets you an empty dashboard.
const AdminGuard = ({ children }: { children: React.ReactNode }) => {
  const [state, setState] = useState<'checking' | 'in' | 'out'>('checking')

  useEffect(() => {
    let cancelled = false
    const check = async () => {
      const { data: { session } } = await supabase.auth.getSession()
      if (cancelled) return
      if (!session) { setState('out'); return }

      // The password question comes FIRST, and 0081 is why. admin_users has one
      // SELECT policy and it is sehat_is_admin(), which that migration gates on
      // password age — so an expired admin reads no row and would be told they
      // are not an admin and bounced back to the login screen, with the
      // change-password screen on the other side of a door they can no longer
      // open. Letting them in here hands them to PasswordGate, which blocks
      // everything until they fix it. RLS is still refusing them every row
      // meanwhile, so this admits nobody to anything.
      const pw = await fetchPasswordState()
      if (cancelled) return
      if (mustChangeNow(pw)) { setState('in'); return }

      const { data } = await supabase
        .from('admin_users').select('role').eq('auth_uid', session.user.id).maybeSingle()
      if (!cancelled) setState(data ? 'in' : 'out')
    }
    check()
    // Signing out in another tab should close this one too.
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
      if (!session) setState('out')
    })
    return () => { cancelled = true; sub.subscription.unsubscribe() }
  }, [])

  if (state === 'checking') {
    return <div className="min-h-screen flex items-center justify-center text-gray-400">…</div>
  }
  return state === 'in' ? <>{children}</> : <Navigate to={`/${ADMIN_PATH}`} replace />
}

// Global floating WhatsApp button. Hidden on the business onboarding wizard:
// that flow has its own "Activate on WhatsApp" action, and the floater sits on
// top of the step footer's buttons. Hidden on the booking demo for the same
// reason with sharper consequences — that page has its own "Book on WhatsApp"
// button, and a demo derails completely if the presenter taps the floater and
// gets bounced out to real WhatsApp mid-walkthrough.
const FLOAT_HIDDEN_PATHS = ['/business/register', '/doctor/register', '/business/booking-demo', '/meet/wall']

// One page_view per route change. Placed inside the router so it sees client
// navigations, which never reload the page and would otherwise go uncounted.
// Admin, invoice and patient-document paths are skipped: those are our own
// screens and a customer's private link, neither of which belongs in product
// analytics.
//
// For /rx/, /ds/ and /bill/ this is not a preference, it is the whole access
// model. The tracker sends page_location, which is the URL including the token —
// so tracking these would hand every one of them to Google Analytics, where
// anyone with report access could open a patient's medicines, their hospital
// stay, or what they were charged for it.
// /emi/ (0326) is a patient's EMI case link; /partner/ pages are a partner's own (0331).
const TRACK_EXCLUDED = [`/${ADMIN_PATH}`, '/invoice/', '/rx/', '/ds/', '/bill/', '/lab/', '/my', '/c/', '/emi/', '/partner/']

const PageViewTracker = () => {
  const { pathname } = useLocation()
  const excluded = TRACK_EXCLUDED.some(p => pathname.startsWith(p))

  useEffect(() => {
    if (excluded) return
    track('page_view', { path: pathname })
    // GA4's snippet in index.html fires one page_view on load and never again,
    // so every client navigation after the first would be missing from GA
    // without this. Sent as a manual event with the path we resolved, not the
    // one gtag would read off the URL, so the two systems agree on what a page
    // view is and the admin/invoice exclusions above hold on both.
    gaPageView(pathname)
  }, [pathname, excluded])

  // Location is per visit, not per page, so this runs once and the module keeps
  // its own heartbeat afterwards. Not started at all if the visitor's first
  // landing is an excluded path — an admin session is not a visitor to map.
  useEffect(() => {
    if (excluded) return
    startLocationTracking()
  }, [excluded])

  return null
}

const WhatsAppFloat = () => {
  const { pathname } = useLocation()
  // A clinic's website (/s/…) books with that clinic, not Sehatsandhi's assistant.
  // /international has its own button, to the international coordinator's number.
  if (FLOAT_HIDDEN_PATHS.includes(pathname) || pathname.startsWith('/s/') || pathname.startsWith('/demo/') || pathname.startsWith('/business/print/') || pathname.startsWith('/international') || pathname.startsWith('/audit/') || pathname.startsWith('/partner') || pathname.startsWith('/verify/')) return null
  return (
    <a href={waLink()}
       target="_blank" rel="noreferrer"
       onClick={() => track('whatsapp_click', { path: pathname })}
       className="fixed bottom-6 right-6 w-14 h-14 bg-[#25D366] rounded-full flex items-center justify-center shadow-lg hover:scale-110 transition-transform z-50"
       title="Book appointment on WhatsApp">
      <svg className="w-7 h-7 text-white fill-current" viewBox="0 0 24 24">
        <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
      </svg>
    </a>
  )
}

export default function App() {
  return (
    <LanguageProvider>
      <BrowserRouter>
        {/* Outside <Routes> so the staging warning is present on every page. */}
        <StagingBanner />
        {/* Not on a clinic's website (/s/…): Sehatsandhi's analytics question is not theirs to ask. */}
        {!window.location.pathname.startsWith('/s/') && <AnalyticsConsent />}
        <Suspense fallback={
          <div className="min-h-screen flex items-center justify-center text-gray-400 text-sm">
            Loading…
          </div>
        }>
        <Routes>
          {/* ── Customer flow ───────────────────────────────────────────────
              A patient arrives from a WhatsApp or SMS link, finds a clinic and
              taps through to it. One clean full-screen page, then the listing
              pages the search leads to — no site nav or footer anywhere in it. */}
          <Route path="/" element={<PatientHome />} />
          <Route path="/browse" element={<Browse />} />
          <Route path="/speciality/:specId/:areaSlug" element={<SpecialityLanding />} />
          <Route path="/doctor/:slug" element={<DoctorProfile />} />
          <Route path="/s/:slug/*" element={<SiteFromPath />} />

          {/* ── Business flow ───────────────────────────────────────────────
              /business is the whole pitch on one page — how it works, pricing
              and who can list are anchors within it, not separate routes. The
              only places to go from there are register and log in. */}
          <Route path="/business" element={<BusinessLanding />} />
          <Route path="/business/register" element={<BusinessRegister />} />
          {/* The other door. Same wizard, but it registers the PERSON and gives
              them a listing of their own, rather than registering an
              establishment and attaching whoever works there. */}
          <Route path="/doctor/register" element={<BusinessRegister mode="doctor" />} />
          <Route path="/business/login" element={<DoctorLogin />} />
          {/* A new staff member sets up their login from the invite link. */}
          <Route path="/join/:token" element={<JoinPage />} />
          <Route path="/business/dashboard" element={<PasswordGate><DoctorDashboard /></PasswordGate>} />
          <Route path="/business/print/opd/:id" element={<PasswordGate><OpdSlipPage /></PasswordGate>} />
          <Route path="/business/print/qr/:id" element={<PasswordGate><QrPosterPage /></PasswordGate>} />
          <Route path="/business/print/pharmacy/:id" element={<PasswordGate><PharmacyBillPage /></PasswordGate>} />
          <Route path="/business/print/ipd-medicines/:id" element={<PasswordGate><IpdMedicineStatement /></PasswordGate>} />

          {/* Presentation view of the WhatsApp booking journey, for showing
              stakeholders the flow while the AISensy integration is built. All
              local fixtures — no backend, nothing to set up before a demo. */}
          <Route path="/business/booking-demo" element={<WhatsAppBookingDemo />} />

          {/* Tax invoice, opened by unguessable token from a WhatsApp or email
              link — so deliberately no login and no header. It carries the
              footer, but print:hidden: a saved PDF should be the invoice and
              nothing else. */}
          <Route path="/invoice/:token" element={<InvoicePage />} />

          {/* A patient's own prescription, opened from the WhatsApp or email
              link. Same no-login token pattern as the invoice above, but the
              token expires — this is health data about a person, and a link
              forwarded into a family group should not open a year later.
              Carries no header or footer at all: what prints is the slip. */}
          <Route path="/rx/:token" element={<PrescriptionPage />} />
          <Route path="/lab/file/:token" element={<LabFilePage />} />
          <Route path="/lab/:token" element={<LabReportPage />} />
          <Route path="/o/:token" element={<OrderTrack />} />
          {/* 0251: the form a clinic's reception QR opens. */}
          <Route path="/c/:code" element={<CheckinPage />} />
          <Route path="/a/:token" element={<AmbulanceTrack />} />
          <Route path="/i/:token" element={<InsuranceTrack />} />
          {/* 0326: Treatment on EMI — the patient's consent and tracking page. */}
          <Route path="/emi/:token" element={<EmiTrack />} />

          {/* The discharge summary, same no-login token pattern. Its link lasts
              a year rather than 90 days: this is the document patients are told
              to keep and produce at the next hospital, which may be months
              away. Also bare, because what prints is what they carry. */}
          <Route path="/ds/:token" element={<DischargeSummaryPage />} />

          {/* The patient's bill. Not /invoice/ — that one bills a clinic for
              its listing under our GSTIN, and this is a clinic billing a
              patient. Different payer, different payee, money that is never
              ours, and the two must not share a URL any more than they share a
              table. This is the copy that goes to an insurer. */}
          <Route path="/bill/:token" element={<BillPage />} />

          {/* ── Legal ──────────────────────────────────────────────────────
              Reachable from SiteFooter on every public page. Meta's business
              verification and Razorpay's merchant checks both open these
              directly, so the paths are stable and each page stands alone. */}
          <Route path="/international" element={<IntlHome />} />
          <Route path="/international/compare" element={<IntlCompare />} />
          <Route path="/international/treatments" element={<IntlTreatments />} />
          <Route path="/international/treatments/:code" element={<IntlTreatment />} />
          <Route path="/international/hospitals" element={<IntlHospitals />} />
          <Route path="/international/hospitals/:id" element={<IntlHospital />} />
          <Route path="/international/costs" element={<IntlCosts />} />
          <Route path="/international/savings" element={<IntlSavings />} />
          <Route path="/international/partners" element={<IntlPartners />} />
          <Route path="/international/articles" element={<IntlArticles />} />
          <Route path="/international/articles/:slug" element={<IntlArticle />} />
          <Route path="/international/plan-your-trip" element={<IntlPlanTrip />} />
          <Route path="/international/how-we-check" element={<IntlHowWeCheck />} />
          <Route path="/international/checklists" element={<IntlChecklists />} />
          <Route path="/international/faq" element={<IntlFaq />} />
          <Route path="/international/quote" element={<IntlQuote />} />
          <Route path="/international/track/:token" element={<IntlTrack />} />
          <Route path="/audit/:token" element={<AuditPage />} />
          <Route path="/about" element={<About />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="/meet" element={<DoctorsMeet />} />
          <Route path="/meet/ask" element={<MeetAsk />} />
          <Route path="/demo/:token" element={<DemoClinic />} />
          <Route path="/meet/wall" element={<MeetWall />} />
          <Route path="/my" element={<MyHome />} />
          <Route path="/my/requests" element={<MyRequests />} />
          <Route path="/my/records" element={<MyRecords />} />
          <Route path="/my/chat/:business" element={<MyChat />} />
          <Route path="/my/order" element={<MyOrder />} />
          <Route path="/my/ambulance" element={<MyAmbulance />} />
          <Route path="/my/insurance" element={<MyInsurance />} />
          <Route path="/my/emi" element={<MyEmi />} />
          {/* 0331: Care Partner Program (behind site_settings partner_program_enabled). */}
          <Route path="/partner" element={<PartnerLanding />} />
          <Route path="/partner/how-it-works" element={<PartnerHowItWorks />} />
          <Route path="/partner/login" element={<PartnerLogin />} />
          <Route path="/partner/register" element={<PartnerRegister />} />
          <Route path="/partner/learn" element={<PartnerLearn />} />
          <Route path="/partner/help" element={<PartnerHelp />} />
          <Route path="/partner/quiz/:slug" element={<PartnerModuleQuiz />} />
          <Route path="/partner/exam" element={<PartnerFinalExam />} />
          <Route path="/partner/certify" element={<PartnerCertify />} />
          <Route path="/partner/pay" element={<PartnerCertify />} />
          <Route path="/partner/renew" element={<PartnerRenew />} />
          <Route path="/partner/refresher" element={<PartnerRefresher />} />
          <Route path="/partner/agreement" element={<PartnerAgreement />} />
          <Route path="/partner/dashboard" element={<PartnerDashboard />} />
          <Route path="/partner/tickets" element={<PartnerTickets />} />
          <Route path="/verify/:code" element={<VerifyPartnerPage />} />
          <Route path="/my/rate" element={<MyRate />} />
          <Route path="/my/book" element={<MyBook />} />
          <Route path="/camps" element={<CampsPage />} />
          <Route path="/privacy" element={<PrivacyPolicy />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/refund" element={<RefundPolicy />} />
          <Route path="/data-deletion" element={<DataDeletion />} />
          {/* The page the app stores ask for: how to have an account and its data deleted. */}
          <Route path="/delete-account" element={<DeleteAccount />} />
          {/* Aliases. The catch-all below sends an unknown path to the homepage,
              so a reviewer typing the long form of one of these would land on a
              landing page and conclude the policy does not exist. */}
          <Route path="/contact-us" element={<Navigate to="/contact" replace />} />
          <Route path="/privacy-policy" element={<Navigate to="/privacy" replace />} />
          <Route path="/terms-and-conditions" element={<Navigate to="/terms" replace />} />
          <Route path="/terms-of-service" element={<Navigate to="/terms" replace />} />
          <Route path="/refund-policy" element={<Navigate to="/refund" replace />} />
          <Route path="/cancellation-policy" element={<Navigate to="/refund" replace />} />

          {/* Old paths, kept as redirects: they are in customers' WhatsApp
              history and on anything already printed. */}
          <Route path="/doctor/login" element={<Navigate to="/business/login" replace />} />
          <Route path="/doctor/dashboard" element={<Navigate to="/business/dashboard" replace />} />

          {/* Admin — hidden, never linked publicly */}
          <Route path={`/${ADMIN_PATH}`} element={<AdminLogin />} />
          <Route path={`/${ADMIN_PATH}/dashboard`} element={<AdminGuard><PasswordGate idle="admin" loginPath={`/${ADMIN_PATH}`}><AdminDashboard /></PasswordGate></AdminGuard>} />

          {/* Legacy /admin path — redirect to home, don't reveal new path */}
          <Route path="/admin" element={<Navigate to="/" replace />} />
          <Route path="/admin/dashboard" element={<Navigate to="/" replace />} />

          {/* Fallback */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>

        <PageViewTracker />
        <WhatsAppFloat />
      </BrowserRouter>
    </LanguageProvider>
  )
}
