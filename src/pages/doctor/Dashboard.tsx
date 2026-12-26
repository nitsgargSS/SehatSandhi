import { useInsuranceEnabled } from '../../hooks/useInsurance'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Calendar, MapPin, LogOut, User, Star, Clock, Plus, X, Users, TrendingUp, FileText, UserSearch, BedDouble, ListOrdered, MessageCircle, Pill, IndianRupee, FlaskConical, Package, Ambulance, ShieldCheck, Globe, Megaphone, HandCoins } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import StatusBadge from '../../components/StatusBadge'
import { Spinner } from '../../components/Loading'
import { money, shortDate, isoDate } from '../../lib/format'
import { BIZ, takesAppointments, verticalFor, hasPractitioners, VerticalKey } from '../business/shared'
import { registerPractitioner, attachPractitioner } from '../../lib/identityApi'
import Patients from './Patients'
import Wards from './Wards'
import Queue from './Queue'
import { getMyRole, isBusinessRole, isClinicalRole, mayPrescribe, hasPatientRecords, getModuleAccess, RoleLookup, ModuleAccess, AffiliationRole } from '../../lib/identityApi'
import RevenuePanel from './RevenuePanel'
import WebsiteVisitsCard from './WebsiteVisitsCard'
import PharmacyPanel from './PharmacyPanel'
import OrdersPanel from './OrdersPanel'
import TripsPanel from './TripsPanel'
import LeadsPanel from './LeadsPanel'
import MessagesPanel from './MessagesPanel'
import { unreadCount } from '../../lib/messagesApi'
import CollectionsPanel from './CollectionsPanel'
import PatientReportPanel from './PatientReportPanel'
import LabPanel from './LabPanel'
import PatientAreasPanel from './PatientAreasPanel'
import WhatsAppPanel from './WhatsAppPanel'
import { MyTrial, myTrial } from '../../lib/trialApi'
import PlanStatusCard from './PlanStatusCard'
import PayListingPanel from './PayListingPanel'
import { MyPractice, DoctorsOverview, OpdFee } from './DoctorWorkspace'
import LetterheadSettings from './LetterheadSettings'
import AbdmSettings from './AbdmSettings'
import SurgeryMessagePlans from './SurgeryMessagePlans'
import PartnerLedger from './PartnerLedger'
import ClinicQrCard from './ClinicQrCard'
import { doctorAddon, DoctorAddonQuote, loadRazorpayCheckout, verifyRazorpayPayment } from '../../lib/businessApi'
import PublicProfileEditor from './PublicProfileEditor'
import WebsitePanel from './WebsitePanel'
import InternationalPanel from './InternationalPanel'
import IntlInvite from './IntlInvite'
import SocialPostsPanel from './SocialPostsPanel'
import EmiPanel from './EmiPanel'
import LenderPanel from './LenderPanel'
import { BusinessPartnerCard } from '../business/PartnerReferral'
import { financeEnabled, type EmiSource } from '../../lib/financeApi'
import { usePricing, monthlyAppliesTo } from '../../hooks/usePricing'
import { Business, Appointment, PracticeLocation, SPECIALITIES } from '../../types'
import { usePublicAreas } from '../../hooks/useServiceAreas'

// What a person does at this clinic. The affiliation carries it, not the login,
// because the same doctor can be a consultant here and the owner elsewhere —
// and it is what 0057 reads to decide who sees the medical record.
//
// 'owner' is not offered. It is granted by signing the clinic up, and a screen
// that hands it out is a screen that hands out the ability to change the GSTIN.
// Who keeps a staff roster here. A lab has no doctors patients book, but it
// has pathologists and radiologists who approve reports, and technicians
// (the Nurse role) — the Lab tab tells it to add them — so it gets Your team too.
const hasTeam = (v: VerticalKey) => hasPractitioners(v) || v === 'lab' || v === 'pharmacy' || v === 'ambulance'

const ROSTER_ROLES: [string, string, string][] = [
  ['doctor',       'Doctor',       'Sees patients, prescribes, reads the full record'],
  ['nurse',        'Nurse',        'Registers OPD patients, runs the queue, records vitals and charts the ward — for their doctors. Cannot prescribe'],
  ['receptionist', 'Reception',    'Queue, beds and billing — no medical record'],
  // 0271: the lab's own staff.
  ['lab_technician', 'Lab technician', 'Lab only: tests, packages and prices, samples and results. Cannot sign reports; no patient records or money'],
  ['manager',      'Manager',      'Everything reception and nurses do, for every patient, plus staff and the pharmacy. Not the plan, bills or WhatsApp'],
]
// 0189: a medical store's own people. A helper often delivers too — anyone
// here can be sent out with an order; the delivery role sees only that.
const PHARMACY_ROLES: [string, string, string][] = [
  ['pharmacist', 'Pharmacist / helper', 'Accepts, prices and packs orders, keeps stock and bills — and can deliver'],
  ['delivery',   'Delivery',            'Sees only the orders handed to them; marks each delivered with the amount collected'],
  ['manager',    'Manager',             'Everything the pharmacist does, plus the team. Not the plan, bills or WhatsApp'],
]
// 0191: an ambulance service's crew.
const AMBULANCE_ROLES: [string, string, string][] = [
  ['driver',  'Driver',  'Gets every request in your areas on their phone, accepts, and runs their own trips'],
  ['manager', 'Manager', 'Assigns drivers and runs every trip, plus the team. Not the plan, bills or WhatsApp'],
]
// 0271: a lab technician only where there is a lab.
const rosterRoles = (v: VerticalKey, labOn = false) => v === 'pharmacy' ? PHARMACY_ROLES : v === 'ambulance' ? AMBULANCE_ROLES
  : ROSTER_ROLES.filter(([r]) => r !== 'lab_technician' || labOn || v === 'lab')
import { useLanguage } from '../../i18n/LanguageContext'
import { fetchOpenWindows, DAYS_OF_WEEK, AvailabilityTemplate, TimeSlot } from '../../lib/availability'
import { cancelAppointment, rescheduleAppointment, setAppointmentStatus } from '../../lib/appointmentApi'
import { isValidGstin, GST_STATE_NAMES } from '../../hooks/useTaxSettings'
import { StatTile, ColumnChart, BarList, RangePicker, Point } from '../../components/Charts'
import { headcountFor, marginalDoctorCost, describeHeadcount } from '../../../supabase/functions/_shared/headcount'
import StaffCodeModal from './StaffCodeModal'
import LabKindPicker from './LabKindPicker'
import ReviewsCard from './ReviewsCard'
import AddonsPanel from './AddonsPanel'
import PlanAddons, { usePlansLive } from './PlanAddons'
import { MyNurses, NurseLinksLine, UnlinkedNursesAlert, type StaffLite } from './NurseLinks'
import { ClinicLeave, LeaveConflicts, MyLeave, MyWeek } from './LeavePanels'
import { ClinicInvitations, MyInvitations, PersonMatches } from './Invitations'
import DeskBooking from './DeskBooking'
import TodayPanel from './TodayPanel'
import Fold from '../../components/Fold'
import { PractitionerPhoneCard, SetPasswordByCode } from '../../components/MyPhoneAndPassword'
import { linkNurse, listNurseLinks, type NurseLink } from '../../lib/nurseApi'
import { addStaff, findPeople, inviteWhatsAppUrl, listStaffLog, staffInvite, type PersonMatch, type StaffAction, type StaffChangeDone, type StaffInvite, type StaffLogRow } from '../../lib/staffApi'
import { phoneProblem } from '../../lib/credentials'
import PhoneError from '../../components/PhoneError'


interface CampOffer {
  id: string
  camp_type: 'free_camp' | 'special_offer'
  title: string
  description: string
  services_offered: string | null
  date_from: string
  date_to: string
  time_slot: string | null
  pin_codes: string[]
  status: string
  created_at: string
}

export default function DoctorDashboard() {
  const { t } = useLanguage()
  const [doctor, setDoctor] = useState<Business | null>(null)
  // Every listing this login reaches. One WhatsApp number can carry more than
  // one — a clinic and a pharmacy run by the same family — and before this the
  // dashboard could only ever show one of them.
  const [listings, setListings] = useState<Business[]>([])
  // Which listing the dashboard is showing. Switching sets this, and the load
  // effect keys on it, so appointments/staff/hours all follow — setting only
  // `doctor` would have left one listing's name above another's data.
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // A failed lookup used to be indistinguishable from having no listing, so a
  // paying customer was told to go and register again.
  const [loadError, setLoadError] = useState(false)
  // Shown only on the no-listing screen. Someone stuck there needs to know
  // WHICH account they are stuck as — that is usually the whole explanation.
  const [signedInAs, setSignedInAs] = useState('')
  const [appointments, setAppointments] = useState<Appointment[]>([])
  // Appointment actions. Cancelling asks for a reason and rescheduling shows the
  // doctor's real open slots, so neither is a blind click.
  const [apptBusy, setApptBusy] = useState<string | null>(null)
  const [apptError, setApptError] = useState('')
  const [cancelling, setCancelling] = useState<Appointment | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [rescheduling, setRescheduling] = useState<Appointment | null>(null)
  const [reschedDate, setReschedDate] = useState(() => isoDate())
  const [camps, setCamps] = useState<CampOffer[]>([])
  const [loading, setLoading] = useState(true)
  // Consolidated from 6 tabs to 3 — Today / Schedule / Clinic —
  // so a busy or less tech-savvy doctor sees one obvious default
  // (today's patients) instead of having to figure out which of
  // six tabs has what they need.
  // 0280: a billing message links straight to ?tab=plan.
  const [tab, setTab] = useState<'today' | 'queue' | 'appointments' | 'patients' | 'beds' | 'schedule' | 'clinic' | 'bills' | 'plan' | 'whatsapp' | 'reports' | 'mypractice' | 'myaccount' | 'doctors' | 'pharmacy' | 'collections' | 'patientreport' | 'lab' | 'orders' | 'trips' | 'leads' | 'messages' | 'website' | 'social' | 'international' | 'emi' | 'lender'>(
    () => (['plan', 'whatsapp', 'bills', 'website', 'social', 'international'].includes(new URLSearchParams(window.location.search).get('tab') ?? '')
      ? new URLSearchParams(window.location.search).get('tab') as 'plan' : 'today'))

  // What this login is at this business, and whether the database has a role
  // system to ask at all. Starts enforced-with-no-role so nothing extra is
  // drawn during the moment the spinner covers.
  const [role, setRole] = useState<RoleLookup>({ role: null, enforced: true })

  // Whether this database has the patient-records schema under it. The EMR tabs
  // are built and shipped; production may not have run 0047-0054 yet, and a tab
  // that opens onto a 404 is worse than a tab that is not there.
  const [emr, setEmr] = useState(false)

  // Which clinical systems this business has PAID for (0060). Separate question
  // from `emr`, which asks whether the schema exists at all: a database can have
  // the tables while this particular clinic has bought neither module.
  const [access, setAccess] = useState<ModuleAccess>({ opd: false, ipd: false })

  // ── Bills ──
  // Until now the only copy of an invoice was the WhatsApp link sent once at
  // payment, plus our admin panel. The first renewal produces someone asking
  // what they paid and when, and they had no way to look.
  interface Bill {
    invoice_number: string; invoice_date: string
    period_start: string | null; period_end: string | null; months: number | null
    taxable_value: string; gst_rate: string
    cgst_amount: string; sgst_amount: string; igst_amount: string
    total_amount: string; status: string; public_token: string | null
  }
  const [bills, setBills] = useState<Bill[]>([])
  const [billsLoading, setBillsLoading] = useState(false)

  useEffect(() => {
    if (tab !== 'bills' || !doctor) return
    let cancelled = false
    setBillsLoading(true)
    supabase.from('invoices')
      .select('invoice_number, invoice_date, period_start, period_end, months, taxable_value, gst_rate, cgst_amount, sgst_amount, igst_amount, total_amount, status, public_token')
      .order('invoice_date', { ascending: false })
      .then(({ data }) => {
        if (cancelled) return
        // No doctor_id filter needed: RLS returns only this clinic's own rows,
        // and for a hospital that means every listing on its number.
        setBills((data as Bill[]) || [])
        setBillsLoading(false)
      })
    return () => { cancelled = true }
  }, [tab, doctor])


  // ── All appointments ──
  // The dashboard used to load 20 rows ordered by creation time and nothing
  // else, so a clinic could not see its own history, could not look a patient
  // up, and could not see next week. The month figure was counted from those
  // same 20 rows, so it quietly under-reported past the twentieth booking.
  interface ApptCounts { total: number; month: number; newPatients: number }
  const [counts, setCounts] = useState<ApptCounts>({ total: 0, month: 0, newPatients: 0 })

  const [allAppts, setAllAppts] = useState<Appointment[]>([])
  const [apptLoading, setApptLoading] = useState(false)
  const [apptFrom, setApptFrom] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() - 30); return isoDate(d)
  })
  const [apptTo, setApptTo] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() + 30); return isoDate(d)
  })
  const [apptStatus, setApptStatus] = useState<string>('all')
  const [apptSearch, setApptSearch] = useState('')
  // 26 Oct 2026: the desk booking form opens on a button.
  const [bookOpen, setBookOpen] = useState(false)
  // 0121: one doctor's bookings, or everyone's.
  const [apptDoctor, setApptDoctor] = useState<string>('all')

  // A number at the top opens the appointments behind it: everything else cleared.
  const openAppointments = (from: string, to: string) => {
    setApptFrom(from); setApptTo(to); setApptStatus('all'); setApptDoctor('all'); setApptSearch('')
    setTab('appointments')
  }

  const loadAllAppointments = async (doctorId: string) => {
    setApptLoading(true)
    // Filtered in the database, not in the browser: a busy clinic's full history
    // is not something to download so it can be thrown away client-side.
    let q = supabase.from('appointments').select('*')
      .eq('business_id', doctorId)
      .gte('slot_datetime', `${apptFrom}T00:00:00`)
      .lte('slot_datetime', `${apptTo}T23:59:59`)
      .order('slot_datetime', { ascending: false })
      .limit(500)
    if (apptStatus !== 'all') q = q.eq('status', apptStatus)
    if (apptDoctor !== 'all') q = apptDoctor === 'none' ? q.is('practitioner_id', null) : q.eq('practitioner_id', apptDoctor)
    const { data } = await q
    setAllAppts((data as Appointment[]) || [])
    setApptLoading(false)
  }

  const visibleAppts = allAppts.filter(a => {
    const t = apptSearch.trim().toLowerCase()
    if (!t) return true
    return (a.patient_name ?? '').toLowerCase().includes(t)
      || (a.patient_phone ?? '').includes(t)
  })

  // ── Reports ──
  interface ReportRow {
    day: string; times_listed: number; profile_views: number; whatsapp_clicks: number
    unique_visitors: number; bookings: number; completed: number; cancelled: number; no_show: number
  }
  // Pincode → area name, from the database. This was PIN_CODES, a compiled-in
  // Yamuna Nagar list, so a clinic in Jaipur saw bare digits where a Yamuna
  // Nagar one saw a name. Both call sites already fell back to the code, so an
  // empty map degrades to exactly what it always showed for an unknown pincode.
  const { areas: publicAreas } = usePublicAreas()
  const { plan: pricingPlan, verticals: pricingVerticals } = usePricing()
  const [showPay, setShowPay] = useState(false)
  const areaName = useMemo(
    () => new Map(publicAreas.map(a => [a.pin_code, a.area_name])),
    [publicAreas])

  const [reportDays, setReportDays] = useState(30)
  const [report, setReport] = useState<ReportRow[]>([])
  const [reportLoading, setReportLoading] = useState(false)

  useEffect(() => {
    if (tab !== 'appointments' || !doctor) return
    loadAllAppointments(doctor.id)
  }, [tab, doctor, apptFrom, apptTo, apptStatus, apptDoctor])

  useEffect(() => {
    if (tab !== 'reports' || !doctor) return
    let cancelled = false
    setReportLoading(true)
    supabase.rpc('sehat_business_report', { p_business_id: doctor.id, p_days: reportDays })
      .then(({ data }) => {
        if (cancelled) return
        setReport((data as ReportRow[]) || [])
        setReportLoading(false)
      })
    return () => { cancelled = true }
  }, [tab, doctor, reportDays])

  const rTotal = (k: keyof ReportRow) => report.reduce((a, r) => a + (Number(r[k]) || 0), 0)

  // GSTIN, editable by the clinic itself. doctors_update_own already permits a
  // signed-in clinic to update its own row, so this needs no new policy.
  // ── Hospital roster ──
  // Only present when this listing belongs to an organisation. A solo practice
  // never sees any of it.
  /** Everyone attached to this business, with the person joined on. */
  interface RosterRow {
    id: string
    practitioner_id: string
    role: string
    is_primary: boolean
    consultation_fee: number
    status: string
    /** 0140: added mid-term past the included doctors; live once paid. */
    awaiting_payment?: boolean
    /** 0149: sees every admitted patient, whoever the doctor. */
    ward_nurse?: boolean
    practitioners: {
      id: string; full_name: string; speciality: string | null
      qualification: string | null; reg_number: string | null; status: string
      // Read so the roster can say who cannot sign in. It is the only thing
      // that gets somebody a login — clinic-otp matches on it.
      phone: string | null
      /** 0139: how they sign in, and whether they ever have. */
      email?: string | null
      auth_uid?: string | null
    } | null
  }
  const [roster, setRoster] = useState<RosterRow[]>([])
  // Which practitioner this session IS, where it is one at all. A clinic owner
  // or a receptionist is nobody on the roster, so this stays null and a visit
  // they record simply carries no practitioner rather than inventing one.
  const [myPractitionerId, setMyPractitionerId] = useState<string | null>(null)
  // Who is signed in, shown beside the clinic's name: on a shared desk PC the
  // clinic name alone says nothing about whose hands the records are in.
  const [myName, setMyName] = useState('')
  // The same person, but only when they are a doctor here. Nurses, reception
  // and managers have a practitioner row too; anywhere that means "the doctor"
  // (the queue's view, a new token's doctor, a new patient's doctor, My
  // practice) must use this, or they get treated as the doctor.
  const myDoctorId = myPractitionerId && (!role.enforced || role.role === 'doctor' || role.role === 'owner')
    ? myPractitionerId : null
  // A patient another tab asked to open (My practice, Doctors → Patients).
  const [openMember, setOpenMember] = useState<string | null>(null)
  // 0197: unread patient messages, for the tab label.
  const [msgUnread, setMsgUnread] = useState(0)
  useEffect(() => {
    if (!doctor?.id) return
    const tick = () => unreadCount(doctor.id).then(setMsgUnread).catch(() => {})
    tick(); const i = setInterval(tick, 60_000)
    return () => clearInterval(i)
  }, [doctor?.id])
  // 0182: a visit to open with the patient — the queue's Consult.
  const [openVisit, setOpenVisit] = useState<string | null>(null)
  // 0284: the bed board opens a patient straight on their stay (pane 'ipd').
  const [openPane, setOpenPane] = useState<'ipd' | null>(null)
  const openPatient = (memberId: string, visitId: string | null = null, pane: 'ipd' | null = null) => { setOpenMember(memberId); setOpenVisit(visitId); setOpenPane(pane); setTab('patients') }
  // A screen deep inside a tab asks for another one: the Send menu's "add WhatsApp to your plan".
  useEffect(() => {
    const go = (e: Event) => { const t = (e as CustomEvent<string>).detail; if (t === 'plan' || t === 'whatsapp') setTab(t) }
    window.addEventListener('sehat:open-tab', go)
    return () => window.removeEventListener('sehat:open-tab', go)
  }, [])
  const [rosterBusy, setRosterBusy] = useState(false)
  const [rosterErr, setRosterErr] = useState('')
  // 0147: a staff change waiting for its emailed code, and the record of past ones.
  const [staffChange, setStaffChange] = useState<{
    action: StaffAction; person: { id: string; name: string; currentRole?: string | null }; role?: string | null
  } | null>(null)
  const [staffLog, setStaffLog] = useState<StaffLogRow[]>([])
  // 0151: people already on Sehatsandhi who match the add form's email/phone.
  const [personMatches, setPersonMatches] = useState<PersonMatch[] | null>(null)
  // 0149: which nurse works for which doctor.
  const [nurseLinks, setNurseLinks] = useState<NurseLink[]>([])
  const [showAddDoc, setShowAddDoc] = useState(false)
  const [feeFor, setFeeFor] = useState<string | null>(null)
  // 0139: invite a doctor to log in and set up their profile.
  const [emailFor, setEmailFor] = useState<string | null>(null)
  const [emailDraft, setEmailDraft] = useState('')
  // 0140: pay for a doctor added mid-term, pro rata to the plan's end.
  const [addonQuote, setAddonQuote] = useState<Record<string, DoctorAddonQuote>>({})
  const quoteAddon = async (practitionerId: string) => {
    if (!doctor) return
    try {
      const q = await doctorAddon(doctor.id, practitionerId, 'quote')
      setAddonQuote(m => ({ ...m, [practitionerId]: q }))
    } catch (e) {
      const msg = (e as Error).message
      if (/released|no extra fee/i.test(msg)) { await loadRoster(doctor.id); setRosterErr('✓ No extra fee is due — the doctor is live.') }
      else setRosterErr(msg)
    }
  }
  const payAddon = async (practitionerId: string) => {
    if (!doctor) return
    setRosterBusy(true); setRosterErr('')
    try {
      const order = await doctorAddon(doctor.id, practitionerId, 'order')
      await loadRazorpayCheckout()
      const Razorpay = (window as unknown as { Razorpay: new (o: unknown) => { open: () => void } }).Razorpay
      new Razorpay({
        key: order.keyId, amount: order.amountPaise, currency: order.currency, order_id: order.orderId,
        name: 'Sehatsandhi Business', description: `${doctor.name} · ${order.doctor} until ${shortDate(order.termEnd)}`,
        prefill: { name: doctor.name, email: doctor.email || undefined },
        remember_customer: false,
        modal: { ondismiss: () => setRosterBusy(false) },
        handler: async (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          const v = await verifyRazorpayPayment({ orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature, paymentRowId: order.paymentRowId })
          setRosterBusy(false)
          if (v.ok) { setRosterErr(`✓ Paid. ${order.doctor} is live.`); await loadRoster(doctor.id) }
          else setRosterErr('Payment could not be verified. If money was deducted, our team will reconcile it.')
        },
      }).open()
    } catch (e) { setRosterErr((e as Error).message); setRosterBusy(false) }
  }

  // What a new staff member was sent, and a WhatsApp button for the clinic to
  // forward the link by hand while automatic WhatsApp sending is off.
  const [inviteShare, setInviteShare] = useState<StaffInvite | null>(null)
  const inviteSentence = (i: StaffInvite) => {
    const via = [i.email === 'sent' && 'email', i.whatsapp === 'sent' && 'WhatsApp'].filter(Boolean).join(' and ')
    const what = i.setUp ? 'a link to set up their login' : 'a note to sign in'
    return via ? `We've sent them ${what} by ${via}.`
      : `We could not send ${what}${i.email !== 'no address' && i.email !== 'not sent' ? ` (${i.email})` : ''} — use the WhatsApp button below.`
  }
  const inviteDoctor = async (practitionerId: string, name: string) => {
    if (!doctor) return
    setRosterErr(''); setInviteShare(null)
    try {
      const i = await staffInvite(doctor.id, practitionerId, true)
      setRosterErr(`✓ ${name}: ${inviteSentence(i)}`)
      if (i.phone && i.whatsapp !== 'sent') setInviteShare(i)
    } catch (e) { setRosterErr((e as Error).message) }
  }
  // Opened before the await so the browser treats it as the click's own window.
  const shareInviteOnWhatsApp = async (practitionerId: string) => {
    if (!doctor) return
    const w = window.open('', '_blank')
    try {
      const i = await staffInvite(doctor.id, practitionerId, false)
      if (!i.phone) { w?.close(); setRosterErr('They have no mobile number on file. Add one, or send the email invite.'); return }
      if (w) w.location.href = inviteWhatsAppUrl(i); else window.location.href = inviteWhatsAppUrl(i)
    } catch (e) { w?.close(); setRosterErr((e as Error).message) }
  }
  const saveDoctorEmail = async (practitionerId: string, name: string) => {
    if (!doctor) return
    setRosterErr('')
    const { error } = await supabase.rpc('sehat_set_doctor_email', { p_business: doctor.id, p_practitioner: practitionerId, p_email: emailDraft })
    if (error) { setRosterErr(error.message); return }
    setEmailFor(null)
    await loadRoster(doctor.id)
    await inviteDoctor(practitionerId, name)
  }
  const [docForm, setDocForm] = useState({ name: '', speciality: '', qualification: '', phone: '', email: '', regNumber: '', role: 'doctor' })
  interface PlanTerms {
    doctor_billing: string
    monthly_price: number | null
    included_doctors: number
    extra_doctor_price: number
  }
  const [plan, setPlan] = useState<PlanTerms | null>(null)

  // The doctor a booking is for, by name (0121). Only places with doctors.
  const doctorNameOf = (id?: string | null) =>
    id ? roster.find(r => r.practitioner_id === id)?.practitioners?.full_name ?? null : null
  const rosterDoctors = roster.filter(r => (r.role === 'doctor' || r.role === 'owner') && r.status !== 'suspended' && r.practitioners)

  const loadRoster = async (businessId: string) => {
    const { data } = await supabase.from('business_practitioners')
      .select('*, practitioners(id, full_name, speciality, qualification, reg_number, status, phone, email, auth_uid)')
      .eq('business_id', businessId)
      .order('sort_order')
    setRoster((data as RosterRow[]) || [])
    // 0147: owners and managers only; RLS gives anyone else an empty list.
    listStaffLog(businessId).then(setStaffLog, () => setStaffLog([]))
    listNurseLinks(businessId).then(setNurseLinks, () => setNurseLinks([]))
  }
  const staffLite: StaffLite[] = roster.filter(r => r.practitioners).map(r => ({
    id: r.practitioner_id, name: r.practitioners!.full_name, role: r.role ?? 'doctor', status: r.status, ward_nurse: r.ward_nurse,
  }))

  /**
   * Add a doctor — attaching one who already exists wherever possible.
   *
   * The old version could only ever create: a consultant who already worked at
   * another hospital was typed in again as a fresh record, and the two copies
   * then drifted. registerPractitioner deduplicates on (council, registration
   * number), so a doctor entered with their real registration resolves to the
   * person already on file.
   */
  const addRosterDoctor = async (picked?: { practitionerId: string }, skipLookup = false) => {
    if (!doctor || (!picked && !docForm.name.trim())) return
    // 0182: the speciality decides the examination form every visit opens with —
    // defaulting to General gave an eye doctor the general form.
    if (!picked && docForm.role === 'doctor' && !docForm.speciality) { setRosterErr('Choose the doctor’s speciality — it decides their examination form.'); return }
    setRosterBusy(true); setRosterErr('')
    try {
      // 0151: someone already on Sehatsandhi is invited, not registered twice.
      if (!picked && !skipLookup) {
        const found = await findPeople(doctor.id, docForm.email, docForm.phone)
        if (found.length) { setPersonMatches(found); return }
      }
      setPersonMatches(null)
      const practitionerId = picked?.practitionerId ?? await registerPractitioner({
        fullName: docForm.name.trim(),
        speciality: docForm.role === 'doctor' ? docForm.speciality : null,
        qualification: docForm.role === 'doctor' ? (docForm.qualification || null) : null,
        regNumber: docForm.role === 'doctor' ? (docForm.regNumber.trim() || null) : null,
        phone: docForm.phone || '',
        email: docForm.email.trim(),
        role: docForm.role,
      })
      // No code to add someone (29 Sep 2026): applied now, and the server sends
      // them the link to set up their login.
      const done = await addStaff({ businessId: doctor.id, practitionerId, role: docForm.role })
      await finishStaffChange(done, {
        action: 'add',
        person: { id: practitionerId, name: docForm.name.trim() || 'this person' },
        role: docForm.role,
      }, done.invite)
    } catch (e) {
      setRosterErr((e as Error).message)
    } finally {
      setRosterBusy(false)
    }
  }

  /** Removing is suspending the AFFILIATION, not the person: they keep working
   *  wherever else they work, and the appointments made here stay attributable. */
  // 0147: both go through an emailed code, with a reason to remove (adding
  // no longer does — see addRosterDoctor). Bring back
  // restores the role they had — it used to make everyone a doctor.
  const setRosterStatus = (d: RosterRow, status: 'suspended' | 'active') => {
    setRosterErr('')
    setStaffChange({
      action: status === 'suspended' ? 'remove' : 'restore',
      person: { id: d.practitioner_id, name: d.practitioners?.full_name ?? 'this person', currentRole: d.role },
    })
  }

  const finishStaffChange = async (done: StaffChangeDone, direct?: typeof staffChange, invite?: StaffInvite | null) => {
    const change = direct ?? staffChange
    setStaffChange(null)
    setInviteShare(null)
    if (!doctor || !change) return
    if (change.action === 'add') {
      setDocForm({ name: '', speciality: '', qualification: '', phone: '', email: '', regNumber: '', role: 'doctor' })
      setShowAddDoc(false)
    }
    const r = done.result
    // A nurse sees and books only for the doctors they are linked to (0149),
    // so a new nurse linked to nobody cannot register a single OPD patient.
    // With one doctor there is only one answer — link them now. With several,
    // the clinic chooses on the nurse's row.
    let linkedTo: string | null = null
    if (change.action === 'add' && change.role === 'nurse' && r.status !== 'invited') {
      const docs = roster.filter(d => d.status !== 'suspended' && (d.role === 'doctor' || d.role === 'owner') && d.practitioner_id !== change.person.id)
      if (docs.length === 1) {
        try {
          await linkNurse(doctor.id, change.person.id, docs[0].practitioner_id)
          linkedTo = docs[0].practitioners?.full_name ?? 'the doctor'
        } catch { /* the Unlinked nurses alert below still prompts for it */ }
      }
    }
    setPersonMatches(null)
    setRosterErr(r.status === 'invited'
      ? `✓ Invitation sent to ${change.person.name}. They join once they accept it from their own dashboard.`
      : r.awaiting_payment
      ? `✓ ${change.person.name} is added and will go live once the extra-doctor fee is paid (see their row).`
      : invite
      ? `✓ ${change.person.name} is added${linkedTo ? ` as a nurse for ${linkedTo} — they can register OPD patients, run the queue and record vitals` : ''}. ${inviteSentence(invite)}`
      : `✓ ${change.person.name}: ${change.action === 'remove' ? 'removed' : change.action === 'restore' ? 'brought back' : change.action === 'add' ? 'added' : 'role changed'}. They have been emailed.`)
    if (invite?.phone && invite.whatsapp !== 'sent') setInviteShare(invite)
    await loadRoster(doctor.id)
    listStaffLog(doctor.id).then(setStaffLog, () => undefined)
  }

  // Doctors that count towards the bill — suspended ones do not, which is
  // the whole reason removing one is worth doing promptly.
  const billableDoctors = roster.filter(d => d.status !== 'suspended' && d.role === 'doctor').length
  // All of this comes from _shared/headcount.ts, which the pricing engine and
  // the signup wizard also use. Computing it here separately is what let this
  // panel go on quoting a superseded model.
  const hc = plan ? headcountFor(plan, billableDoctors) : null
  // The business type's own extra-doctor price (0140) — what is actually
  // charged — with the pricing plan's rule as a fallback on an older database.
  const [typeMarginal, setTypeMarginal] = useState<number | null>(null)
  useEffect(() => {
    if (!showAddDoc || !doctor) return
    supabase.rpc('sehat_extra_doctor_monthly', { p_business: doctor.id, p_practitioner: '00000000-0000-0000-0000-000000000000' })
      .then(({ data, error }) => setTypeMarginal(error ? null : Number(data ?? 0)))
  }, [showAddDoc, doctor, roster.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const marginalCost = typeMarginal ?? (plan ? marginalDoctorCost(plan, billableDoctors) : 0)
  const headcountSentence = plan ? describeHeadcount(plan, billableDoctors) : null

  const [gstinDraft, setGstinDraft] = useState('')
  const [gstSaving, setGstSaving] = useState(false)
  const [gstMsg, setGstMsg] = useState('')
  useEffect(() => { setGstinDraft(doctor?.gstin ?? '') }, [doctor?.gstin])

  const saveGstin = async () => {
    if (!doctor) return
    setGstSaving(true); setGstMsg('')
    const value = gstinDraft.trim()
    const { error } = await supabase.from('businesses').update({
      gstin: value || null,
      // Derived, never typed separately — it is the first two digits by
      // definition, and letting them drift apart would misstate the tax split.
      state_code: value ? value.slice(0, 2) : null,
    }).eq('id', doctor.id)
    setGstSaving(false)
    setGstMsg(error ? `Could not save: ${error.message}` : 'Saved.')
    if (!error) setDoctor({ ...doctor, gstin: value || undefined })
    setTimeout(() => setGstMsg(''), 4000)
  }
  // ── Practice locations ──
  // A doctor may sit in several places. Hours and capacity are per location,
  // because "Mon-Wed Jagadhri, Thu-Sat Radaur" is the whole point.
  const [locations, setLocations] = useState<PracticeLocation[]>([])
  const [activeLoc, setActiveLoc] = useState<string>('')
  const [locForm, setLocForm] = useState({ name: '', address: '', pin_code: '', phone: '' })
  const [showAddLoc, setShowAddLoc] = useState(false)
  const [locBusy, setLocBusy] = useState(false)

  const loadLocations = async (doctorId: string) => {
    const { data } = await supabase.from('practice_locations')
      .select('*').eq('business_id', doctorId).eq('is_active', true)
      .order('is_primary', { ascending: false }).order('created_at')
    const rows = (data as PracticeLocation[]) || []
    setLocations(rows)
    setActiveLoc(cur => cur && rows.some(r => r.id === cur) ? cur : (rows[0]?.id ?? ''))
  }

  const addLocation = async () => {
    if (!doctor || !locForm.name.trim()) return
    setLocBusy(true)
    const { error } = await supabase.from('practice_locations').insert({
      business_id: doctor.id,
      name: locForm.name.trim(),
      address: locForm.address.trim() || null,
      pin_code: locForm.pin_code.trim() || null,
      phone: locForm.phone.trim() || null,
      // Never primary on creation: exactly one primary exists and it is the
      // fallback every un-located booking lands on. Promote deliberately.
      is_primary: false,
    })
    setLocBusy(false)
    if (!error) {
      setLocForm({ name: '', address: '', pin_code: '', phone: '' })
      setShowAddLoc(false)
      await loadLocations(doctor.id)
    }
  }

  const makePrimary = async (id: string) => {
    if (!doctor) return
    setLocBusy(true)
    // Clear first: a partial unique index allows only one primary, so setting
    // the new one before clearing the old would violate it.
    await supabase.from('practice_locations').update({ is_primary: false }).eq('business_id', doctor.id)
    await supabase.from('practice_locations').update({ is_primary: true }).eq('id', id)
    await loadLocations(doctor.id)
    setLocBusy(false)
  }

  const deactivateLocation = async (id: string) => {
    if (!doctor) return
    setLocBusy(true)
    await supabase.from('practice_locations').update({ is_active: false }).eq('id', id)
    await loadLocations(doctor.id)
    setLocBusy(false)
  }

  const [availability, setAvailability] = useState<AvailabilityTemplate[]>([])
  const [availSaving, setAvailSaving] = useState(false)
  const [availSaved, setAvailSaved] = useState(false)
  // A refusal used to set "Saved ✓" like anything else, because nothing read the
  // error back. availability had no INSERT policy at all until 0076, so every
  // save any clinic ever made was rejected and reported as success.
  const [availError, setAvailError] = useState('')
  // Whose hours are being edited: '' is the business's own, applying to whoever
  // is on that day; otherwise a business_practitioners.id. A doctor working at
  // two places needs their own row, or the hospital's opening hours would speak
  // for their morning at the clinic.
  const [activeBp, setActiveBp] = useState<string>('')


  const [showAddCamp, setShowAddCamp] = useState(false)
  const [campForm, setCampForm] = useState({
    camp_type: 'free_camp' as 'free_camp' | 'special_offer',
    title: '', description: '', services_offered: '',
    date_from: '', date_to: '', time_slot: '', pin_codes: [] as string[],
  })
  const [campSubmitting, setCampSubmitting] = useState(false)


  const loadCamps = async (doctorId: string) => {
    const { data } = await supabase.from('camps_offers').select('*').eq('business_id', doctorId).order('created_at', { ascending: false })
    setCamps(data || [])
  }

  const loadAvailability = async (doctorId: string) => {
    const { data } = await supabase.from('availability').select('*').eq('business_id', doctorId).eq('is_active', true)
    setAvailability((data as AvailabilityTemplate[]) || [])
  }

  useEffect(() => {
    const load = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { window.location.href = '/business/login'; return }
      setSignedInAs(user.email ?? user.phone ?? '')

      // practitioners_read_own (0038) matches on auth_uid, so this resolves for
      // a doctor and returns nothing for an owner who does not see patients.
      const { data: me } = await supabase.from('practitioners')
        .select('id, full_name').eq('auth_uid', user.id).maybeSingle()
      setMyPractitionerId((me as { id: string } | null)?.id ?? null)
      setMyName((me as { full_name?: string | null } | null)?.full_name ?? '')

      // Ask which listings this session may act on, rather than matching an
      // email.
      //
      // Phone login mints a synthetic auth user, <phone>@wa.sehatsandhi.in, and
      // deliberately never writes that address to doctors.email — 0023 moved
      // clinic identity onto auth_uid precisely because the signup wizard
      // collects email only optionally. So `.eq('email', user.email)` matched
      // nothing for every business that joined through the wizard and logged in
      // by code: they signed in successfully, landed here, and got an empty
      // dashboard with no error to explain it.
      //
      // Not simply dropping the filter: the public read policy lets any caller
      // read EVERY active listing, so an unfiltered select would show a clinic
      // somebody else's business. This is the function the RLS policies
      // themselves use.
      //
      // It used to be sehat_caller_listing_ids(). 0037 dropped that function
      // outright when it split `doctors` into businesses and practitioners —
      // the body selected from `doctors`, which stopped existing — and named
      // sehat_caller_business_ids() as its replacement, "the single authority
      // for business-facing RLS". The call here was never moved across, so
      // every dashboard load has been failing at this line since 0037 applied:
      // PostgREST cannot find the function, idsErr is set, and the whole
      // dashboard renders its load-error state before fetching anything.
      const { data: myIds, error: idsErr } = await supabase.rpc('sehat_caller_business_ids')
      if (idsErr) {
        console.warn('[dashboard] could not resolve listings:', idsErr.message)
        setLoadError(true); setLoading(false); return
      }
      const ids = (myIds as unknown as string[]) ?? []

      // One number can carry several listings — a clinic and a pharmacy on the
      // same phone. Show the first and offer the rest.
      const { data: mine } = await supabase.from('businesses').select('*')
        .in('id', ids).order('created_at', { ascending: true })
      setListings(mine || [])
      const doc = (selectedId && mine?.find(l => l.id === selectedId)) || mine?.[0] || null
      if (doc) {
        setDoctor(doc)

        // Everything below depends only on the listing we just fetched, not on
        // each other — so it goes out at once. Awaited one at a time, these were
        // eight serial round trips before the dashboard could paint; on a rural
        // connection that is the difference between "slow" and "broken".
        //
        // Counts are read in the database. Counting the 20 rows loaded here
        // under-reported every clinic past its twentieth booking.
        // "This month" is appointments whose visit falls this month — the same
        // thing the list it opens shows (it used to count bookings made this month).
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0)
        const nextMonth = new Date(monthStart); nextMonth.setMonth(nextMonth.getMonth() + 1)
        const [appts, total, month, newPts] = await Promise.all([
          supabase.from('appointments').select('*').eq('business_id', doc.id)
            .order('created_at', { ascending: false }).limit(20),
          supabase.from('appointments').select('id', { count: 'exact', head: true }).eq('business_id', doc.id),
          supabase.from('appointments').select('id', { count: 'exact', head: true })
            .eq('business_id', doc.id).gte('slot_datetime', monthStart.toISOString()).lt('slot_datetime', nextMonth.toISOString()),
          // New patients registered this month — what the top box shows instead of the areas.
          supabase.from('business_patients').select('id', { count: 'exact', head: true })
            .eq('business_id', doc.id).gte('created_at', monthStart.toISOString()),
          loadCamps(doc.id),
          loadLocations(doc.id),
          loadAvailability(doc.id),
          // Which tabs this person may see. In here rather than its own effect
          // so it lands with everything else: fetched separately, the rail
          // would paint the owner's full set and then take tabs away, which
          // looks like a bug and reads like a demotion.
          getMyRole(doc.id).then(setRole).catch(() => setRole({ role: null, enforced: true })),
          hasPatientRecords().then(setEmr).catch(() => setEmr(false)),
          getModuleAccess(doc.id).then(setAccess).catch(() => setAccess({ opd: false, ipd: false })),
          // Any business that has doctors has a roster now. It used to be
          // hospitals only, because a clinic's doctors had nowhere to live.
          hasTeam(doc.vertical as VerticalKey)
            ? Promise.all([
                loadRoster(doc.id),
                // The type's own doctor terms (0117) — included doctors, then a
                // flat extra each — which is what the server charges. The old
                // single plan only for a type that has none set.
                supabase.from('vertical_billing')
                  .select('included_doctors, extra_doctor_price')
                  .eq('vertical', doc.vertical).maybeSingle()
                  .then(async ({ data: vbRow }) => {
                    const v = vbRow as { included_doctors?: number; extra_doctor_price?: number } | null
                    if (v && ((v.extra_doctor_price ?? 0) > 0 || (v.included_doctors ?? 0) > 0)) {
                      setPlan({ doctor_billing: (v.extra_doctor_price ?? 0) > 0 ? 'base_plus_extra' : 'none',
                                monthly_price: null, included_doctors: v.included_doctors ?? 0,
                                extra_doctor_price: v.extra_doctor_price ?? 0 })
                      return
                    }
                    const { data: p } = await supabase.from('active_pricing_plan')
                      .select('doctor_billing, monthly_price, included_doctors, extra_doctor_price').maybeSingle()
                    if (p) setPlan(p as PlanTerms)
                  }),
              ])
            : null,
        ])
        setAppointments(appts.data || [])
        setCounts({ total: total.count ?? 0, month: month.count ?? 0, newPatients: newPts.count ?? 0 })
      }
      setLoading(false)
    }
    load()
  }, [selectedId])

  const logout = async () => { await supabase.auth.signOut(); window.location.href = '/business/login' }



  const toggleCampArea = (code: string) =>
    setCampForm(f => ({ ...f, pin_codes: f.pin_codes.includes(code) ? f.pin_codes.filter(c => c !== code) : [...f.pin_codes, code] }))

  const submitCamp = async () => {
    if (!doctor || !campForm.title || !campForm.date_from || !campForm.date_to || campForm.pin_codes.length === 0) return
    setCampSubmitting(true)
    await supabase.from('camps_offers').insert({
      business_id: doctor.id,
      camp_type: campForm.camp_type,
      title: campForm.title,
      description: campForm.description,
      services_offered: campForm.services_offered || null,
      date_from: campForm.date_from,
      date_to: campForm.date_to,
      time_slot: campForm.time_slot || null,
      pin_codes: campForm.pin_codes,
      status: 'pending_approval',
    })
    await loadCamps(doctor.id)
    setCampForm({ camp_type: 'free_camp', title: '', description: '', services_offered: '', date_from: '', date_to: '', time_slot: '', pin_codes: [] })
    setShowAddCamp(false)
    setCampSubmitting(false)
  }

  // Soft, informational quota — not a hard block, just a guideline
  // shown to the doctor (admin uses judgment during approval)
  const now = new Date()
  const quarterStart = new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1)
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const freeCampsThisQuarter = camps.filter(c =>
    c.camp_type === 'free_camp' && ['approved', 'completed'].includes(c.status) && new Date(c.date_from) >= quarterStart
  ).length
  const offersThisMonth = camps.filter(c =>
    c.camp_type === 'special_offer' && ['approved', 'completed'].includes(c.status) && new Date(c.date_from) >= monthStart
  ).length

  const campStatusBadge = (status: string) => {
    const map: Record<string, string> = {
      pending_approval: 'badge-pending', approved: 'badge-active', completed: 'badge-active',
      rejected: 'badge-suspended', cancelled: 'badge-suspended',
    }
    return map[status] || 'badge-pending'
  }
  const campStatusLabel = (status: string, t: (k: string) => string) => {
    const map: Record<string, string> = {
      pending_approval: t('dashboardPage.statusPendingApproval'), approved: t('dashboardPage.statusApproved'),
      completed: t('dashboardPage.statusCompleted'), rejected: t('dashboardPage.statusRejected'), cancelled: t('dashboardPage.statusCancelled'),
    }
    return map[status] || status
  }

  // ── Availability management ──
  // Scoped to the location being edited — otherwise Monday at the branch would
  // silently show Monday at the main clinic.
  const inScope = (a: AvailabilityTemplate, dow: number) =>
    a.day_of_week === dow
    && (a.location_id ?? '') === activeLoc
    && (a.business_practitioner_id ?? '') === activeBp

  const getDayRow = (dow: number) => availability.find(a => inScope(a, dow))

  const toggleWorkingDay = (dow: number) => {
    const existing = getDayRow(dow)
    if (existing) {
      setAvailability(prev => prev.filter(a => !inScope(a, dow)))
    } else {
      setAvailability(prev => [...prev, {
        id: `new-${dow}-${activeLoc}-${activeBp}`, business_id: doctor?.id || '',
        location_id: activeLoc, business_practitioner_id: activeBp || null,
        day_of_week: dow,
        // Hourly by default: patients are given a 12-1 window to arrive in
        // rather than a 15-minute appointment nobody can keep to.
        start_time: '10:00:00', end_time: '18:00:00',
        slot_duration_minutes: 60, slot_capacity: 4, is_active: true,
      }])
    }
  }

  const updateDayRow = (
    dow: number,
    field: 'start_time' | 'end_time' | 'slot_duration_minutes' | 'slot_capacity',
    value: string | number,
  ) => {
    setAvailability(prev => prev.map(a => inScope(a, dow) ? { ...a, [field]: value } : a))
  }

  const saveAvailability = async () => {
    if (!doctor) return
    setAvailSaving(true)
    setAvailError('')
    // Delete-then-insert scoped to the location AND the person being edited.
    // Unscoped on location, saving the Radaur branch would delete the main
    // clinic's hours; unscoped on the affiliation, saving one doctor's week
    // would delete the clinic's own hours and every other doctor's with it,
    // because the editor only ever holds the rows for one of them.
    // .is(col, null) rather than .eq(col, null): PostgREST needs `is.null`, and
    // `eq.null` matches nothing — which would leave the clinic's own hours in
    // place and then insert a duplicate set beside them.
    const delQ = supabase.from('availability')
      .delete()
      .eq('business_id', doctor.id)
      .eq('location_id', activeLoc)
    const del = await (activeBp
      ? delQ.eq('business_practitioner_id', activeBp)
      : delQ.is('business_practitioner_id', null))
    if (del.error) {
      setAvailError(del.error.message)
      setAvailSaving(false)
      return
    }

    const rows = availability.filter(
      a => (a.location_id ?? '') === activeLoc && (a.business_practitioner_id ?? '') === activeBp)
    if (rows.length > 0) {
      // The clash guard added in 0076 refuses the whole insert if any one row
      // overlaps this doctor's hours somewhere else, which is what makes the
      // calendar trustworthy — so the message it raises is the one to show.
      const { error } = await supabase.from('availability').insert(
        rows.map(a => ({
          business_id: doctor.id,
          location_id: activeLoc || null,
          business_practitioner_id: activeBp || null,
          day_of_week: a.day_of_week,
          start_time: a.start_time,
          end_time: a.end_time,
          slot_duration_minutes: a.slot_duration_minutes,
          slot_capacity: a.slot_capacity ?? 4,
          is_active: true,
        }))
      )
      if (error) {
        setAvailError(error.message)
        await loadAvailability(doctor.id)
        setAvailSaving(false)
        return
      }
    }
    await loadAvailability(doctor.id)
    setAvailSaving(false)
    setAvailSaved(true)
    setTimeout(() => setAvailSaved(false), 2000)
  }

  const reloadAppointments = async () => {
    if (!doctor) return
    const { data } = await supabase.from('appointments').select('*')
      .eq('business_id', doctor.id).order('created_at', { ascending: false }).limit(20)
    setAppointments(data || [])
  }

  // One wrapper so every action gets the same busy state, error surface and
  // refresh — and so a failure is shown rather than silently swallowed.
  const runApptAction = async (id: string, fn: () => Promise<void>) => {
    setApptBusy(id); setApptError('')
    try {
      await fn()
      await reloadAppointments()
      setCancelling(null); setRescheduling(null); setCancelReason('')
    } catch (e) {
      setApptError((e as Error).message)
    } finally {
      setApptBusy(null)
    }
  }

  // Open windows on the chosen day, from the server.
  //
  // sehat_open_windows is the same source the capacity trigger enforces against,
  // so a window offered here cannot be rejected on submit. The local generator
  // could only see this doctor's own loaded appointments and knew nothing about
  // locations, so it would have offered windows that were already full.
  const [reschedSlots, setReschedSlots] = useState<TimeSlot[]>([])
  useEffect(() => {
    if (!rescheduling || !doctor) { setReschedSlots([]); return }
    let cancelled = false
    // Pass the practitioner: without one the RPC offers every window the
    // business publishes and has no person to check against, so it would go on
    // offering hours this doctor spends at another clinic. The trigger refuses
    // those on submit either way, but an offer that cannot be taken is a bad
    // offer.
    fetchOpenWindows(doctor.id, new Date(reschedDate + 'T00:00:00'),
                     rescheduling.practitioner_id ?? undefined).then(w => {
      if (cancelled) return
      // Keep the window this appointment already sits on: it is "full" only
      // because of this booking, and hiding it makes a same-day location change
      // impossible.
      setReschedSlots(w.filter(sl => sl.available || sl.datetime === rescheduling.slot_datetime))
    })
    return () => { cancelled = true }
  }, [rescheduling, reschedDate, doctor])


  const roleLabel = (r: string) => r === 'lab_technician' ? 'Lab technician' : r === 'pharmacist' ? 'Pharmacist / helper' : r === 'delivery' ? 'Delivery' : r === 'driver' ? 'Driver' : r === 'receptionist' ? t('dashboardPage.roleReceptionist') : r === 'manager' ? t('dashboardPage.roleManager') : r === 'doctor' ? t('dashboardPage.roleDoctor') : r

  // ── Everything below runs BEFORE the early returns, and must ──────────────
  //
  // The tab list is derived here rather than further down for one reason: the
  // effect that keeps `tab` pointing at a tab that exists is a HOOK, and hooks
  // cannot live after a conditional return. It sat below `if (loading) return`
  // for three days, which meant React called five hooks on the first render and
  // six on the next — "rendered more hooks than during the previous render",
  // the component unmounts, and the page goes white with nothing in the network
  // tab to explain it.
  //
  // doctor is still null at this point on the first pass, which is why
  // myVertical falls back to 'clinic' and the role flags default closed. None
  // of it is rendered until after the guards below.

  // The dashboard was written for a clinic and shown to everyone. A pharmacy saw
  // "today's appointment slots" and an Appointments tab; an insurance agent saw
  // a schedule of consultation hours. The plumbing underneath — login, bills,
  // reports, locations — is identical for every vertical because they all share
  // the doctors table, so only what is offered needs to differ.
  // Only doctors get their own hours. A receptionist has no calendar to publish,
  // and a nurse's day follows the ward rather than a booking grid.
  const doctorRoster = roster.filter(r => r.role === 'doctor' && r.status === 'active')

  const myVertical = (doctor?.vertical ?? 'clinic') as VerticalKey
  const booksAppointments = takesAppointments(myVertical)
  const insuranceOn = useInsuranceEnabled()
  const verticalLabel = verticalFor(myVertical).label

  // Who sees what.
  //
  // 0057 gated the medical record; this gates the business around it, which is
  // the other half of the same job. The two are separate questions: a hospital
  // doctor should read a chart and should not be editing the listing's GSTIN,
  // and a manager is the exact reverse.
  //
  //   BUSINESS tabs — the listing itself (name, address, GSTIN, billing
  //   address, pricing plan), the tax invoices Sehatsandhi raises against it,
  //   and how the business is performing. Owner and manager. This is the
  //   company's commercial identity, not the day's work.
  //
  //   SCHEDULE — who sits when, and at which branch. Changes what patients can
  //   book, so it stays with the people accountable for it. Reception works
  //   the diary through Today and Queue instead.
  //
  //   Everything else — today, the queue, appointments, patients, beds — is
  //   the day's work, and reception cannot do its job without all of it. The
  //   sensitive part of Patients is gated inside the tab, not on the rail:
  //   reception genuinely needs to find a patient and take their money.
  // Both return TRUE against a database with no role system (pre-0057). That is
  // the pre-0057 behaviour restored, not a bypass — see RoleLookup.enforced.
  // Without it this deploy would take Clinic, Bills and Reports away from every
  // owner on a database that has no roles to check them against.
  const businessRole = isBusinessRole(role)
  // 0181: the account — plan, payments, Bills, WhatsApp, add-ons, doctors'
  // leave — is the owner's. A manager runs the floor (0180), not the account.
  const isOwner = !role.enforced || role.role === 'owner'
  // 0292: the Social posts tab, only where posts are switched on (the pilot,
  // later the add-on). RLS lets the business read its own settings row.
  const [socialOn, setSocialOn] = useState(false)
  useEffect(() => {
    if (!doctor?.id || !isOwner) { setSocialOn(false); return }
    let cancelled = false
    supabase.from('social_settings').select('enabled').eq('business_id', doctor.id).maybeSingle()
      .then(({ data }) => { if (!cancelled) setSocialOn(!!data?.enabled) })
    return () => { cancelled = true }
  }, [doctor?.id, isOwner])
  // 0326: Treatment on EMI — hospitals and clinics, only while the site-wide
  // switch is on. Owner and manager see the tab to switch it on; everyone else
  // once it is on. The database refuses every write while the switch is off.
  const [financeOn, setFinanceOn] = useState(false)
  useEffect(() => { let live = true; financeEnabled().then(v => { if (live) setFinanceOn(v) }); return () => { live = false } }, [])
  const [emiModule, setEmiModule] = useState(false)
  useEffect(() => { setEmiModule(!!(doctor as { finance_module?: boolean } | null)?.finance_module) }, [doctor])
  const [emiPrefill, setEmiPrefill] = useState<EmiSource | null>(null)
  const handlesEmi = financeOn && !!doctor && (myVertical === 'clinic' || myVertical === 'hospital')
    && (emiModule ? !['delivery', 'driver', 'lab_technician'].includes(role.role ?? '') : businessRole)
  const plans = usePlansLive(doctor?.id)
  const ROLE_WORD: Record<string, string> = { owner: 'Owner', doctor: 'Doctor', nurse: 'Nurse', receptionist: 'Reception', manager: 'Manager' }
  const whoIsIn = `${myName || signedInAs || 'Signed in'}${role.role ? ` · ${ROLE_WORD[role.role] ?? role.role}` : ''}`
  const isClinician = isClinicalRole(role)
  // Both tabs below meant "owner or doctor" when they were written, back when
  // isClinicalRole meant only that. It now includes nurses, so they point at
  // the narrower test to keep meaning what they meant — the same repointing
  // 0067 did to sehat_business_report on the database side.
  const prescriber = mayPrescribe(role)

  // 0189: a medical store's orders — for its owner, manager, pharmacists and
  // delivery people. A delivery person sees nothing else but their account.
  const isPharmacy = myVertical === 'pharmacy'
  const deliveryOnly = role.enforced && role.role === 'delivery'
  const handlesOrders = isPharmacy && (!role.enforced || ['owner', 'manager', 'pharmacist', 'delivery'].includes(role.role ?? ''))
  // 0191: an ambulance service's requests and trips.
  const isAmbulance = myVertical === 'ambulance'
  const handlesTrips = isAmbulance && (!role.enforced || ['owner', 'manager', 'driver'].includes(role.role ?? ''))
  // 0192: an insurance advisor's leads.
  // 0311: hidden while insurance is switched off; the leads are kept.
  const handlesLeads = insuranceOn && myVertical === 'insurance' && (!role.enforced || ['owner', 'manager'].includes(role.role ?? ''))
  // 0197: patients' messages from the app — every role that sees patients.
  const handlesMessages = !!doctor && !['delivery', 'driver', 'lab_technician'].includes(role.role ?? '') && myVertical !== 'insurance' && myVertical !== 'ambulance'

  // 0271: a lab technician works in the Lab and nowhere else.
  const labOnly = role.enforced && role.role === 'lab_technician'
  const allTabs = [
    ...(handlesMessages ? [
      { id: 'messages', label: msgUnread ? `Messages (${msgUnread})` : 'Messages', icon: <MessageCircle className="w-4 h-4" /> },
    ] : []),
    ...(handlesLeads ? [
      { id: 'leads', label: 'Leads', icon: <ShieldCheck className="w-4 h-4" /> },
    ] : []),
    ...(handlesTrips ? [
      { id: 'trips', label: 'Trips', icon: <Ambulance className="w-4 h-4" /> },
    ] : []),
    ...(handlesOrders ? [
      { id: 'orders', label: deliveryOnly ? 'My deliveries' : 'Orders', icon: <Package className="w-4 h-4" /> },
    ] : []),
    // 0121: a doctor's own page, first for anyone who is a doctor here.
    // A doctor's own page — their patients, public profile, fee, leave. Only
    // for doctors: every nurse, receptionist and manager also has a
    // practitioner row, and used to land here on a doctor's page.
    ...(myDoctorId && emr ? [
      { id: 'mypractice', label: 'My practice', icon: <User className="w-4 h-4" /> },
    ] : []),
    ...(booksAppointments ? [
      { id: 'today', label: t('dashboardPage.tabToday'), icon: <Star className="w-4 h-4" /> },
      // Above Appointments on purpose: the line is what reception works all
      // day, the booking list is what they check occasionally.
      // `emr` because the queue reads opd_board, which arrives with 0054.
      ...(emr && access.opd ? [{ id: 'queue', label: 'Queue', icon: <ListOrdered className="w-4 h-4" /> }] : []),
      { id: 'appointments', label: 'Appointments', icon: <Calendar className="w-4 h-4" /> },
    ] : []),
    // Every vertical keeps records of who it has seen — a lab has patients as
    // much as a clinic does — so this one is not gated on appointments. It IS
    // gated on the schema being there: this ships ahead of 0047-0054, and until
    // those run the tab would open onto a PostgREST 404.
    // Either system gives you a patient record — OPD writes visits into it and
    // IPD writes admissions. Neither bought, no record.
    // 0277: every lab keeps its patients and their reports, OPD or not.
    ...(emr && (access.opd || access.ipd || myVertical === 'lab') ? [
      { id: 'patients', label: 'Patients', icon: <UserSearch className="w-4 h-4" /> },
    ] : []),
    // Only where somebody is actually admitted. A pharmacy has no beds, and a
    // single-doctor clinic that does day care has no use for a ward board.
    // Beds are the IPD system, not a function of taking appointments.
    ...(emr && access.ipd ? [
      { id: 'beds', label: 'Beds', icon: <BedDouble className="w-4 h-4" /> },
    ] : []),
    // 0158: the clinic's own medicine counter, switched on by a Sehatsandhi
    // admin. Every staff role sells; the panel hides stock and money controls
    // from those the database would refuse anyway.
    ...(doctor?.pharmacy_module && !deliveryOnly ? [
      { id: 'pharmacy', label: isPharmacy ? 'Stock & bills' : 'Pharmacy', icon: <Pill className="w-4 h-4" /> },
    ] : []),
    // 0168: the lab — every Diagnostic Lab, and clinics an admin switches it on for.
    ...(doctor && (doctor.vertical === 'lab' || doctor.lab_module) ? [
      { id: 'lab', label: 'Lab', icon: <FlaskConical className="w-4 h-4" /> },
    ] : []),
    // 0159: the tally — for anyone who takes money. The RPC shows owner and
    // manager everybody's payments and everyone else only their own.
    ...(((emr && (access.opd || access.ipd)) || doctor?.pharmacy_module) && !deliveryOnly ? [
      { id: 'collections', label: 'Collections', icon: <IndianRupee className="w-4 h-4" /> },
    ] : []),
    // 0161: how many patients, from where, who to bring back — for the people
    // who run the practice. Unlike Reports, a manager sees this one: growing
    // the patient base is their job. The RPC holds the same line.
    ...(emr && (access.opd || access.ipd) && (!role.enforced || ['owner', 'manager', 'doctor'].includes(role.role ?? '')) ? [
      { id: 'patientreport', label: 'Patient report', icon: <TrendingUp className="w-4 h-4" /> },
    ] : []),
    // Hours and branches matter to a pharmacy and an ambulance service too —
    // patients need to know when they are open and where.
    ...(businessRole || prescriber ? [
      { id: 'schedule', label: booksAppointments ? t('dashboardPage.tabSchedule') : 'Hours & branches', icon: <Clock className="w-4 h-4" /> },
    ] : []),
    ...(businessRole ? [
      { id: 'clinic', label: myVertical === 'lab' ? t('dashboardPage.tabLab') : booksAppointments ? t('dashboardPage.tabClinic') : 'Business', icon: <Users className="w-4 h-4" /> },
      ...(isOwner ? [{ id: 'bills', label: 'Bills', icon: <FileText className="w-4 h-4" /> }] : []),
      // 0121: every doctor side by side, for places that have doctors.
      ...(doctor && hasPractitioners(doctor.vertical as VerticalKey) && emr ? [
        { id: 'doctors', label: 'Doctors', icon: <Users className="w-4 h-4" /> },
      ] : []),
      // Plan & billing (0117) and WhatsApp marketing (0116): the business's
      // money, so the owner's alone since 0181 — the RPCs and payment
      // functions refuse anyone else.
      ...(isOwner ? [
        { id: 'plan', label: 'Plan', icon: <Star className="w-4 h-4" /> },
        { id: 'whatsapp', label: 'WhatsApp', icon: <MessageCircle className="w-4 h-4" /> },
        // 0282: the business's own website — the owner's, as RLS has it.
        { id: 'website', label: 'Website', icon: <Globe className="w-4 h-4" /> },
        // 0292: a post for Facebook and Instagram every day.
        ...(socialOn ? [{ id: 'social', label: 'Social posts', icon: <Megaphone className="w-4 h-4" /> }] : []),
      ] : []),
      // 0312: international patients — hospitals with in-patient beds; owner
      // and manager (the RPCs hold the same line).
      ...(doctor && (doctor.vertical === 'hospital' || (doctor as { ipd_module?: boolean }).ipd_module) && (!role.enforced || ['owner', 'manager'].includes(role.role ?? '')) ? [
        { id: 'international', label: 'International', icon: <Globe className="w-4 h-4" /> },
      ] : []),
    ] : []),
    ...(handlesEmi ? [
      { id: 'emi', label: 'EMI', icon: <HandCoins className="w-4 h-4" /> },
    ] : []),
    // Reports sits with the clinicians, not the business cluster. How the
    // practice is actually doing — reach, bookings, conversion — is for the
    // owner and the doctors, and deliberately not for reception or an
    // administrative manager. 0065 enforces the same rule in the RPC, so
    // hiding the tab is not the only thing stopping them.
    ...(prescriber ? [
      { id: 'reports', label: 'Reports', icon: <TrendingUp className="w-4 h-4" /> },
    ] : []),
    // Everyone without a "My practice" tab (staff, and an owner who is not a doctor): their password, last.
    ...(!myDoctorId ? [
      { id: 'myaccount', label: 'My account', icon: <User className="w-4 h-4" /> },
    ] : []),
  ]
  // 0326 step 4: a lender (bank / NBFC) sees its EMI cases and nothing of a clinic's.
  const isLender = (doctor?.vertical as string | undefined) === 'lender'
  const tabs = isLender
    ? [{ id: 'lender', label: 'EMI cases', icon: <HandCoins className="w-4 h-4" /> }, ...allTabs.filter(tb => tb.id === 'myaccount')]
    : labOnly ? allTabs.filter(tb => tb.id === 'lab' || tb.id === 'myaccount') : allTabs

  // Keep the open tab one that exists.
  //
  // Replaces the old rule that sent a pharmacy off 'today' to 'reports', and
  // covers both reasons a tab can vanish now — the vertical does not have it,
  // or this role may not see it. That second case broke the old rule outright:
  // it redirected to 'reports', which is exactly one of the tabs a receptionist
  // no longer has, so reception would have been bounced onto a blank page.
  //
  // Still prefers Reports where it is available, so a pharmacy owner lands
  // where they always did.
  const tabIds = tabs.map(tb => tb.id).join(',')
  useEffect(() => {
    if (loading || tabs.length === 0) return
    if (tabs.some(tb => tb.id === tab)) return
    const fallback = tabs.find(tb => tb.id === 'leads') ?? tabs.find(tb => tb.id === 'trips') ?? tabs.find(tb => tb.id === 'orders') ?? tabs.find(tb => tb.id === 'reports') ?? tabs[0]
    setTab(fallback.id as typeof tab)
    // tabIds rather than tabs: the array is rebuilt every render and would
    // otherwise re-run this forever.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, tab, tabIds])

  // 0345: the free month — asked for, running or over.
  const [trial, setTrial] = useState<MyTrial | null>(null)
  useEffect(() => {
    setTrial(null)
    if (doctor?.id) myTrial(doctor.id).then(setTrial, () => setTrial(null))
  }, [doctor?.id, doctor?.status])
  const trialDaysLeft = trial?.status === 'approved' && trial.ends_on
    ? Math.ceil((new Date(`${trial.ends_on}T00:00:00+05:30`).getTime() - Date.now()) / 86_400_000)
    : 0

  // ── Unpaid listings ──────────────────────────────────────────────────────
  // A business that owes a monthly fee and has not paid gets PAY_WINDOW_DAYS
  // from registering to use the dashboard; after that everything except
  // paying is shut until it pays (decided 25 Sep 2026). "Not paid" is status
  // 'pending': payment (or an admin's approval) is what makes a listing
  // active. Commission-only businesses never owe an upfront fee, so never lock.
  // razorpay-order uses the same 7 days for paying at signup without a login.
  //
  // This is the screen, not the database: the listing is not public while
  // pending anyway, and the API still answers a determined caller.
  const PAY_WINDOW_DAYS = 7
  // The demo clinic for the app stores' reviewers (0206) is kept 'pending' on purpose so
  // patients never see it; it owes nothing and must not lock while a review is under way.
  const isReviewDemo = (doctor?.email ?? '').toLowerCase() === 'nits.garg+playreview@gmail.com'
  const owesFee = !!doctor && doctor.status === 'pending' && !isReviewDemo
    && monthlyAppliesTo(pricingPlan, pricingVerticals.find(v => v.vertical === doctor.vertical))
  const payDaysLeft = doctor
    ? Math.ceil(PAY_WINDOW_DAYS - (Date.now() - new Date(doctor.created_at).getTime()) / 86_400_000)
    : 0
  // A free month waiting for our approval does not run the pay window out.
  const trialWaiting = trial?.status === 'requested'
  const payLocked = owesFee && payDaysLeft <= 0 && !trialWaiting

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <Spinner size={40} label={t('dashboardPage.loading')} />
        <span className="text-gray-400 text-sm">{t('dashboardPage.loading')}</span>
      </div>
    </div>
  )
  // A lookup that failed is not the same as having no listing. Telling a paying
  // customer to go and register again because a query 500'd is the worse of the
  // two mistakes, so they are now separate screens.
  if (loadError) return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="text-center max-w-sm">
        <p className="text-navy-700 font-semibold mb-1">{t('dashboardPage.loadFailedTitle')}</p>
        <p className="text-gray-500 text-sm mb-4">{t('dashboardPage.loadFailedBody')}</p>
        <button onClick={() => window.location.reload()} className="btn-teal text-sm">
          {t('dashboardPage.loadFailedRetry')}
        </button>
      </div>
    </div>
  )
  // Signed in, but this login owns no listing. Genuinely right for someone who
  // has not registered yet — and a dead end for everyone else, which is who
  // actually lands here: a stale session from a half-finished signup, or the
  // wrong account of two. Telling those people to go and register is how you
  // get a second listing for a clinic that already has one.
  //
  // (No session at all never reaches this screen; the loader redirects to
  // /business/login before any of this renders.)
  if (!doctor) return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="text-center text-sm max-w-md">
        {/* 0151: someone whose only way in is a clinic's invitation. */}
        <div className="text-left"><MyInvitations onJoined={() => window.location.reload()} /></div>
        <p className="text-gray-500">
          {t('dashboardPage.noProfileFound')}{' '}
          <a href="/business/register" className="text-teal-600 hover:underline">{t('dashboardPage.registerHereLink')}</a>
        </p>
        {signedInAs && (
          <p className="text-gray-400 text-xs mt-3">
            {t('dashboardPage.noProfileSignedInAs')} <strong>{signedInAs}</strong>
          </p>
        )}
        <button
          onClick={async () => { await supabase.auth.signOut(); window.location.href = '/business/login' }}
          className="text-teal-600 hover:underline text-xs mt-2"
        >
          {t('dashboardPage.noProfileSwitch')}
        </button>
      </div>
    </div>
  )


  if (payLocked) return (
    <div style={{ background: BIZ.cream, minHeight: '100vh' }} className="px-4 py-8">
      <div className="max-w-xl mx-auto space-y-4">
        <div className="flex items-center justify-between gap-3">
          <Link to="/" aria-label="Sehatsandhi — home" className="inline-flex"><img src="/logo-tight.png" alt="Sehatsandhi" style={{ height: 48, width: 'auto' }} /></Link>
          <button onClick={logout} className="text-sm text-gray-500 hover:text-gray-700 inline-flex items-center gap-1.5">
            <LogOut className="w-4 h-4" /> Log out
          </button>
        </div>
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-3 text-sm">
          {trial?.status === 'ended'
            ? <>The free month of <b>{doctor.name}</b> has ended, so the dashboard is paused until the plan is paid. Everything you entered is kept.</>
            : <><b>{doctor.name}</b> has not been paid for. The {PAY_WINDOW_DAYS}-day window after registering has ended,
              so the dashboard is paused until the listing is paid. Everything you entered is kept.</>}
        </div>
        <PayListingPanel business={doctor} canPay={isOwner} onPaid={() => window.location.reload()} />
      </div>
    </div>
  )

  // Same shell as the /business/register wizard: dark ink rail down the left
  // holding the nav, cream content pane beside it. The rail replaces what used
  // to be a navy banner across the top plus a row of pill tabs underneath —
  // with six tabs that row wrapped onto two lines on a laptop, and the banner
  // pushed the actual work below the fold. Below lg the rail can't fit, so the
  // nav becomes a horizontally scrolling ink strip in the same colours.
  return (
    <div style={{ background: BIZ.cream, minHeight: '100vh' }}
         className="grid lg:grid-cols-[300px_1fr] lg:min-h-screen">
      {/* ── desktop rail — sticky, so it stays put while the pane scrolls ── */}
      <div className="hidden lg:flex lg:flex-col lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto"
           style={{ background: BIZ.ink, padding: '28px 22px' }}>
        {/* The logo is transparent and its blue marks need a light backing on
            the dark rail, so it sits on a cream chip — as on the wizard. */}
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 26 }}>
          <Link to="/" aria-label="Sehatsandhi — home" className="inline-flex"><img src="/logo-tight.png" alt="Sehatsandhi"
               style={{ height: 96, width: 'auto', objectFit: 'contain', borderRadius: 16, background: BIZ.cream, padding: '12px 16px' }} /></Link>
        </div>

        {/* Who is logged in. This is the header's identity block, moved into the
            rail — name, what they are, status, and the listing switcher. */}
        <div style={{ borderBottom: '1px solid rgba(255,255,255,.1)', paddingBottom: 18, marginBottom: 18 }}>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full flex items-center justify-center flex-none"
                 style={{ background: 'rgba(255,255,255,.1)' }}>
              <User className="w-4 h-4 text-white" />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: '#fff', marginBottom: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                   title={signedInAs}>{whoIsIn}</div>
              <h1 style={{ fontSize: 14, fontWeight: 800, color: '#fff', margin: 0, lineHeight: 1.3 }}>{doctor.name}</h1>
              <p style={{ fontSize: 12, color: '#8fa89d', margin: '2px 0 0', lineHeight: 1.4 }}>
                {verticalFor(myVertical).label}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2" style={{ marginTop: 11 }}>
            <span style={{
              fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 999,
              background: doctor.status === 'active' ? 'rgba(14,159,110,.22)' : 'rgba(245,158,11,.22)',
              color: doctor.status === 'active' ? '#5fd6a8' : '#fbbf6e',
            }}>
              {doctor.status === 'active' ? t('dashboardPage.statusActive') : t('dashboardPage.statusPending')}
            </span>
            {/* One WhatsApp number can carry a clinic and a pharmacy. The
                login reaches both; before this only the first was visible. */}
            {listings.length > 1 && (
              <select
                value={doctor.id}
                onChange={e => { setLoading(true); setSelectedId(e.target.value) }}
                aria-label={t('dashboardPage.switchListing')}
                style={{
                  fontSize: 11, fontFamily: 'inherit', cursor: 'pointer', maxWidth: '100%',
                  background: 'rgba(255,255,255,.1)', color: '#fff',
                  border: '1px solid rgba(255,255,255,.2)', borderRadius: 999, padding: '3px 8px',
                }}>
                {listings.map(l => (
                  <option key={l.id} value={l.id} className="text-gray-800">{l.name}</option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* nav */}
        <nav aria-label="Dashboard sections" className="flex flex-col" style={{ gap: 2 }}>
          {tabs.map(tb => {
            const active = tab === tb.id
            return (
              <button key={tb.id} onClick={() => setTab(tb.id as any)}
                aria-current={active ? 'page' : undefined}
                style={{
                  display: 'flex', alignItems: 'center', gap: 11, width: '100%', textAlign: 'left',
                  fontFamily: 'inherit', fontSize: 14, fontWeight: 700, cursor: 'pointer',
                  padding: '11px 13px', borderRadius: 11, border: 'none',
                  background: active ? BIZ.green : 'transparent',
                  color: active ? '#fff' : '#e8efeb',
                  transition: 'background .15s ease',
                }}>
                {tb.icon} {tb.label}
              </button>
            )
          })}
        </nav>

        {/* Pinned to the bottom of the rail and always visible: with a long
            menu it used to sit below the fold, where nobody found it. */}
        <div style={{ marginTop: 'auto', position: 'sticky', bottom: -28, background: BIZ.ink, padding: '14px 0 28px' }}>
          {signedInAs && <div style={{ fontSize: 11.5, color: '#8fa89d', marginBottom: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Signed in as {signedInAs}</div>}
          <button onClick={logout}
            style={{
              display: 'flex', alignItems: 'center', gap: 9, width: '100%',
              fontFamily: 'inherit', fontSize: 13, fontWeight: 700, cursor: 'pointer',
              padding: '11px 13px', borderRadius: 11,
              background: 'rgba(255,255,255,.1)', border: 'none', color: '#fff',
            }}>
            <LogOut className="w-4 h-4" /> {t('dashboardPage.logout')}
          </button>
        </div>
      </div>

      {/* ── tablet/mobile: ink bar with the same nav, scrolled sideways ── */}
      <div className="lg:hidden" style={{ background: BIZ.ink }}>
        <div className="flex items-center justify-between gap-3" style={{ padding: '10px 16px 0' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#c9d6d0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{whoIsIn}</div>
            <h1 style={{ fontSize: 15, fontWeight: 800, color: '#fff', margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doctor.name}</h1>
            <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 3 }}>
              <span style={{
                fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999,
                background: doctor.status === 'active' ? 'rgba(14,159,110,.22)' : 'rgba(245,158,11,.22)',
                color: doctor.status === 'active' ? '#5fd6a8' : '#fbbf6e',
              }}>
                {doctor.status === 'active' ? t('dashboardPage.statusActive') : t('dashboardPage.statusPending')}
              </span>
              {listings.length > 1 && (
                <select
                  value={doctor.id}
                  onChange={e => { setLoading(true); setSelectedId(e.target.value) }}
                  aria-label={t('dashboardPage.switchListing')}
                  style={{
                    fontSize: 11, fontFamily: 'inherit', cursor: 'pointer', maxWidth: 150,
                    background: 'rgba(255,255,255,.1)', color: '#fff',
                    border: '1px solid rgba(255,255,255,.2)', borderRadius: 999, padding: '2px 8px',
                  }}>
                  {listings.map(l => (
                    <option key={l.id} value={l.id} className="text-gray-800">{l.name}</option>
                  ))}
                </select>
              )}
            </div>
          </div>
          <button onClick={logout} aria-label={t('dashboardPage.logout')}
            style={{ display: 'flex', alignItems: 'center', gap: 7, flex: '0 0 auto', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700, color: '#8fa89d', padding: 4 }}>
            <LogOut className="w-4 h-4" />
          </button>
        </div>
        {/* overflow-x-auto rather than wrapping: six tabs wrap to three lines on
            a phone, which buries the content the nav is meant to reach. */}
        <nav aria-label="Dashboard sections" className="flex overflow-x-auto"
             style={{ gap: 4, padding: '10px 16px 0', scrollbarWidth: 'none' }}>
          {tabs.map(tb => {
            const active = tab === tb.id
            return (
              <button key={tb.id} onClick={() => setTab(tb.id as any)}
                aria-current={active ? 'page' : undefined}
                style={{
                  display: 'flex', alignItems: 'center', gap: 7, flex: '0 0 auto',
                  fontFamily: 'inherit', fontSize: 13, fontWeight: 700, cursor: 'pointer',
                  padding: '9px 14px', border: 'none', whiteSpace: 'nowrap',
                  borderRadius: '10px 10px 0 0',
                  background: active ? BIZ.cream : 'transparent',
                  color: active ? BIZ.ink : '#c9d6d0',
                }}>
                {tb.icon} {tb.label}
              </button>
            )
          })}
        </nav>
      </div>

      {/* ── content pane ── */}
      <div style={{ padding: 'clamp(20px,4vw,40px) clamp(16px,4vw,44px)', minWidth: 0 }}>
        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          {[
            // Appointment counts are shown only to the verticals that take
            // them; a pharmacy would otherwise lead with two permanent zeroes.
            ...(booksAppointments ? [
              { label: t('dashboardPage.statTotalAppointments'), value: counts.total, icon: <Calendar className="w-5 h-5 text-teal-500" />,
                open: () => openAppointments('2000-01-01', isoDate(new Date(Date.now() + 730 * 86_400_000))) },
              { label: t('dashboardPage.statThisMonth'), value: counts.month, icon: <Calendar className="w-5 h-5 text-teal-500" />,
                open: () => { const d = new Date(); openAppointments(isoDate(new Date(d.getFullYear(), d.getMonth(), 1)), isoDate(new Date(d.getFullYear(), d.getMonth() + 1, 0))) } },
            ] : [
              { label: 'Listed as', value: verticalLabel, icon: <Users className="w-5 h-5 text-teal-500" />, open: undefined },
            ]),
            { label: 'New patients this month', value: counts.newPatients, icon: <Users className="w-5 h-5 text-navy-600" />,
              open: () => setTab('patientreport') },
            { label: t('dashboardPage.statStatus'), value: doctor.status === 'active' ? '✓' : '⏳', icon: <Star className="w-5 h-5 text-amber-500" />,
              open: isOwner ? () => setTab('plan') : undefined },
          ].map(s => s.open ? (
            // 0193 again, for the boxes at the top: a number opens what is behind it.
            <button key={s.label} type="button" onClick={s.open} title={`Open ${s.label.toLowerCase()}`}
              className="card shadow-sm text-left hover:border-teal-400 hover:shadow-md transition">
              <div className="flex items-center gap-2 mb-1">{s.icon}<span className="text-sm text-gray-500">{s.label}</span></div>
              <p className="text-2xl font-bold text-navy-700 underline decoration-dotted underline-offset-4">{s.value}</p>
              <span className="text-xs text-teal-700">show</span>
            </button>
          ) : (
            <div key={s.label} className="card shadow-sm">
              <div className="flex items-center gap-2 mb-1">{s.icon}<span className="text-sm text-gray-500">{s.label}</span></div>
              <p className="text-2xl font-bold text-navy-700">{s.value}</p>
            </div>
          ))}
        </div>

        {/* Still inside the pay window: say how long is left before the lock. */}
        {trialDaysLeft > 0 && !trialWaiting && (
          <div className="mb-5 space-y-3">
            <div className="bg-teal-50 border border-teal-200 text-teal-900 rounded-xl px-4 py-3 text-sm flex items-center justify-between gap-3 flex-wrap">
              <span>Free month: <b>{trialDaysLeft} day{trialDaysLeft === 1 ? '' : 's'} left</b>. Pay before it ends to carry on without a break.</span>
              {isOwner && <button onClick={() => setShowPay(v => !v)} className="btn-teal text-sm">{showPay ? 'Hide' : 'See plan and pay'}</button>}
            </div>
            {showPay && <PayListingPanel business={doctor!} canPay={isOwner} onPaid={() => window.location.reload()} />}
          </div>
        )}

        {owesFee && !payLocked && (
          <div className="mb-5 space-y-3">
            <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-3 text-sm flex items-center justify-between gap-3 flex-wrap">
              <span>
                {trialWaiting
                  ? <>Your <b>free month</b> is waiting for our approval. It starts on the day we approve it.</>
                  : <>Your listing is not paid yet. Pay within <b>{payDaysLeft} day{payDaysLeft === 1 ? '' : 's'}</b> to
                    keep using the dashboard; after that only payment will be available.</>}
              </span>
              <button onClick={() => setShowPay(v => !v)} className="btn-teal text-sm">{showPay ? 'Hide' : 'Pay now'}</button>
            </div>
            {showPay && <PayListingPanel business={doctor} canPay={isOwner} onPaid={() => window.location.reload()} />}
          </div>
        )}

        {/* 0151: clinics that have invited this person to join them. */}
        <MyInvitations onJoined={() => window.location.reload()} />

        {/* 0334: the owner confirms which Care Partner introduced them, or reports one. */}
        {doctor && isOwner && !isLender && <BusinessPartnerCard businessId={doctor.id} />}

        {/* ══════════ TODAY (default) — today's slot grid + recent appointments ══════════ */}
        {tab === 'today' && (
          <div className="space-y-4">
            {isOwner && !isLender && <PlanStatusCard business={doctor} trial={trial} onOpen={t => setTab(t)} />}
            {/* 0324: Sehatsandhi International — invitation, progress or listing. */}
            {(doctor.vertical === 'hospital' || (doctor as { ipd_module?: boolean }).ipd_module) && (!role.enforced || ['owner', 'manager'].includes(role.role ?? '')) && (
              <IntlInvite businessId={doctor.id} onOpen={() => setTab('international')} />
            )}
            {/* 0265: what needs attention right now — replaces the grid of every slot in the day. */}
            <TodayPanel businessId={doctor.id} booksAppointments={booksAppointments}
              onGoTo={tb => setTab(tb)} onOpenPatient={m => openPatient(m)} />

            {/* What patients said — the stars and words on the public profile. */}
            {doctor && <ReviewsCard businessId={doctor.id} />}
          </div>
        )}

        {/* ══════════ SCHEDULE — areas info + weekly availability template ══════════ */}
        {tab === 'appointments' && (
          <div className="space-y-4">
            {/* 0150: bookings a doctor's new leave now covers — to move, not cancelled. */}
            <LeaveConflicts businessId={doctor.id} />
            {/* 0152: the desk books into the same free slots the bot offers — behind a button until needed. */}
            {bookOpen
              ? <DeskBooking businessId={doctor.id} onBooked={reloadAppointments} onClose={() => setBookOpen(false)} />
              : <button onClick={() => setBookOpen(true)} className="btn-teal text-sm inline-flex items-center gap-1.5"><Plus className="w-4 h-4" /> Book an appointment</button>}
            <div className="card shadow-sm">
              <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
                <h3 className="font-bold text-navy-700">All appointments</h3>
                <input className="input-field text-sm w-56" placeholder="Search name or number"
                  value={apptSearch} onChange={e => setApptSearch(e.target.value)} />
              </div>

              <details className="mb-3">
              <summary className="text-xs text-teal-700 font-semibold cursor-pointer">Filters — dates, status{rosterDoctors.length > 1 ? ', doctor' : ''}</summary>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">
                <div>
                  <label className="text-[11px] text-gray-500 block mb-1">From</label>
                  <input type="date" className="input-field text-sm" value={apptFrom}
                    onChange={e => setApptFrom(e.target.value)} />
                </div>
                <div>
                  <label className="text-[11px] text-gray-500 block mb-1">To</label>
                  <input type="date" className="input-field text-sm" value={apptTo}
                    onChange={e => setApptTo(e.target.value)} />
                </div>
                <div>
                  <label className="text-[11px] text-gray-500 block mb-1">Status</label>
                  <select className="input-field text-sm" value={apptStatus}
                    onChange={e => setApptStatus(e.target.value)}>
                    <option value="all">All</option>
                    <option value="booked">Booked</option>
                    <option value="confirmed">Confirmed</option>
                    <option value="completed">Completed</option>
                    <option value="cancelled">Cancelled</option>
                    <option value="no_show">Did not turn up</option>
                  </select>
                </div>
                {rosterDoctors.length > 1 && (
                  <div>
                    <label className="text-[11px] text-gray-500 block mb-1">Doctor</label>
                    <select className="input-field text-sm" value={apptDoctor}
                      onChange={e => setApptDoctor(e.target.value)}>
                      <option value="all">All doctors</option>
                      {rosterDoctors.map(r => <option key={r.practitioner_id} value={r.practitioner_id}>{r.practitioners?.full_name}</option>)}
                      <option value="none">Not assigned</option>
                    </select>
                  </div>
                )}
              </div>
              </details>

              <div className="text-xs text-gray-500 mb-3">
                {apptLoading ? 'Loading…' : (
                  <>
                    <strong className="text-navy-700">{visibleAppts.length}</strong> appointment
                    {visibleAppts.length === 1 ? '' : 's'}
                    {apptSearch && ` matching "${apptSearch}"`}
                    {/* Say when the window is full rather than silently truncating. */}
                    {allAppts.length >= 500 && ' · showing the first 500 — narrow the dates to see more'}
                  </>
                )}
              </div>

              {!apptLoading && visibleAppts.length === 0 ? (
                <p className="text-sm text-gray-400 py-8 text-center">
                  Nothing in this range.
                </p>
              ) : (
                <div className="space-y-2">
                  {visibleAppts.map(a => {
                    const when = new Date(a.slot_datetime)
                    const past = when < new Date()
                    return (
                      <div key={a.id} className={`border rounded-xl p-3 ${past ? 'border-gray-100 bg-gray-50/50' : 'border-gray-100'}`}>
                        <div className="flex items-start justify-between gap-2 flex-wrap">
                          <div className="min-w-0">
                            <p className="font-medium text-navy-700">{a.patient_name || 'Patient'}</p>
                            <p className="text-xs text-gray-500">{a.patient_phone}
                              {doctorNameOf((a as { practitioner_id?: string | null }).practitioner_id) && <> · <b>{doctorNameOf((a as { practitioner_id?: string | null }).practitioner_id)}</b></>}</p>
                            {a.purpose && <p className="text-xs text-teal-800 bg-teal-50 rounded-md px-2 py-1 mt-1">🧪 {a.purpose}</p>}
                          </div>
                          <div className="text-right shrink-0">
                            <p className="text-sm font-semibold text-navy-700">
                              {when.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                            </p>
                            <p className="text-xs text-gray-500">
                              {when.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 mt-2 flex-wrap">
                          <StatusBadge kind="appointment" value={a.status} />
                          {a.cancelled_by && (
                            <span className="text-[11px] text-gray-400">cancelled by {a.cancelled_by}</span>
                          )}
                          {(a.reschedule_count ?? 0) > 0 && (
                            <span className="text-[11px] text-gray-400">
                              rescheduled {a.reschedule_count}×
                            </span>
                          )}
                          {a.booked_via && (
                            <span className="text-[11px] text-gray-400">via {a.booked_via.replace(/_/g, ' ')}</span>
                          )}
                        </div>
                        {a.cancel_reason && (
                          <p className="text-xs text-gray-500 mt-1.5">"{a.cancel_reason}"</p>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'schedule' && (
          <div className="space-y-4">
            {/* 0150: doctors' leave here, and marking one unavailable at this clinic. */}
            {isOwner && (
              <ClinicLeave businessId={doctor.id}
                doctors={rosterDoctors.map(r => ({ id: r.practitioner_id, name: r.practitioners!.full_name }))} />
            )}
            {/* Where the listing shows in patients' searches — one line, the list on demand.
                It never limits who can be registered or seen. */}
            <details className="card shadow-sm group">
              <summary className="cursor-pointer list-none flex items-center justify-between gap-3">
                <span className="text-sm">
                  <b className="text-navy-700">Found by patients in {doctor.pin_codes?.length || 0} areas</b>
                  <span className="text-gray-500"> — where your clinic shows when patients search on Sehatsandhi. Patients from anywhere can still be registered and seen.</span>
                </span>
                <span className="text-xs text-teal-700 font-semibold whitespace-nowrap group-open:hidden">Show areas</span>
                <span className="text-xs text-teal-700 font-semibold whitespace-nowrap hidden group-open:inline">Hide</span>
              </summary>
              <div className="flex flex-wrap gap-1.5 mt-3">
                {(doctor.pin_codes || []).map(code => (
                  <span key={code} className="text-xs bg-teal-50 border border-teal-100 text-navy-700 rounded-full px-2.5 py-1">
                    {areaName.get(code) ? `${areaName.get(code)} · ` : ''}{code}
                  </span>
                ))}
              </div>
            </details>

            {/* Where you sit. Hours below are set per location. */}
            <div className="card shadow-sm">
              <div className="flex items-center justify-between mb-1 flex-wrap gap-2">
                <h3 className="font-bold text-navy-700">Your locations</h3>
                {!showAddLoc && (
                  <button onClick={() => setShowAddLoc(true)} className="btn-teal text-sm py-2 px-4 flex items-center gap-1.5">
                    <Plus className="w-4 h-4" /> Add location
                  </button>
                )}
              </div>
              <p className="text-gray-500 text-sm mb-3">Add each clinic you sit at — no extra charge.</p>

              {showAddLoc && (
                <div className="bg-gray-50 rounded-xl p-4 mb-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input className="input-field text-sm" placeholder="Name, e.g. Radaur branch"
                      value={locForm.name} onChange={e => setLocForm(f => ({ ...f, name: e.target.value }))} />
                    <input className="input-field text-sm" placeholder="Phone at this clinic (optional)"
                      value={locForm.phone} onChange={e => setLocForm(f => ({ ...f, phone: e.target.value }))} />
                    <input className="input-field text-sm sm:col-span-2" placeholder="Full address"
                      value={locForm.address} onChange={e => setLocForm(f => ({ ...f, address: e.target.value }))} />
                    <input className="input-field text-sm" placeholder="PIN code"
                      value={locForm.pin_code} onChange={e => setLocForm(f => ({ ...f, pin_code: e.target.value }))} />
                  </div>
                  <div className="flex gap-2">
                    <button onClick={addLocation} disabled={locBusy || !locForm.name.trim()}
                      className="btn-teal text-sm py-2 px-5 disabled:opacity-50">
                      {locBusy ? 'Saving…' : 'Add'}
                    </button>
                    <button onClick={() => setShowAddLoc(false)}
                      className="text-sm text-gray-500 px-4">Cancel</button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {locations.map(l => (
                  <div key={l.id} className="flex items-center gap-3 flex-wrap border border-gray-100 rounded-xl p-3">
                    <div className="flex-1 min-w-0">
                      <div className="font-semibold text-navy-700 flex items-center gap-2">
                        {l.name}
                        {l.is_primary && (
                          <span className="text-[10px] font-bold text-teal-700 bg-teal-100 px-1.5 py-0.5 rounded">MAIN</span>
                        )}
                      </div>
                      <div className="text-xs text-gray-500">
                        {[l.address, l.pin_code].filter(Boolean).join(', ') || 'No address yet'}
                        {l.phone ? ` · ${l.phone}` : ''}
                      </div>
                    </div>
                    {!l.is_primary && (
                      <>
                        <button onClick={() => makePrimary(l.id)} disabled={locBusy}
                          className="text-xs font-medium px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 disabled:opacity-50">
                          Make main
                        </button>
                        <button onClick={() => deactivateLocation(l.id)} disabled={locBusy}
                          className="text-xs font-medium px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-500 disabled:opacity-50">
                          Remove
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {/* The main location is where any booking that does not name one
                  lands, so it cannot be removed — only replaced. */}

            </div>

            <div className="card shadow-sm">
              <h3 className="font-bold text-navy-700 mb-1">{t('dashboardPage.availabilityHeading')}</h3>

              {locations.length > 1 && (
                <div className="flex gap-2 flex-wrap mb-4">
                  {locations.map(l => (
                    <button key={l.id} onClick={() => setActiveLoc(l.id)}
                      className={`text-sm font-semibold px-4 py-2 rounded-xl transition ${
                        activeLoc === l.id ? 'bg-teal-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                      {l.name}
                    </button>
                  ))}
                </div>
              )}

              {/* Whose hours. "Everyone" is the clinic's own opening hours and
                  is what a single-doctor practice wants; a named doctor gets
                  their own week, which is what a consultant who also works at a
                  hospital needs — otherwise this clinic's opening hours would
                  claim a morning they spend somewhere else. */}
              {doctorRoster.length > 0 && (
                <div className="mb-4">
                  <div className="text-xs font-semibold text-gray-500 mb-2">Whose hours</div>
                  <div className="flex gap-2 flex-wrap">
                    <button onClick={() => setActiveBp('')}
                      className={`text-sm font-semibold px-4 py-2 rounded-xl transition ${
                        activeBp === '' ? 'bg-navy-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                      Everyone
                    </button>
                    {doctorRoster.map(r => (
                      <button key={r.id} onClick={() => setActiveBp(r.id)}
                        className={`text-sm font-semibold px-4 py-2 rounded-xl transition ${
                          activeBp === r.id ? 'bg-navy-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                        {r.practitioners?.full_name ?? 'Doctor'}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-gray-400 mt-2">
                    {activeBp === ''
                      ? 'These apply to any doctor without their own hours set.'
                      : 'These replace the clinic hours for this doctor. Hours they have given another clinic cannot be set here.'}
                  </p>
                </div>
              )}
              <p className="text-xs text-gray-500 mb-3">Patients book an hourly window; bookings stop when an hour is full.</p>

              <div className="space-y-2 mb-6">
                {DAYS_OF_WEEK.map(day => {
                  const row = getDayRow(day.value)
                  const isWorking = !!row
                  return (
                    <div key={day.value} className={`rounded-xl border-2 p-3 transition-all ${isWorking ? 'border-teal-200 bg-teal-50/30' : 'border-gray-100'}`}>
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <label className="flex items-center gap-2 text-sm font-medium text-gray-700 min-w-[110px]">
                          <input type="checkbox" checked={isWorking} onChange={() => toggleWorkingDay(day.value)} className="w-4 h-4 accent-teal-600" />
                          {day.labelEn}
                        </label>
                        {isWorking && row && (
                          <div className="flex items-center gap-2 flex-wrap">
                            <input type="time" className="input-field w-auto text-sm py-1.5"
                              value={row.start_time.slice(0, 5)}
                              onChange={e => updateDayRow(day.value, 'start_time', `${e.target.value}:00`)} />
                            <span className="text-gray-400 text-sm">–</span>
                            <input type="time" className="input-field w-auto text-sm py-1.5"
                              value={row.end_time.slice(0, 5)}
                              onChange={e => updateDayRow(day.value, 'end_time', `${e.target.value}:00`)} />
                            <select className="input-field w-auto text-sm py-1.5"
                              value={row.slot_duration_minutes}
                              onChange={e => updateDayRow(day.value, 'slot_duration_minutes', parseInt(e.target.value))}>
                              {[30, 60, 120].map(m => (
                                <option key={m} value={m}>
                                  {m === 60 ? 'Hourly windows' : m === 120 ? '2-hour windows' : 'Half-hourly'}
                                </option>
                              ))}
                            </select>
                            <label className="flex items-center gap-1.5 text-sm text-gray-600">
                              <input type="number" min={1} max={200}
                                className="input-field w-16 text-sm py-1.5"
                                value={row.slot_capacity ?? 4}
                                onChange={e => updateDayRow(day.value, 'slot_capacity', parseInt(e.target.value) || 1)} />
                              patients per window
                            </label>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="flex items-center gap-3">
                <button onClick={saveAvailability} disabled={availSaving} className="btn-teal text-sm px-6 disabled:opacity-60">
                  {t('dashboardPage.saveAvailabilityButton')}
                </button>
                {availSaved && <span className="text-teal-600 text-sm font-medium">{t('dashboardPage.availabilitySaved')}</span>}
              </div>
              {availError && (
                <p className="mt-3 text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-3 py-2">
                  {availError}
                </p>
              )}
            </div>
          </div>
        )}

        {/* ══════════ QUEUE — today's OPD line ══════════ */}
        {tab === 'queue' && emr && access.opd && doctor && (
          <Queue businessId={doctor.id} practitionerId={myDoctorId}
            onConsult={isClinician ? openPatient : undefined} />
        )}

        {/* ══════════ BEDS — the ward board ══════════ */}
        {tab === 'beds' && emr && access.ipd && doctor && (
          <Wards businessId={doctor.id} practitionerId={myPractitionerId} role={isOwner ? 'owner' : role.role}
            onOpenPatient={m => openPatient(m, null, 'ipd')}
            onOfferEmi={handlesEmi && emiModule ? (src => { setEmiPrefill(src); setTab('emi') }) : undefined} />
        )}

        {/* ══════════ PHARMACY — in-house dispensing (0158) ══════════ */}
        {tab === 'messages' && doctor && handlesMessages && (
          <MessagesPanel businessId={doctor.id} onUnread={setMsgUnread} />
        )}
        {tab === 'leads' && doctor && handlesLeads && (
          <LeadsPanel businessId={doctor.id} role={role.enforced ? role.role : 'owner'} />
        )}
        {tab === 'trips' && doctor && handlesTrips && (
          <TripsPanel businessId={doctor.id} role={role.enforced ? role.role : 'owner'} />
        )}
        {tab === 'orders' && doctor && handlesOrders && (
          <OrdersPanel businessId={doctor.id} role={role.enforced ? role.role : 'owner'} />
        )}
        {tab === 'pharmacy' && doctor?.pharmacy_module && !deliveryOnly && (
          <PharmacyPanel businessId={doctor.id} hasIpd={emr && access.ipd}
            canManage={!role.enforced || role.role === 'owner' || role.role === 'manager' || role.role === 'doctor' || role.role === 'pharmacist'}
            canSettings={businessRole} />
        )}

        {/* ══════════ LAB — tests, orders, results, reports (0168) ══════════ */}
        {tab === 'lab' && doctor && (doctor.vertical === 'lab' || doctor.lab_module) && (
          <LabPanel businessId={doctor.id}
            canManage={!role.enforced || ['owner', 'manager', 'doctor', 'lab_technician'].includes(role.role ?? '')}
            canResults={!role.enforced || ['owner', 'manager', 'doctor', 'nurse', 'lab_technician'].includes(role.role ?? '')}
            canApprove={!role.enforced || ['owner', 'doctor'].includes(role.role ?? '')} />
        )}

        {/* ══════════ COLLECTIONS — who took how much, how (0159) ══════════ */}
        {tab === 'collections' && doctor && ((emr && (access.opd || access.ipd)) || doctor.pharmacy_module) && (
          <CollectionsPanel businessId={doctor.id} seesEveryone={businessRole} />
        )}

        {/* ══════════ PATIENT REPORT — how many, from where, who to bring back (0161) ══════════ */}
        {tab === 'patientreport' && doctor && emr && (access.opd || access.ipd) && (
          <PatientReportPanel businessId={doctor.id} onOpenPatient={openPatient} onGoTo={() => setTab('collections')} />
        )}

        {/* ══════════ PATIENTS — the clinic's own records ══════════ */}
        {tab === 'patients' && emr && (access.opd || access.ipd || myVertical === 'lab') && doctor && (
          <Patients businessId={doctor.id} practitionerId={myPractitionerId} doctorId={myDoctorId} openMemberId={openMember} openVisitId={openVisit} openPane={openPane} />
        )}

        {tab === 'mypractice' && doctor && myPractitionerId && (
          <>
            <MyPractice businessId={doctor.id} practitionerId={myPractitionerId} onOpenPatient={openPatient} />
            {/* 0149: a doctor's own nurses. Owners manage everyone's on Doctors & staff. */}
            <div className="space-y-4 mt-4">
              {role.role === 'doctor' && (
                <Fold ownCard title="My nurses"><MyNurses businessId={doctor.id} practitionerId={myPractitionerId} /></Fold>
              )}
              {/* 0150: across every clinic this doctor works at. */}
              <Fold ownCard title="My week, all clinics"><MyWeek /></Fold>
              <Fold ownCard title="My leave">
                <MyLeave practitionerId={myPractitionerId} clinics={listings.map(l => ({ id: l.id, name: l.name }))} />
              </Fold>
              {/* 0156: this login's own number and password. Doctors have no My account tab. */}
              <Fold title="My phone number and password">
                <div className="grid md:grid-cols-2 gap-4">
                  <PractitionerPhoneCard practitionerId={myPractitionerId} />
                  <SetPasswordByCode />
                </div>
              </Fold>
            </div>
          </>
        )}

        {tab === 'myaccount' && (
          <div className="grid md:grid-cols-2 gap-4">
            {myPractitionerId && <PractitionerPhoneCard practitionerId={myPractitionerId} />}
            <SetPasswordByCode />
          </div>
        )}

        {tab === 'doctors' && doctor && (
          <DoctorsOverview businessId={doctor.id} onOpenPatient={openPatient} onGoTo={() => setTab('collections')} />
        )}

        {/* ══════════ CLINIC — doctors on the roster + camps & offers ══════════ */}
        {tab === 'plan' && doctor && (
          <div className="space-y-4">
            <PayListingPanel business={doctor} canPay={isOwner} onPaid={() => window.location.reload()} />
            {/* 0178: in-clinic tests. A lab is its kind instead (Lab & team). */}
            {/* 0279: on the plans — or still on the old one, with notice of the move. */}
            {plans?.live && (myVertical === 'clinic' || myVertical === 'hospital' || myVertical === 'lab') && (
              <PlanAddons businessId={doctor.id} businessName={doctor.name} email={doctor.email ?? undefined} preview={!plans.now}
                canChange={isOwner} months={Number((doctor as { months_paid?: number | null }).months_paid) || 1} />
            )}
            {hasPractitioners(myVertical) && plans && !plans.now && (
              <AddonsPanel businessId={doctor.id} businessName={doctor.name} email={doctor.email ?? undefined}
                current={doctor.lab_categories} canChange={isOwner}
                pharmacyOn={!!doctor.pharmacy_module}
                onPharmacy={on => setDoctor(d => d ? { ...d, pharmacy_module: on } : d)}
                onChanged={r => setDoctor(d => d ? { ...d, lab_categories: r.lab_categories, lab_module: r.lab_module } : d)} />
            )}
          </div>
        )}

        {tab === 'whatsapp' && doctor && (
          <WhatsAppPanel businessId={doctor.id} businessName={doctor.name} business={doctor}
            prefill={{ name: doctor.name, email: doctor.email ?? undefined, contact: doctor.phone ?? undefined }} />
        )}

        {tab === 'website' && doctor && (
          <WebsitePanel businessId={doctor.id} businessName={doctor.name} />
        )}

        {tab === 'international' && doctor && (
          <InternationalPanel businessId={doctor.id} />
        )}

        {tab === 'lender' && doctor && isLender && (
          <LenderPanel businessId={doctor.id} canManage={businessRole} />
        )}

        {tab === 'emi' && doctor && handlesEmi && (
          <EmiPanel businessId={doctor.id} businessName={doctor.name} moduleOn={emiModule} canManage={businessRole}
            prefill={emiPrefill} onPrefillUsed={() => setEmiPrefill(null)} onModuleChanged={setEmiModule} />
        )}

        {tab === 'social' && doctor && socialOn && (
          <SocialPostsPanel businessId={doctor.id} />
        )}

        {tab === 'bills' && (
          <div className="space-y-4">
            <div className="card shadow-sm">
              <h3 className="font-bold text-navy-700 mb-1">Your Sehatsandhi invoices</h3>
              <p className="text-sm text-gray-500 mb-4">What you paid Sehatsandhi. Open one to save or print it.</p>

              {billsLoading ? (
                <p className="text-sm text-gray-400 py-8 text-center">Loading…</p>
              ) : bills.length === 0 ? (
                <p className="text-sm text-gray-400 py-8 text-center">
                  No invoices yet. One is raised as soon as a payment succeeds.
                </p>
              ) : (
                <div className="space-y-3">
                  {bills.map(b => {
                    const inter = Number(b.igst_amount) > 0
                    return (
                      <div key={b.invoice_number} className="border border-gray-100 rounded-xl p-3">
                        <div className="flex items-start justify-between gap-2 flex-wrap mb-2">
                          <div className="min-w-0">
                            <p className="font-semibold text-navy-700">{b.invoice_number}</p>
                            <p className="text-xs text-gray-500">
                              {new Date(b.invoice_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                              {b.months ? ` · ${b.months} month${b.months === 1 ? '' : 's'}` : ''}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="text-lg font-bold text-navy-700">{money(b.total_amount)}</p>
                            <span className="text-[10px] font-bold text-teal-700 bg-teal-100 px-1.5 py-0.5 rounded">
                              {b.status.toUpperCase()}
                            </span>
                          </div>
                        </div>

                        {/* The split spelled out, because this is the number a
                            business hands to its accountant to claim credit. */}
                        <details className="text-xs text-gray-500 mb-2">
                          <summary className="cursor-pointer text-teal-700">Tax details</summary>
                          <div className="space-y-0.5 mt-1">
                          <div>Listing fee {money(b.taxable_value)}</div>
                          {inter ? (
                            <div>IGST @ {Number(b.gst_rate)}% {money(b.igst_amount)}</div>
                          ) : (
                            <>
                              <div>CGST @ {Number(b.gst_rate) / 2}% {money(b.cgst_amount)}</div>
                              <div>SGST @ {Number(b.gst_rate) / 2}% {money(b.sgst_amount)}</div>
                            </>
                          )}
                          {b.period_start && b.period_end && (
                            <div className="text-gray-400">
                              Covers {new Date(b.period_start).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                              {' – '}
                              {new Date(b.period_end).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                            </div>
                          )}
                          </div>
                        </details>

                        {b.public_token && (
                          <a href={`/invoice/${b.public_token}`}
                             target="_blank" rel="noreferrer"
                             className="inline-block text-xs font-semibold px-3 py-1.5 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-700">
                            Open invoice
                          </a>
                        )}
                        {/* 0234: not pushed on WhatsApp — asked for, in a chat the business opens. */}
                        {b.public_token && (
                          <a href={`https://wa.me/917988620804?text=${encodeURIComponent('invoice')}`} target="_blank" rel="noreferrer"
                             className="inline-block ml-2 text-xs font-semibold px-3 py-1.5 rounded-lg bg-gray-50 hover:bg-gray-100 text-gray-700">
                            Get it on WhatsApp
                          </a>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'reports' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div>
                <h2 className="text-xl font-bold text-navy-700">How your listing is doing</h2>
                <p className="text-sm text-gray-500">
                  What patients did on Sehatsandhi, and what came of it.
                </p>
              </div>
              <RangePicker value={reportDays} onChange={setReportDays} />
            </div>

            {reportLoading ? (
              <div className="card shadow-sm text-sm text-gray-400 py-10 text-center">Loading…</div>
            ) : (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <StatTile label="Times you appeared" value={rTotal('times_listed')}
                    sub="in patient searches" />
                  <StatTile label="Profile opened" value={rTotal('profile_views')} />
                  <StatTile label="WhatsApp taps" value={rTotal('whatsapp_clicks')} />
                  <StatTile label="Appointments booked" value={rTotal('bookings')}
                    onClick={() => openAppointments(isoDate(new Date(Date.now() - reportDays * 86_400_000)), isoDate(new Date(Date.now() + 365 * 86_400_000)))} />
                </div>

                <div className="card shadow-sm">
                  {/* Ordered stages, so the drop between two of them is the
                      finding — "seen 240 times, opened 12" is what tells a clinic
                      the photo is the problem, not the price. */}
                  <BarList
                    title="From search to appointment"
                    data={[
                      { label: 'Appeared in a search', value: rTotal('times_listed') },
                      { label: 'Profile opened', value: rTotal('profile_views') },
                      { label: 'Tapped WhatsApp', value: rTotal('whatsapp_clicks') },
                      ...(booksAppointments
                        ? [{ label: 'Booked an appointment', value: rTotal('bookings') }]
                        : []),
                    ] as Point[]} />
                  {rTotal('times_listed') > 0 && (
                    <p className="text-xs text-gray-500 mt-4">
                      {rTotal('profile_views') === 0
                        ? 'Patients are seeing you in results but not opening your profile. A photo and clear timings usually fix that.'
                        : `${Math.round((rTotal('profile_views') / rTotal('times_listed')) * 100)}% of the patients who saw you opened your profile.`}
                    </p>
                  )}
                </div>

                {/* 26 Oct 2026: the day-by-day charts on demand. */}
                <Fold title="Day by day" summary="profile opens, bookings and outcomes, per day">
                <div className="space-y-4">
                <div className="card shadow-sm">
                  <ColumnChart title="Profile opens per day" height={140}
                    data={report.map(r => ({ label: shortDate(r.day), value: r.profile_views }))} />
                </div>

                <div className={`grid grid-cols-1 gap-4 ${booksAppointments ? 'lg:grid-cols-2' : ''}`}>
                  {booksAppointments && <>
                  <div className="card shadow-sm">
                    <ColumnChart title="Appointments booked per day" height={120}
                      data={report.map(r => ({ label: shortDate(r.day), value: r.bookings }))} />
                  </div>
                  <div className="card shadow-sm">
                    <BarList title="What happened to those appointments"
                      data={[
                        { label: 'Completed', value: rTotal('completed') },
                        { label: 'Cancelled', value: rTotal('cancelled') },
                        { label: 'Did not turn up', value: rTotal('no_show') },
                      ] as Point[]}
                      alertWhen={d => d.label === 'Did not turn up' && d.value > 0} />
                    {rTotal('no_show') > 0 && (
                      <p className="text-xs text-gray-500 mt-4">
                        {rTotal('no_show')} patient{rTotal('no_show') === 1 ? '' : 's'} did not turn up.
                        A reminder the evening before is the usual remedy.
                      </p>
                    )}
                  </div>
                  </>}
                  {!booksAppointments && (
                    <div className="card shadow-sm">
                      <ColumnChart title="WhatsApp taps per day" height={120}
                        data={report.map(r => ({ label: shortDate(r.day), value: r.whatsapp_clicks }))} />
                      <p className="text-xs text-gray-500 mt-4">
                        A tap is someone opening WhatsApp to contact you — the closest thing to an enquiry
                        we can see from here.
                      </p>
                    </div>
                  )}
                </div>
                </div>
                </Fold>
              </>
            )}

            {/* Where patients come from, and where people search for this
                business but few come (0112). Same gate as the listing report:
                the RPC refuses anyone who cannot read that. */}
            {doctor && (
              <Fold ownCard title="Where your patients come from" summary="areas, and where to focus">
                <PatientAreasPanel businessId={doctor.id} days={reportDays} />
              </Fold>
            )}

            {/* The clinic's own money, under the listing report.
                Both answer "how is this doing", but they are different money:
                above is what Sehatsandhi brought, below is what the clinic
                billed its own patients. Only shown where there is billing to
                report — a listing-only business has no charges. The RPC gates
                on owner/manager/doctor regardless of what is drawn here. */}
            {/* 0303: visits and taps on the clinic's own website, when it has one. */}
            {doctor && isOwner && <WebsiteVisitsCard businessId={doctor.id} days={reportDays} />}
            {emr && (access.opd || access.ipd) && doctor && (
              <Fold ownCard title="Your billing" summary="billed and collected, by stream">
                <RevenuePanel businessId={doctor.id} onOpen={() => setTab('collections')} />
              </Fold>
            )}
          </div>
        )}

        {tab === 'clinic' && (
          <div className="space-y-4">
            {/* 0177: what kind of lab this is. */}
            {/* Clinics and hospitals: in-clinic tests are add-ons under Plan (0178). */}
            {doctor && myVertical === 'lab' && (
              <LabKindPicker businessId={doctor.id} vertical={myVertical} current={doctor.lab_categories}
                canChange={isOwner}
                onSaved={r => setDoctor(d => d ? { ...d, lab_categories: r.lab_categories, lab_module: r.lab_module } : d)} />
            )}
            {doctor && (
              <Fold ownCard title="QR codes" summary="booking, reception and review — print and put up">
                <ClinicQrCard businessId={doctor.id} name={doctor.name}
                  code={(doctor as typeof doctor & { qr_code?: string | null }).qr_code ?? null} />
              </Fold>
            )}
            {doctor && (
              <Fold ownCard title="Print banner" summary={(doctor as typeof doctor & { letterhead_url?: string | null }).letterhead_url ? 'set ✓' : 'not set'}>
                <LetterheadSettings businessId={doctor.id}
                  current={(doctor as typeof doctor & { letterhead_url?: string | null }).letterhead_url ?? null}
                  onSaved={url => setDoctor(d => d ? ({ ...d, letterhead_url: url } as typeof d) : d)} />
              </Fold>
            )}
            {/* 0289: the messages a patient gets before and after a planned surgery. */}
            {doctor && emr && (access.opd || access.ipd) && (
              <Fold ownCard title="Surgery messages" summary="before and after an operation, sent by themselves">
                <SurgeryMessagePlans businessId={doctor.id} isOwner={isOwner}
                  canEdit={!role.enforced || ['owner', 'manager', 'doctor'].includes(role.role ?? '')} />
              </Fold>
            )}
            {/* 0291: settling up with partner labs (or, for a lab, the hospitals that send it tests). */}
            {doctor && emr && (myVertical === 'lab' || myVertical === 'clinic' || myVertical === 'hospital')
              && (!role.enforced || ['owner', 'manager'].includes(role.role ?? '')) && (
              <Fold ownCard title={myVertical === 'lab' ? 'Partner hospitals' : 'Partner labs'}
                summary={myVertical === 'lab' ? 'terms, ledger and statements with hospitals that send you tests' : 'terms, ledger and statements with labs you send tests to'}>
                <PartnerLedger businessId={doctor.id} isLab={myVertical === 'lab'} />
              </Fold>
            )}
            {/* 0287: ABDM IDs, once an admin has switched ABDM on for this clinic. */}
            {doctor && (doctor as typeof doctor & { abdm_enabled?: boolean }).abdm_enabled && (
              <Fold ownCard title="ABDM (health IDs)" summary={(doctor as typeof doctor & { hfr_id?: string | null }).hfr_id ? 'facility ID set ✓' : 'facility ID not set'}>
                <AbdmSettings businessId={doctor.id} canEdit={isOwner || role.role === 'manager'} />
              </Fold>
            )}
            {/* The doctors who work here. Shown for clinics too now: the roster
                is affiliations, and a clinic has those the same as a hospital. */}
            {hasTeam(myVertical) && (
              <div className="card shadow-sm">
                <div className="flex items-center justify-between mb-1 flex-wrap gap-2">
                  <h3 className="font-bold text-navy-700">Your team</h3>
                  {!showAddDoc && (
                    <button onClick={() => { setShowAddDoc(true); if (myVertical === 'pharmacy' || myVertical === 'ambulance') setDocForm(f => ({ ...f, role: f.role === 'doctor' ? (myVertical === 'pharmacy' ? 'pharmacist' : 'driver') : f.role })) }} className="btn-teal text-sm py-2 px-4 flex items-center gap-1.5">
                      <Plus className="w-4 h-4" /> Add person
                    </button>
                  )}
                </div>
                {myVertical === 'ambulance' ? (
                <p className="text-sm text-gray-500 mb-3">
                  Add your drivers and managers so each can sign in to the Sehatsandhi app. Drivers get every request in your
                  areas as an alert, accept it, and update the trip — on the way, picked up, completed.
                </p>
                ) : myVertical === 'pharmacy' ? (
                <p className="text-sm text-gray-500 mb-3">
                  Add the people who work in your store so each can sign in to the Sehatsandhi app with their own login.
                  Every order records who accepted, priced, packed and delivered it. A helper can deliver too — send
                  anyone out with an order from the Orders tab.
                </p>
                ) : (
                <div className="text-sm text-gray-500 mb-3">
                  Doctors appear publicly; reception and managers only sign in.{' '}
                  <details className="inline">
                    <summary className="inline cursor-pointer text-teal-700">More</summary>
                    <span className="block mt-1">Doctors get their own profile and appointment calendar, and appear in the WhatsApp bot
                    and on the website as soon as they are added to a live listing. Set each doctor's OPD fee
                    (and any discount) here. What reception and managers can see is set by the role you give them.</span>
                  </details>
                </div>
                )}

                {/* What the roster costs, stated where it is changed rather than
                    discovered on the next invoice. */}
                {hc?.billsHeadcount && headcountSentence && (
                  <div className="bg-navy-50 border border-navy-100 rounded-xl p-3 mb-4 text-sm text-navy-700">
                    <strong>{billableDoctors}</strong> doctor{billableDoctors === 1 ? '' : 's'} on your bill.
                    {' '}{headcountSentence}
                    {' '}A change takes effect from your next renewal, not mid-term.
                  </div>
                )}

                <UnlinkedNursesAlert staff={staffLite} links={nurseLinks} />
                {rosterErr && <div className={`${rosterErr.startsWith('✓') ? 'bg-teal-50 text-teal-700' : 'bg-red-50 text-red-600'} text-sm rounded-xl p-3 mb-3`}>
                  {rosterErr}
                  {inviteShare?.phone && (
                    <a href={inviteWhatsAppUrl(inviteShare)} target="_blank" rel="noreferrer"
                      className="block mt-2 w-fit bg-[#25D366] text-white font-semibold rounded-lg px-3 py-1.5">
                      Send {inviteShare.name.split(' ')[0]} the link on WhatsApp
                    </a>
                  )}
                </div>}

                {showAddDoc && (
                  <div className="bg-gray-50 rounded-xl p-4 mb-4 space-y-3">
                    {/* Role first, because it changes what the rest of the form
                        should even ask. A receptionist has no speciality and no
                        qualification; asking for them implies they are a doctor
                        and makes the medical register search below nonsense. */}
                    <div>
                      <label className="text-xs font-medium text-gray-600 mb-1 block">What do they do here?</label>
                      <div className="flex gap-2 flex-wrap">
                        {rosterRoles(myVertical, !!doctor?.lab_module).map(([value, label, blurb]) => {
                          const on = docForm.role === value
                          return (
                            <button key={value} type="button"
                              onClick={() => setDocForm(f => ({ ...f, role: value }))}
                              className={`text-left rounded-xl border-2 px-3 py-2 flex-1 min-w-[150px] ${on ? 'border-teal-500 bg-teal-50' : 'border-gray-200 bg-white'}`}>
                              <span className="block text-sm font-bold text-navy-700">{label}</span>
                              <span className="block text-[11px] text-gray-500 leading-snug mt-0.5">{blurb}</span>
                            </button>
                          )
                        })}
                      </div>
                      {/* 0178: a clinic has at most 3 doctors (the database refuses a 4th). */}
                      {myVertical === 'clinic' && docForm.role === 'doctor'
                        && roster.filter(d => d.status !== 'suspended' && (d.role === 'doctor' || d.role === 'owner')).length >= 3 && (
                        <p className="text-xs text-amber-700 bg-amber-50 rounded-lg p-2 mt-2">
                          A clinic can have up to 3 doctors, and you have 3. To add more, your listing needs to be a Hospital — message us on WhatsApp and we will move you across.
                        </p>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input className="input-field text-sm" placeholder="Full name"
                        value={docForm.name} onChange={e => setDocForm(f => ({ ...f, name: e.target.value }))} />
                      <div>
                        <input className="input-field text-sm w-full" placeholder="Mobile number * (10 digits)" inputMode="numeric"
                          value={docForm.phone} onChange={e => setDocForm(f => ({ ...f, phone: e.target.value.replace(/[^\d+ ]/g, '') }))} />
                        <PhoneError value={docForm.phone} />
                      </div>
                      <input className="input-field text-sm" placeholder="Email * — how they sign in" type="email" inputMode="email" autoComplete="off"
                        value={docForm.email} onChange={e => setDocForm(f => ({ ...f, email: e.target.value }))} />
                      {docForm.role === 'doctor' && (
                        <>
                          <select className="input-field text-sm" value={docForm.speciality}
                            onChange={e => setDocForm(f => ({ ...f, speciality: e.target.value }))}>
                            <option value="">Speciality *</option>
                            {SPECIALITIES.map(sp => <option key={sp.id} value={sp.id}>{sp.en}</option>)}
                          </select>
                          <input className="input-field text-sm" placeholder="Qualification, e.g. MD"
                            value={docForm.qualification} onChange={e => setDocForm(f => ({ ...f, qualification: e.target.value }))} />
                          <input className="input-field text-sm" placeholder="Council registration number *"
                            value={docForm.regNumber} onChange={e => setDocForm(f => ({ ...f, regNumber: e.target.value }))} />
                        </>
                      )}
                    </div>

                    {/* The number is how they sign in — clinic-otp matches a login
                        against practitioners.phone and sets auth_uid on the way
                        through. Without one this is a name on a list that can
                        never be used, which is what the signup wizard was
                        producing until it was fixed the same way. */}
                    <p className="text-xs text-gray-500">
                      When you save, we email them a link to set up their login — they choose a password and they are in.
                      Add their mobile number too, so you can send the same link on WhatsApp. Each person needs their
                      own email. {docForm.role === 'receptionist'
                        ? 'Reception sees Today, Queue, Appointments, Patients (to register and bill) and Beds — no medical notes, no business settings, no reports.'
                        : docForm.role === 'nurse' ? 'A nurse registers OPD patients, books appointments, runs the queue, records vitals and charts the ward — for the doctors they are linked to. They cannot prescribe.'
                        : docForm.role === 'manager' ? 'A manager can do everything reception and nurses do — queue, registration, patient billing, vitals, the ward — for every patient, and also manages staff and the in-house pharmacy stock. They read the medical record but cannot prescribe or approve lab reports. Your plan, Sehatsandhi bills, WhatsApp and doctors’ leave stay with you, the owner. Right for a small clinic where one person does it all.' : ''}
                    </p>
                    {marginalCost > 0 && docForm.role === 'doctor' && (
                      <p className="text-xs text-amber-700 bg-amber-50 rounded-lg p-2">
                        Adding this doctor takes you to {billableDoctors + 1}, which adds
                        {money(marginalCost)}/month. If your plan is running, you pay that for the days left in
                        this term before they go live; from your next renewal it is part of your plan.
                      </p>
                    )}
                    <div className="flex gap-2">
                      <button onClick={() => addRosterDoctor()}
                        disabled={rosterBusy || !docForm.name.trim() || !!phoneProblem(docForm.phone)
                          || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(docForm.email.trim())
                          || (docForm.role === 'doctor' && !docForm.regNumber.trim())}
                        className="btn-teal text-sm py-2 px-5 disabled:opacity-50">
                        {rosterBusy ? 'Adding…' : 'Add'}
                      </button>
                      <button onClick={() => { setShowAddDoc(false); setRosterErr('') }}
                        className="text-sm text-gray-500 px-4">Cancel</button>
                    </div>
                    {personMatches && (
                      <PersonMatches matches={personMatches}
                        onPick={m => setStaffChange(m.here_status === 'suspended'
                          ? { action: 'restore', person: { id: m.practitioner_id, name: m.full_name, currentRole: m.here_role } }
                          : { action: 'add', person: { id: m.practitioner_id, name: m.full_name }, role: docForm.role })}
                        onNew={() => addRosterDoctor(undefined, true)}
                        onCancel={() => setPersonMatches(null)} />
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  {roster.length === 0 && (
                    <p className="text-sm text-gray-400 py-2">Nobody added yet.</p>
                  )}
                  {roster.map(d => {
                    const suspended = d.status === 'suspended'
                    const person = d.practitioners
                    return (
                      <div key={d.id} className={`flex items-center gap-3 flex-wrap border rounded-xl p-3 ${suspended ? 'border-gray-100 bg-gray-50 opacity-70' : 'border-gray-100'}`}>
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold text-navy-700 flex items-center gap-2 flex-wrap">
                            {person?.full_name ?? 'Unknown'}
                            {d.status === 'pending' && (
                              <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">AWAITING APPROVAL</span>
                            )}
                            {suspended && (
                              <span className="text-[10px] font-bold text-gray-500 bg-gray-200 px-1.5 py-0.5 rounded">REMOVED</span>
                            )}
                            {/* Says plainly that this doctor works elsewhere too,
                                so nobody mistakes "remove" for deleting them. */}
                            {d.is_primary === false && !suspended && (
                              <span className="text-[10px] font-bold text-teal-700 bg-teal-50 px-1.5 py-0.5 rounded">VISITING</span>
                            )}
                          </div>
                          <div className="text-xs text-gray-500">
                            {d.role === 'doctor'
                              ? (SPECIALITIES.find(sp => sp.id === person?.speciality)?.en ?? person?.speciality ?? 'Doctor')
                              : ([...ROSTER_ROLES, ...PHARMACY_ROLES, ...AMBULANCE_ROLES].find(r => r[0] === d.role)?.[1] ?? d.role)}
                            {d.role === 'doctor' && person?.qualification ? ` · ${person.qualification}` : ''}
                            {d.role === 'doctor' && d.consultation_fee > 0 ? ` · ₹${d.consultation_fee} here` : ''}
                            {d.awaiting_payment && !suspended && (
                              <span className="block mt-1 text-amber-800">
                                <span className="font-bold">Payment pending</span> — not live until paid.{' '}
                                {addonQuote[d.practitioner_id] ? (
                                  <button disabled={rosterBusy} onClick={() => payAddon(d.practitioner_id)} className="underline font-medium text-teal-700">
                                    Pay {money(addonQuote[d.practitioner_id].tax.grandTotal)} to activate
                                    {' '}({money(addonQuote[d.practitioner_id].perMonth)}/month × {addonQuote[d.practitioner_id].daysLeft} of {addonQuote[d.practitioner_id].daysInTerm} days, incl. GST)
                                  </button>
                                ) : (
                                  <button onClick={() => quoteAddon(d.practitioner_id)} className="underline font-medium text-teal-700">See amount</button>
                                )}
                              </span>
                            )}
                            {d.role === 'doctor' && !suspended && (
                              <button onClick={() => setFeeFor(feeFor === d.practitioner_id ? null : d.practitioner_id)}
                                className="ml-2 text-teal-700 underline font-medium">
                                {feeFor === d.practitioner_id ? 'Close' : 'Fee & public profile'}
                              </button>
                            )}
                            {suspended ? ' · not on your bill' : ''}
                            {/* Whether they can actually get in. A roster entry with
                                no number is a name nobody can use, and that was
                                invisible until it was too late. */}
                            {person?.auth_uid ? ' · ✓ has signed in'
                              : person?.email ? ' · not signed in yet' : ' · no email — cannot sign in'}
                            {!person?.auth_uid && !suspended && person && (
                              person.email ? (
                                <>
                                  <button onClick={() => inviteDoctor(person.id, person.full_name)} className="ml-2 text-teal-700 underline font-medium">
                                    Send login invite again
                                  </button>
                                  {person.phone && (
                                    <button onClick={() => shareInviteOnWhatsApp(person.id)} className="ml-2 text-teal-700 underline font-medium">
                                      Send on WhatsApp
                                    </button>
                                  )}
                                </>
                              ) : emailFor === person.id ? (
                                <span className="ml-2 inline-flex gap-1 items-center">
                                  <input className="input-field text-xs py-1 px-2 w-48" placeholder="their email" value={emailDraft}
                                    onChange={e => setEmailDraft(e.target.value)} />
                                  <button onClick={() => saveDoctorEmail(person.id, person.full_name)} className="text-teal-700 underline font-medium">Save &amp; invite</button>
                                </span>
                              ) : (
                                <button onClick={() => { setEmailFor(person.id); setEmailDraft('') }} className="ml-2 text-teal-700 underline font-medium">Add email</button>
                              )
                            )}
                          </div>
                          {doctor && (
                            <NurseLinksLine businessId={doctor.id} canEdit={!suspended}
                              person={{ id: d.practitioner_id, name: person?.full_name ?? '', role: d.role ?? 'doctor', status: d.status, ward_nurse: d.ward_nurse }}
                              staff={staffLite} links={nurseLinks} onChanged={() => loadRoster(doctor.id)} />
                          )}
                          {feeFor === d.practitioner_id && doctor && (
                            <div className="mt-2 space-y-3">
                              <OpdFee businessId={doctor.id} practitionerId={d.practitioner_id} />
                              <PublicProfileEditor practitionerId={d.practitioner_id} />
                            </div>
                          )}
                        </div>
                        {!suspended && (
                          <select
                            className="input-field text-xs py-1.5 px-2 w-auto"
                            value={d.role ?? 'doctor'}
                            disabled={rosterBusy}
                            onChange={async e => {
                              if (!doctor) return
                              // 0147: becoming a doctor or an owner is confirmed by code.
                              if (['doctor', 'owner'].includes(e.target.value) && e.target.value !== d.role) {
                                setStaffChange({
                                  action: 'role', role: e.target.value,
                                  person: { id: d.practitioner_id, name: person?.full_name ?? 'this person', currentRole: d.role },
                                })
                                return
                              }
                              setRosterBusy(true); setRosterErr('')
                              try {
                                // attach upserts and sets the role, so changing it
                                // is the same call as adding — no separate RPC.
                                await attachPractitioner({
                                  businessId: doctor.id,
                                  practitionerId: d.practitioner_id,
                                  role: e.target.value as AffiliationRole,
                                  consultationFee: d.consultation_fee ?? 0,
                                })
                                await loadRoster(doctor.id)
                              } catch (err) { setRosterErr((err as Error).message) }
                              finally { setRosterBusy(false) }
                            }}>
                            {rosterRoles(myVertical, !!doctor?.lab_module).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        )}
                        <button disabled={rosterBusy}
                          onClick={() => setRosterStatus(d, suspended ? 'active' : 'suspended')}
                          className={`text-xs font-medium px-3 py-1.5 rounded-lg disabled:opacity-50 ${
                            suspended ? 'bg-teal-50 hover:bg-teal-100 text-teal-700'
                                      : 'bg-red-50 hover:bg-red-100 text-red-500'}`}>
                          {suspended ? 'Bring back' : 'Remove'}
                        </button>
                      </div>
                    )
                  })}
                </div>
                {/* Removing is reversible and keeps history — worth saying, or a
                    clinic will hesitate to remove someone who has left. */}
                <details className="text-xs text-gray-400 mt-3">
                  <summary className="cursor-pointer">What happens when someone is removed?</summary>
                  <p className="mt-1">Removing a doctor takes them off your listing and off your bill, and keeps their
                  past appointments. It does not affect anywhere else they work. You can bring
                  them back at any time. Removing, bringing back and making someone a doctor are
                  confirmed with a code we email you; adding someone is not.</p>
                </details>

                {/* 0147: who changed the staff, when, and why. */}
                {staffLog.length > 0 && (
                  <details className="mt-5">
                    <summary className="text-sm font-semibold text-navy-700 mb-2 cursor-pointer">Staff changes ({staffLog.length})</summary>
                    <div className="divide-y divide-gray-100 text-xs">
                      {staffLog.map(l => (
                        <div key={l.id} className="py-1.5 flex flex-wrap gap-x-2">
                          <span className="text-gray-400">{new Date(l.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                          <span className="font-medium text-gray-700">{l.practitioner_name}</span>
                          <span>{{ added: 'added', removed: 'removed', restored: 'brought back', role_changed: 'role changed' }[l.action]}
                            {l.action === 'role_changed' ? ` ${l.role_from} → ${l.role_to}` : l.role_to ? ` (${l.role_to})` : ''}</span>
                          {l.reason && <span className="text-gray-500">“{l.reason}”</span>}
                          <span className="text-gray-400">by {l.actor_label}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}

            {doctor && <ClinicInvitations businessId={doctor.id} refreshKey={staffLog.length} />}

            {staffChange && doctor && (
              <StaffCodeModal businessId={doctor.id} action={staffChange.action} person={staffChange.person}
                role={staffChange.role} onClose={() => setStaffChange(null)} onDone={finishStaffChange} />
            )}

            {/* GST number — added here as well as in signup, because a business
                often registers for GST after joining, and without this their
                only route to a claimable invoice would be asking us to edit the
                database. Applies to invoices issued from now on; ones already
                issued cannot be altered. */}
            <Fold ownCard title="GST number" summary={doctor?.gstin ? doctor.gstin : 'not added'}>
            <div className="card shadow-sm">
              <h3 className="font-bold text-navy-700 mb-1">GST number</h3>
              <p className="text-sm text-gray-500 mb-3">
                Optional. Add your GSTIN and we will print it on your tax invoices, so you can claim the
                18% GST back as input credit. Invoices already issued are not changed — this applies to
                your next renewal onwards.
              </p>
              <div className="flex gap-2 flex-wrap items-start">
                <div>
                  <input className="input-field font-mono tracking-wide uppercase max-w-xs"
                    maxLength={15} placeholder="22AAAAA0000A1Z5"
                    value={gstinDraft}
                    onChange={e => setGstinDraft(e.target.value.toUpperCase().replace(/\s/g, ''))} />
                  {gstinDraft.length === 15 && (
                    <p className={`text-xs mt-1 font-semibold ${isValidGstin(gstinDraft) ? 'text-teal-600' : 'text-red-500'}`}>
                      {isValidGstin(gstinDraft)
                        ? `✓ Valid${GST_STATE_NAMES[gstinDraft.slice(0, 2)] ? ` · registered in ${GST_STATE_NAMES[gstinDraft.slice(0, 2)]}` : ''}`
                        : 'That does not look like a valid GSTIN — please check your certificate.'}
                    </p>
                  )}
                </div>
                <button
                  disabled={gstSaving || (gstinDraft !== '' && !isValidGstin(gstinDraft)) || gstinDraft === (doctor?.gstin ?? '')}
                  onClick={saveGstin}
                  className="btn-teal text-sm py-2 px-5 disabled:opacity-50">
                  {gstSaving ? 'Saving…' : 'Save'}
                </button>
                {gstMsg && <span className="text-sm text-teal-600 self-center">{gstMsg}</span>}
              </div>
            </div>
            </Fold>

            <Fold ownCard title={t('dashboardPage.campsHeading')} summary="health camps and special offers">
            <div className="card shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-bold text-navy-700">{t('dashboardPage.campsHeading')}</h3>
                {!showAddCamp && (
                  <button onClick={() => setShowAddCamp(true)} className="btn-teal text-sm py-2 px-4 flex items-center gap-1.5">
                    <Plus className="w-4 h-4" /> {t('dashboardPage.addCampButton')}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 mb-5">
                <div className="bg-gray-50 rounded-xl p-3">
                  <p className="text-sm text-gray-500">{t('dashboardPage.campQuotaFreeNote')}</p>
                  <p className="text-lg font-bold text-navy-700">{freeCampsThisQuarter}</p>
                </div>
                <div className="bg-gray-50 rounded-xl p-3">
                  <p className="text-sm text-gray-500">{t('dashboardPage.campQuotaOfferNote')}</p>
                  <p className="text-lg font-bold text-navy-700">{offersThisMonth}</p>
                </div>
              </div>

              {showAddCamp && (
                <div className="bg-gray-50 rounded-xl p-4 mb-5 space-y-3">
                  <div className="flex justify-between items-center">
                    <p className="text-sm font-medium text-navy-700">{t('dashboardPage.campsHeading')}</p>
                    <button onClick={() => setShowAddCamp(false)}><X className="w-4 h-4 text-gray-400" /></button>
                  </div>

                  <div>
                    <label className="text-sm font-medium text-gray-600 mb-1 block">{t('dashboardPage.campTypeLabel')}</label>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setCampForm(f => ({ ...f, camp_type: 'free_camp' }))}
                        className={`flex-1 text-sm py-2 rounded-lg border-2 transition ${campForm.camp_type === 'free_camp' ? 'border-teal-500 bg-teal-50 text-teal-700' : 'border-gray-200 text-gray-500'}`}>
                        {t('dashboardPage.campTypeFree')}
                      </button>
                      <button type="button" onClick={() => setCampForm(f => ({ ...f, camp_type: 'special_offer' }))}
                        className={`flex-1 text-sm py-2 rounded-lg border-2 transition ${campForm.camp_type === 'special_offer' ? 'border-teal-500 bg-teal-50 text-teal-700' : 'border-gray-200 text-gray-500'}`}>
                        {t('dashboardPage.campTypeOffer')}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="text-sm font-medium text-gray-600 mb-1 block">{t('dashboardPage.campTitleLabel')}</label>
                    <input className="input-field" placeholder="Free Skin Checkup Camp"
                      value={campForm.title} onChange={e => setCampForm(f => ({ ...f, title: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-600 mb-1 block">{t('dashboardPage.campDescLabel')}</label>
                    <textarea className="input-field" rows={2}
                      value={campForm.description} onChange={e => setCampForm(f => ({ ...f, description: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-600 mb-1 block">{t('dashboardPage.campServicesLabel')}</label>
                    <input className="input-field" placeholder="Free BP check, sugar test, eye screening"
                      value={campForm.services_offered} onChange={e => setCampForm(f => ({ ...f, services_offered: e.target.value }))} />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-sm font-medium text-gray-600 mb-1 block">{t('dashboardPage.campDateFromLabel')}</label>
                      <input className="input-field" type="date" value={campForm.date_from} onChange={e => setCampForm(f => ({ ...f, date_from: e.target.value }))} />
                    </div>
                    <div>
                      <label className="text-sm font-medium text-gray-600 mb-1 block">{t('dashboardPage.campDateToLabel')}</label>
                      <input className="input-field" type="date" value={campForm.date_to} onChange={e => setCampForm(f => ({ ...f, date_to: e.target.value }))} />
                    </div>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-600 mb-1 block">{t('dashboardPage.campTimeLabel')}</label>
                    <input className="input-field" placeholder="10am-1pm"
                      value={campForm.time_slot} onChange={e => setCampForm(f => ({ ...f, time_slot: e.target.value }))} />
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-600 mb-2 block">{t('dashboardPage.campAreasLabel')}</label>
                    <div className="flex flex-wrap gap-2">
                      {(doctor?.pin_codes || []).map(code => {
                        const pin = areaName.get(code)
                        return (
                          <button key={code} type="button" onClick={() => toggleCampArea(code)}
                            className={`px-3 py-1.5 rounded-full text-sm font-medium border transition ${campForm.pin_codes.includes(code) ? 'bg-teal-600 text-white border-teal-600' : 'border-gray-300 text-gray-500 hover:border-teal-400'}`}>
                            {pin || code}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <button onClick={submitCamp}
                    disabled={campSubmitting || !campForm.title || !campForm.date_from || !campForm.date_to || campForm.pin_codes.length === 0}
                    className="btn-teal text-sm disabled:opacity-50">
                    {t('dashboardPage.campSubmitButton')}
                  </button>
                </div>
              )}

              <h4 className="text-sm font-medium text-navy-700 mb-3">{t('dashboardPage.campHistoryTitle')}</h4>
              {camps.length === 0 ? (
                <p className="text-gray-400 text-sm text-center py-8">{t('dashboardPage.campNoneYet')}</p>
              ) : (
                <div className="space-y-2">
                  {camps.map(c => (
                    <div key={c.id} className="flex items-center justify-between p-3 bg-gray-50 rounded-xl flex-wrap gap-2">
                      <div>
                        <p className="font-medium text-gray-800 text-sm">
                          {c.camp_type === 'free_camp' ? '🆓' : '💰'} {c.title}
                        </p>
                        <p className="text-sm text-gray-400">
                          {new Date(c.date_from).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – {new Date(c.date_to).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                          {' · '}{c.pin_codes.join(', ')}
                        </p>
                      </div>
                      <span className={campStatusBadge(c.status)}>{campStatusLabel(c.status, t)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            </Fold>
          </div>
        )}
      </div>

      {/* Cancel — a reason is worth capturing: it goes to the patient verbatim
          and is the difference between "cancelled" and an explanation. */}
      {cancelling && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4"
             onClick={() => setCancelling(null)}>
          <div className="bg-white rounded-2xl p-6 max-w-md w-full shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="font-bold text-navy-700 mb-1">Cancel this appointment?</h3>
            <p className="text-sm text-gray-500 mb-4">
              {cancelling.patient_name} · {new Date(cancelling.slot_datetime).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
            </p>
            <label className="text-xs font-medium text-gray-600 mb-1 block">Reason (sent to the patient)</label>
            <textarea className="input-field text-sm mb-2" rows={2} autoFocus
              placeholder="e.g. Doctor unavailable that morning"
              value={cancelReason} onChange={e => setCancelReason(e.target.value)} />
            <p className="text-xs text-gray-400 mb-4">
              The patient is told on WhatsApp straight away, and the slot becomes bookable again.
            </p>
            {apptError && <p className="text-red-500 text-sm mb-3">{apptError}</p>}
            <div className="flex gap-2 justify-end">
              <button onClick={() => setCancelling(null)}
                className="px-4 py-2 rounded-lg text-sm text-gray-500 hover:bg-gray-100">Keep it</button>
              <button disabled={apptBusy === cancelling.id}
                onClick={() => runApptAction(cancelling.id, () => cancelAppointment(cancelling.id, cancelReason, 'clinic', doctor?.name))}
                className="px-4 py-2 rounded-lg text-sm font-semibold bg-red-500 text-white hover:bg-red-600 disabled:opacity-50">
                {apptBusy === cancelling.id ? 'Cancelling…' : 'Cancel appointment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reschedule — offers only genuinely open slots from this doctor's own
          availability, so a clash is impossible to pick by hand. */}
      {rescheduling && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4"
             onClick={() => setRescheduling(null)}>
          <div className="bg-white rounded-2xl p-6 max-w-lg w-full shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="font-bold text-navy-700 mb-1">Move this appointment</h3>
            <p className="text-sm text-gray-500 mb-4">
              {rescheduling.patient_name} · currently {new Date(rescheduling.slot_datetime).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
            </p>
            <label className="text-xs font-medium text-gray-600 mb-1 block">New date</label>
            <input type="date" className="input-field text-sm mb-4"
              value={reschedDate} min={isoDate()}
              onChange={e => setReschedDate(e.target.value)} />

            {reschedSlots.length === 0 ? (
              <p className="text-sm text-gray-400 py-4 text-center">
                No open slots that day — check your weekly availability under Schedule.
              </p>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-56 overflow-y-auto">
                {reschedSlots.map(sl => (
                  <button key={sl.datetime} disabled={apptBusy === rescheduling.id}
                    onClick={() => runApptAction(rescheduling.id,
                      () => rescheduleAppointment(rescheduling.id, sl.datetime, undefined, 'clinic', doctor?.name))}
                    className="text-xs font-semibold px-2 py-2 rounded-lg border-2 border-gray-200 hover:border-teal-400 hover:bg-teal-50 disabled:opacity-50">
                    {sl.time}
                    {/* Seats left, so a nearly-full window is visible before
                        moving a patient into it. */}
                    {sl.seatsLeft != null && (
                      <span className="block text-[10px] font-normal text-gray-400">
                        {sl.seatsLeft} left
                      </span>
                    )}
                    {sl.locationName && reschedSlots.some(o => o.locationName !== sl.locationName) && (
                      <span className="block text-[10px] font-normal text-teal-600">{sl.locationName}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            <p className="text-xs text-gray-400 mt-4">
              The patient gets the new time on WhatsApp immediately.
            </p>
            {apptError && <p className="text-red-500 text-sm mt-2">{apptError}</p>}
            <div className="flex justify-end mt-4">
              <button onClick={() => setRescheduling(null)}
                className="px-4 py-2 rounded-lg text-sm text-gray-500 hover:bg-gray-100">Close</button>
            </div>
          </div>
        </div>
      )}

    </div>
  )
}
