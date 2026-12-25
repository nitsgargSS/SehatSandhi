import { Fragment, useEffect, useState, useCallback } from 'react'
import StayMoney, { printMedicineSlip } from './StayMoney'
import AbhaLine from './AbhaLine'
import PlannedSurgeries from './PlannedSurgeries'
import ReferTests, { ReferredList } from './ReferTests'
import { SPECIALITIES } from '../../types'
import { Search, AlertTriangle, Plus, X, Mic, MicOff, Calendar, Activity, FileText, Upload, Send, Trash2, BedDouble, MessageCircle } from 'lucide-react'
import { BIZ } from '../business/shared'
import { supabase } from '../../lib/supabase'
import { Spinner } from '../../components/Loading'
import {
  searchPatients, patientSegment, getPatientSummary, getVisits, getVitals, getAllergies,
  getConditions, getMedications, addVisit, updateVisit, staffNames, setPatientAddress, addVital, addAllergy, addCondition, resolveCondition, HISTORY_SUGGESTIONS,
  addMedication, stopMedication, registerPatient, grantRecordingConsent, withdrawRecordingConsent,
  getSpecialityFields, getFindings, saveFindings, getPractitionerSpeciality,
  SpecialityField, Finding,
  logAccess, canRecord, startMicrophone, uploadConsultationAudio,
  requestTranscription, requestMedicineSuggestions, discardConsultationAudio,
  startRecording, stopRecording, confirmTranscript, getRecording,
  LiveRecording, Recording,
  PatientSearchResult, PatientSummary, Visit, Vital, Allergy, Condition, Medication,
} from '../../lib/patientsApi'
import {
  getAdmissions, requestFromPharmacy, admitPatient, dischargePatient, getOccupancy,
  getAdmissionNotes, addAdmissionNote,
  getBedHistory, correctBedStay, undoBedMove,
  getMedicationOrders, getDueDoses, orderMedication, stopDrugOrder,
  recordDose, checkAllergy,
  Admission, AdmissionNote, OccupancyRow, BedStay, MedicationOrder, DueDose,
} from '../../lib/admissionsApi'
import {
  issuePrescription, getPrescriptions, cancelPrescription,
  uploadDocument, getDocuments, documentUrl, deleteDocument, setLegalHold,
  Prescription, PrescriptionItem, PatientDocument,
} from '../../lib/prescriptionsApi'
import {
  getDischargeSummaries, issueDischargeSummary,
  DischargeSummary,
} from '../../lib/dischargeApi'
import {
  getCharges, getPayments, getAccount, addCharge, removeCharge,
  addPayments, removePayment, postBedCharges, refundPayment,
  getBills, issueBill, cancelBill,
  Charge, Payment as PatientPayment, Account, ChargeCategory, PaymentMethod, Bill,
  PAYMENT_METHOD_OPTIONS, methodLabel, downloadCsv,
} from '../../lib/billingApi'
import { getModuleAccess, getMyRole, isClinicalRole, mayPrescribe } from '../../lib/identityApi'
import CounterInvoice from './CounterInvoice'
import {
  clinicalSearch, getSurgeries, recordSurgery, cancelSurgery, SOURCES, ANAESTHESIA, markPlannedDone, type PlannedSurgery,
  ClinicalHit, RecordSource, OtType, Surgery, NewSurgery,
} from '../../lib/surgeryApi'
import AbhaRegister from './AbhaRegister'
import { useAbhaConfirmed } from './useAbhaConfirmed'
import { lookupPin } from '../../lib/pinLookup'
import AbhaShareInbox from './AbhaShareInbox'
import { abdmEnabled } from '../../lib/abdmApi'
import { getLabSettings, getTests, getPackages, getOrders, createOrder, getUploads, STATUS_LABEL, LabTest, LabPackage, LabOrder, UploadedReport } from '../../lib/labApi'
import { TestPicker } from './LabPanel'
import { moneyExact, shortDate } from '../../lib/format'
import { RECORDING_ENABLED } from '../../lib/env'
import { getMarketingConsent, setMarketingConsent } from '../../lib/marketingApi'
import { listBusinessDoctors, BusinessDoctor, setPatientDoctor, getPatientDoctor, setAttending } from '../../lib/doctorsApi'
import { inStockMedicines, suggestMedicines, rxFromStock, itemLabel, type StockRow } from '../../lib/pharmacyApi'
import DoctorSelect from '../../components/DoctorSelect'
import SendMenu from '../../components/SendMenu'
import PaymentSplit, { type PayRow, payRow, payTotal, toPayments } from './PaymentSplit'
import FeeChooser, { FeeChoice, FeePaidChooser, FeePaidNote, emptyFee, feeDueOf, feePaidProblem, feePayments, feeToCharge, feeValid, useFeePaidHow } from './FeeChooser'
import { opdVisit, opdSlipUrl, patientHistory, HistoryRow, vitalsLine, setTokenStatus } from '../../lib/queueApi'
import { updatePatientDetails, setAlsoKnownAs, patientDetailChanges, patientPhones, addPatientPhone, removePatientPhone, type DetailChange, type OtherPhone } from '../../lib/patientsApi'
import { phoneProblem } from '../../lib/credentials'
import VisitRegister from './VisitRegister'

// A hospital's doctors, for the "which doctor" pickers below (0121). Empty on
// a failure, which simply hides the pickers.
function useDoctors(businessId: string) {
  const [doctors, setDoctors] = useState<BusinessDoctor[]>([])
  useEffect(() => { listBusinessDoctors(businessId).then(setDoctors).catch(() => setDoctors([])) }, [businessId])
  return doctors
}

// The clinic's patient records — search, history, and the clinical detail a
// doctor needs on screen before they prescribe anything.
//
// Its own component rather than another section of Dashboard.tsx, which is
// already 1,800 lines. The dashboard renders it as a tab and passes the
// business whose records these are.
//
// Two things here are load-bearing rather than decorative:
//
//   Allergies are rendered first, in red, above everything else. A prescribing
//   screen that makes an allergy something you scroll to find is unsafe, so it
//   sits in the header where it cannot be missed.
//
//   The recording toggle refuses to turn on until the patient has agreed, and
//   asks what the agreement WAS. That is not a formality: consent to be
//   recorded belongs to the patient, the doctor is only the person entering it,
//   and the database rejects a recording that cannot cite a live consent.

const card: React.CSSProperties = {
  background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 14, padding: 16,
}
const label: React.CSSProperties = {
  fontSize: 11, fontWeight: 800, letterSpacing: .4, textTransform: 'uppercase', color: BIZ.mutedWarm,
}
const input: React.CSSProperties = {
  width: '100%', padding: '9px 11px', borderRadius: 9, fontFamily: 'inherit', fontSize: 14,
  border: `1px solid ${BIZ.inputBorder}`, background: '#fff', color: BIZ.ink,
}
const btn = (primary = false): React.CSSProperties => ({
  fontFamily: 'inherit', fontSize: 13, fontWeight: 700, cursor: 'pointer',
  padding: '8px 14px', borderRadius: 9,
  border: primary ? 'none' : `1px solid ${BIZ.inputBorder}`,
  background: primary ? BIZ.green : '#fff', color: primary ? '#fff' : BIZ.ink,
})

const age = (p: { age_years: number | null; date_of_birth: string | null }) => {
  if (p.date_of_birth) {
    const d = new Date(p.date_of_birth)
    return Math.floor((Date.now() - d.getTime()) / 31557600000)
  }
  return p.age_years
}

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'

// Where a diagnosis was written down. Worth naming in the result row: "problem
// list" and "discharge summary" mean different things to a doctor deciding
// whether a hit is worth opening.
const SOURCE_LABEL: Record<string, string> = {
  surgery: 'Surgery',
  visit: 'OPD visit',
  condition: 'Problem list',
  admission: 'Admission',
  discharge: 'Discharge summary',
  prescription: 'Prescription',
}

export default function Patients({ businessId, practitionerId, doctorId, openMemberId, openVisitId, openPane }: {
  businessId: string
  /** Who is signed in, when they are staff — the author of what they record. */
  practitionerId?: string | null
  /** The signed-in person when they are a doctor here; null for nurses,
   *  reception and managers, who must not be offered as the patient's doctor. */
  doctorId?: string | null
  openMemberId?: string | null
  /** 0182: from the queue's Consult — open this visit, ready to fill in. */
  openVisitId?: string | null
  /** 0284: from the bed board — open on the patient's stay. */
  openPane?: 'ipd' | null
}) {
  // 0277: a pathology lab registers patients without OPD.
  const [opdOn, setOpdOn] = useState(true)
  const [isLab, setIsLab] = useState(false)
  // 0359: register a patient from their ABHA, for a clinic ABDM is switched on for.
  const [abdmOn, setAbdmOn] = useState(false)
  const [abhaRegister, setAbhaRegister] = useState(false)
  useEffect(() => { abdmEnabled(businessId).then(setAbdmOn).catch(() => setAbdmOn(false)) }, [businessId])
  useEffect(() => {
    Promise.all([getModuleAccess(businessId), supabase.from('businesses').select('vertical').eq('id', businessId).maybeSingle()])
      .then(([m, b]) => { setIsLab(b.data?.vertical === 'lab'); setOpdOn(b.data?.vertical !== 'lab' || m.opd) })
      .catch(() => setOpdOn(true))
  }, [businessId])
  const [query, setQuery] = useState('')
  // 0356: a lab's two ready-made lists — returning customers, and those not seen for six months.
  const [segment, setSegment] = useState<'' | 'returning' | 'lapsed'>('')
  const [segRows, setSegRows] = useState<PatientSearchResult[] | null>(null)
  useEffect(() => {
    if (!segment) { setSegRows(null); return }
    let live = true
    setSegRows(null)
    patientSegment(businessId, segment).then(r => { if (live) { setSegRows(r); setSelected(null) } }, e => { if (live) setError((e as Error).message) })
    return () => { live = false }
  }, [segment, businessId])
  const [results, setResults] = useState<PatientSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [registering, setRegistering] = useState(false)
  // openMemberId: another tab (My practice, Doctors) asked to open this patient.
  const [selected, setSelected] = useState<string | null>(openMemberId ?? null)
  useEffect(() => { if (openMemberId) setSelected(openMemberId) }, [openMemberId])
  // Opening a patient closes "Register with ABHA": left open, it sat above their record with its own ABHA questions.
  useEffect(() => { if (selected) setAbhaRegister(false) }, [selected])
  const [error, setError] = useState('')

  // Two ways to find somebody: by who they are, or by what they were treated
  // for. The second answers "who did I operate on that needs seeing again?",
  // which the name search cannot.
  const [mode, setMode] = useState<'name' | 'diagnosis' | 'date'>('name')
  // 0193: a visit picked from the date register opens straight to that visit.
  const [focusVisit, setFocusVisit] = useState<string | null>(null)
  const [searchNow, setSearchNow] = useState(0)
  const [dxResults, setDxResults] = useState<ClinicalHit[]>([])
  // 0162: narrow by when, where it was written, major/minor OT and doctor —
  // or, with no words, list by those alone ("all minor OTs in March").
  const [dxFrom, setDxFrom] = useState('')
  const [dxTo, setDxTo] = useState('')
  const [dxSources, setDxSources] = useState<RecordSource[]>([])
  const [dxOt, setDxOt] = useState<'' | OtType>('')
  const [dxDoctor, setDxDoctor] = useState('')
  const searchDoctors = useDoctors(businessId)
  const dxFiltered = !!(dxFrom || dxTo || dxSources.length || dxOt || dxDoctor)

  // Diagnosis search is clinical staff only. The RPC enforces that and returns
  // an empty list to reception either way; this only decides whether to draw
  // the tab, so reception is not offered a search that can never find anything.
  const [clinical, setClinical] = useState(false)
  useEffect(() => {
    let cancelled = false
    getMyRole(businessId)
      // 0162: a manager searches records too (the clinic asked); reception does not.
      .then(r => { if (!cancelled) setClinical(isClinicalRole(r) || r.role === 'manager') })
      .catch(() => { /* stays false — the RPC refuses either way */ })
    return () => { cancelled = true }
  }, [businessId])

  // Debounced so a doctor typing a ten-digit phone number does not fire ten
  // queries, each returning a wider result set than the last.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) { setResults([]); return }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const rows = await searchPatients(q, businessId)
        if (!cancelled) setSelected(null)
        if (!cancelled) { setResults(rows); setError('') }
        logAccess(businessId, null, 'search', q.length > 40 ? q.slice(0, 40) : q)
      } catch (e) {
        if (!cancelled) setError((e as Error).message)
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, searchNow ? 0 : 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [query, businessId, mode, searchNow])

  // The diagnosis search, debounced the same way. Kept separate from the name
  // search rather than branching inside it: they take different arguments,
  // return different shapes and are gated differently.
  useEffect(() => {
    if (mode !== 'diagnosis') { setDxResults([]); return }
    const q = query.trim()
    if (q.length < 2 && !dxFiltered) { setDxResults([]); return }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const rows = await clinicalSearch(businessId, q.length >= 2 ? q : '', {
          from: dxFrom, to: dxTo, sources: dxSources, otType: dxOt || null, practitionerId: dxDoctor || null,
        })
        if (!cancelled) { setDxResults(rows); setError('') }
      } catch (e) {
        if (!cancelled) setError((e as Error).message)
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [query, businessId, mode, dxFrom, dxTo, dxSources, dxOt, dxDoctor, dxFiltered])

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={card}>
        {isLab && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: BIZ.muted, fontWeight: 700 }}>Lists:</span>
            {([['returning', 'Returning customers'], ['lapsed', 'Not seen for 6 months']] as ['returning' | 'lapsed', string][]).map(([k, lbl]) => (
              <button key={k} type="button" onClick={() => { setSegment(segment === k ? '' : k); setQuery(''); setSelected(null) }}
                style={{ ...btn(segment === k), fontSize: 12.5 }}>{lbl}{segment === k && segRows ? ` (${segRows.length})` : ''}</button>
            ))}
          </div>
        )}
        {/* Only offered to clinical staff. Reception searching by disease would
            be a list of every HIV or psychiatric patient in the clinic, so the
            RPC refuses it and the tab is not drawn. */}
        {clinical && (
          <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
            {([['name', 'By name'], ['date', 'By date'], ['diagnosis', 'By surgery, diagnosis or keyword']] as [typeof mode, string][]).map(([m, label]) => (
              <button
                key={m}
                onClick={() => { setMode(m); setQuery(''); setResults([]); setDxResults([]) }}
                style={{
                  fontFamily: 'inherit', cursor: 'pointer', fontSize: 12.5, fontWeight: 700,
                  padding: '6px 13px', borderRadius: 999,
                  border: `1px solid ${mode === m ? BIZ.green : BIZ.border}`,
                  background: mode === m ? '#f3faf6' : '#fff',
                  color: mode === m ? BIZ.green : BIZ.muted,
                }}>
                {label}
              </button>
            ))}
          </div>
        )}
        {mode !== 'date' && (
        <form style={{ display: 'flex', alignItems: 'center', gap: 10 }}
          onSubmit={e => { e.preventDefault(); setSelected(null); setSearchNow(n => n + 1) }}>
          <Search className="w-4 h-4" style={{ color: BIZ.muted, flex: '0 0 auto' }} />
          <input
            value={query}
            onChange={e => { setQuery(e.target.value); if (e.target.value.trim().length >= 2) { setSelected(null); setSegment('') } }}
            placeholder={mode === 'diagnosis'
              ? 'Any words — surgery, diagnosis, implant, drug, instruction… (e.g. "lap chole", "mesh", "no lifting")'
              : 'Search by name, phone number or file number…'}
            aria-label={mode === 'diagnosis' ? 'Search by diagnosis' : 'Search patients'}
            style={{ ...input, border: 'none', padding: '4px 0', fontSize: 15 }}
          />
          {searching && <Spinner />}
          <button type="submit" style={{ ...btn(false), fontSize: 12.5, flex: '0 0 auto' }}>Search</button>
          {mode === 'name' && (
            <button type="button" style={{ ...btn(true), fontSize: 12.5, flex: '0 0 auto' }}
              onClick={() => { setRegistering(true); setAbhaRegister(false); setSelected(null) }}>
              <Plus className="w-3.5 h-3.5" style={{ display: 'inline', marginRight: 4 }} />
              New patient
            </button>
          )}
          {mode === 'name' && abdmOn && (
            <button type="button" style={{ ...btn(false), fontSize: 12.5, flex: '0 0 auto' }}
              onClick={() => { setAbhaRegister(true); setRegistering(false); setSelected(null) }}>
              Register with ABHA
            </button>
          )}
        </form>
        )}
        {mode === 'date' && (
          <div style={{ fontSize: 12.5, color: BIZ.muted }}>Pick the dates, a doctor and what to list. Open any visit to add to it or write the diagnosis.</div>
        )}
        {/* Following someone up is the whole reason this search exists, so the
            filter for it sits with the box rather than behind a menu. */}
        {mode === 'diagnosis' && (
          <div style={{ display: 'grid', gap: 9, marginTop: 11 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {SOURCES.map(([s, l]) => {
                const on = dxSources.includes(s)
                return (
                  <button key={s} onClick={() => setDxSources(on ? dxSources.filter(x => x !== s) : [...dxSources, s])}
                    style={{ ...btn(false), fontSize: 12, padding: '5px 10px', borderColor: on ? BIZ.green : BIZ.inputBorder,
                             background: on ? '#f3faf6' : '#fff', color: on ? BIZ.green : BIZ.muted }}>{l}</button>
                )
              })}
            </div>
            <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
              <select style={{ ...input, flex: '0 1 150px' }} value={dxOt} onChange={e => setDxOt(e.target.value as '' | OtType)}>
                <option value="">Any OT</option><option value="major">Major OT</option><option value="minor">Minor OT</option>
              </select>
              {searchDoctors.length > 1 && (
                <select style={{ ...input, flex: '0 1 190px' }} value={dxDoctor} onChange={e => setDxDoctor(e.target.value)}>
                  <option value="">Any doctor</option>
                  {searchDoctors.map(d => <option key={d.practitioner_id} value={d.practitioner_id}>{d.full_name}</option>)}
                </select>
              )}
              <input type="date" style={{ ...input, flex: '0 1 150px' }} value={dxFrom} onChange={e => setDxFrom(e.target.value)} aria-label="From" />
              <span style={{ fontSize: 12, color: BIZ.muted }}>to</span>
              <input type="date" style={{ ...input, flex: '0 1 150px' }} value={dxTo} onChange={e => setDxTo(e.target.value)} aria-label="To" />
              {(dxFiltered || query) && (
                <button style={{ ...btn(false), fontSize: 12 }}
                  onClick={() => { setDxFrom(''); setDxTo(''); setDxSources([]); setDxOt(''); setDxDoctor(''); setQuery('') }}>Clear</button>
              )}
            </div>
            <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
              Every word must appear in the same record, in any order. With no words, the filters list on their own — e.g. Major OT and a month.
              Searches are logged.
            </div>
          </div>
        )}
      </div>

      {abdmOn && <AbhaShareInbox businessId={businessId} onOpenPatient={id => { setFocusVisit(null); setSelected(id) }} />}

      {abhaRegister && (
        <AbhaRegister businessId={businessId} onCancel={() => setAbhaRegister(false)}
          onOpenPatient={id => { setAbhaRegister(false); setFocusVisit(null); setSelected(id) }} />
      )}

      {registering && (
        <RegisterPatient
          hasOpd={opdOn}
          practitionerId={doctorId ?? null}
          businessId={businessId}
          // Prefill from whatever they were searching for: reception usually
          // types the name or number, finds nothing, and then registers exactly
          // that person. Retyping it is the sort of small friction that gets a
          // patient recorded twice under two spellings.
          initial={query.trim()}
          onCancel={() => setRegistering(false)}
          onDone={id => { setRegistering(false); setQuery(''); setSelected(id) }}
        />
      )}

      {error && (
        <div style={{ ...card, borderColor: '#f0c9c9', background: '#fdf4f4', color: '#8a2b2b', fontSize: 13 }}>
          {error}
        </div>
      )}

      {!selected && segment && segRows !== null && segRows.length === 0 && (
        <div style={{ ...card, fontSize: 13.5, color: BIZ.muted }}>
          {segment === 'returning' ? 'No returning customers yet — a patient appears here from their second visit.' : 'Nobody has gone more than six months without a visit.'}
        </div>
      )}

      {!selected && (segment ? (segRows?.length ?? 0) > 0 : mode === 'name' && results.length > 0) && (
        <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
          {(segment ? segRows ?? [] : results).map((r, i) => (
            <button
              key={r.patient_member_id}
              onClick={() => { { setFocusVisit(null); setSelected(r.patient_member_id) }; logAccess(businessId, r.patient_member_id, 'view') }}
              style={{
                display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer',
                fontFamily: 'inherit', background: '#fff', border: 'none',
                borderTop: i === 0 ? 'none' : `1px solid ${BIZ.border}`, padding: '12px 16px',
              }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: BIZ.ink }}>
                {r.full_name}
                {r.also_known_as && <span style={{ fontSize: 12, fontWeight: 500, color: BIZ.muted, marginLeft: 6 }}>also {r.also_known_as}</span>}
                {r.relation !== 'self' && (
                  <span style={{ fontSize: 11, fontWeight: 700, color: BIZ.mutedWarm, marginLeft: 8 }}>
                    {r.relation}
                  </span>
                )}
              </div>
              <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 2 }}>
                {r.phone}
                {r.age_years != null && ` · ${r.age_years}y`}
                {r.gender && ` · ${r.gender}`}
                {r.mrn && ` · file ${r.mrn}`}
                {' · '}{r.visit_count} visit{r.visit_count === 1 ? '' : 's'}
                {r.last_seen_at && ` · last ${when(r.last_seen_at)}`}
              </div>
            </button>
          ))}
        </div>
      )}

      {!selected && mode === 'diagnosis' && dxResults.length > 0 && (
        <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
          {dxResults.map((r, i) => (
            <button
              key={`${r.source}-${r.source_id}`}
              onClick={() => { { setFocusVisit(null); setSelected(r.patient_member_id) }; logAccess(businessId, r.patient_member_id, 'view') }}
              style={{
                display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer',
                fontFamily: 'inherit', background: '#fff', border: 'none',
                borderTop: i === 0 ? 'none' : `1px solid ${BIZ.border}`, padding: '12px 16px',
              }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 15, fontWeight: 700, color: BIZ.ink }}>{r.full_name}</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: BIZ.green, whiteSpace: 'nowrap' }}>
                  {r.ot_type && <span style={{ color: r.ot_type === 'major' ? '#9a3412' : BIZ.mutedWarm, marginRight: 8 }}>{r.ot_type === 'major' ? 'Major OT' : 'Minor OT'}</span>}
                  {r.event_date ? shortDate(r.event_date) : ''}
                </span>
              </div>
              {/* What it was, then the words that matched and where. */}
              <div style={{ fontSize: 13.5, color: BIZ.ink, marginTop: 3, fontWeight: 600 }}>{r.title || '—'}</div>
              {r.snippet && r.snippet !== r.title && (
                <div style={{ fontSize: 12.5, color: BIZ.ink, marginTop: 2 }}>
                  <span style={{ color: BIZ.mutedWarm }}>{r.matched_field}: </span>{r.snippet}
                </div>
              )}
              <div style={{ fontSize: 12, color: BIZ.muted, marginTop: 2 }}>
                {SOURCE_LABEL[r.source] ?? r.source}
                {r.admission_no ? ` · ${r.admission_no}` : ''}
                {r.doctor_name ? ` · ${r.doctor_name}` : ''}
                {r.age_years != null ? ` · ${r.age_years}y` : ''}
                {r.phone ? ` · ${r.phone}` : ''}
                {r.mrn ? ` · file ${r.mrn}` : ''}
              </div>
            </button>
          ))}
        </div>
      )}

      {/* A diagnosis search that finds nothing is not an invitation to register
          somebody — that is only sensible when looking for a person by name. */}
      {!selected && mode === 'diagnosis' && (query.trim().length >= 2 || dxFiltered) && !searching && dxResults.length === 0 && (
        <div style={{ ...card, textAlign: 'center', color: BIZ.muted, fontSize: 13.5 }}>
          {query.trim().length >= 2 ? <>No record mentions “{query.trim()}”{dxFiltered ? ' with these filters' : ''}.</> : 'Nothing matches these filters.'}
        </div>
      )}
      {!selected && mode === 'diagnosis' && dxResults.length > 0 && (
        <div style={{ fontSize: 12.5, color: BIZ.muted, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span>{dxResults.length} record{dxResults.length === 1 ? '' : 's'} · {new Set(dxResults.map(r => r.patient_member_id)).size} patient{new Set(dxResults.map(r => r.patient_member_id)).size === 1 ? '' : 's'}{dxResults.length >= 300 ? ' (first 300 — narrow the search)' : ''}</span>
          <button style={{ ...btn(false), fontSize: 12 }} onClick={() => downloadCsv(`patient-search-${new Date().toISOString().slice(0, 10)}.csv`,
            [['Patient', 'Phone', 'File no.', 'Age', 'Record', 'Date', 'What', 'OT', 'Doctor', 'Found in', 'Text'],
             ...dxResults.map(r => [r.full_name, r.phone ?? '', r.mrn ?? '', r.age_years ?? '', SOURCE_LABEL[r.source] ?? r.source,
               r.event_date ?? '', r.title ?? '', r.ot_type ?? '', r.doctor_name ?? '', r.matched_field ?? '', r.snippet ?? ''])]
              .map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n'))}>
            Download list
          </button>
        </div>
      )}

      {!selected && mode === 'name' && query.trim().length >= 2 && !searching && results.length === 0 && (
        <div style={{ ...card, textAlign: 'center', color: BIZ.muted, fontSize: 13.5 }}>
          Nobody on your list matches that.
          <div style={{ marginTop: 9 }}>
            <button style={btn(true)} onClick={() => setRegistering(true)}>
              Register “{query.trim()}” as a new patient
            </button>
          </div>
        </div>
      )}

      {/* 0193: kept mounted while a record is open, so closing it returns to the same dates and list. */}
      {mode === 'date' && (
        <div hidden={!!selected}>
          <VisitRegister businessId={businessId} defaultDoctorId={doctorId ?? null}
            onOpen={(m, v) => { setFocusVisit(v); setSelected(m) }} />
        </div>
      )}
      {selected && (
        <PatientRecord
          key={`${selected}:${openVisitId ?? ''}:${openPane ?? ''}`}
          memberId={selected}
          businessId={businessId}
          practitionerId={practitionerId}
          doctorId={doctorId ?? null}
          focusVisitId={focusVisit ?? (selected === openMemberId ? (openVisitId ?? null) : null)}
          startPane={selected === openMemberId ? openPane ?? null : null}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  )
}

// ── Registering a walk-in ───────────────────────────────────────────────────
//
// The front desk's job, and reception can do it: 0057 gates the medical record,
// not the act of writing somebody's name down.
//
// Relation is on the form and not buried, because it is the field that decides
// whether this is a new person or the same one again. One handset serves a
// household — 0047 split patient_members out of patients precisely so a mother
// and her three children on one number are four records rather than one merged
// chart. Getting this wrong is how an allergy ends up on the wrong person.

const RELATIONS: [string, string][] = [
  ['self', 'The patient owns this number'],
  ['spouse', 'Spouse'], ['child', 'Child'], ['parent', 'Parent'],
  ['sibling', 'Sibling'], ['other', 'Someone else'],
]

function RegisterPatient({ businessId, initial, onCancel, onDone, practitionerId, hasOpd = true }: {
  /** 0277: a pathology lab registers patients without an OPD token or fee. */
  hasOpd?: boolean
  businessId: string
  initial: string
  practitionerId?: string | null
  onCancel: () => void
  onDone: (memberId: string) => void
}) {
  // A search that found nothing is usually either a name or a number. Put it
  // in whichever field it looks like.
  const digits = initial.replace(/\D/g, '')
  const [form, setForm] = useState({
    fullName: digits.length >= 10 ? '' : initial,
    phone: digits.length >= 10 ? digits.slice(-10) : '',
    relation: 'self',
    gender: '',
    age: '',
    bloodGroup: '',
    mrn: '',
    pinCode: '',
    address: '',
    city: '',
    alsoKnownAs: '',
  })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const doctors = useDoctors(businessId)
  // "Registered under" (0121): a doctor registering defaults to themselves.
  const [underDoctor, setUnderDoctor] = useState<string | null>(practitionerId ?? null)
  // 0135: straight to the doctor they came for — the fee and a token today —
  // and a warning when the number already has patients here.
  const [toOpd, setToOpd] = useState(hasOpd)
  const [fee, setFee] = useState<FeeChoice>(emptyFee)
  const [paidHow, setPaidHow] = useFeePaidHow()
  const [done, setDone] = useState<{ id: string; queueId: string | null; token: number | null; fee: number; paid: number } | null>(null)
  const [onNumber, setOnNumber] = useState<PatientSearchResult[]>([])
  // The phone is what tells families apart: once it is typed, reception picks
  // who on it has come (their details and file number come with them) or says
  // it is somebody new. Retyping a returning patient is how one person ended
  // up with two records and two file numbers.
  const [picked, setPicked] = useState<PatientSearchResult | null>(null)
  const [newOnNumber, setNewOnNumber] = useState(false)
  useEffect(() => {
    setPicked(null); setNewOnNumber(false)
    const d = form.phone.replace(/\D/g, '')
    if (d.length < 10) { setOnNumber([]); return }
    let live = true
    // Ten digits search phones only — the main number and any extra one (0193),
    // so somebody merged from another number (0258) comes up too.
    searchPatients(d.slice(-10), businessId).then(r => { if (live) setOnNumber(r) }, () => undefined)
    return () => { live = false }
  }, [form.phone, businessId])
  const choosing = onNumber.length > 0 && !picked && !newOnNumber
  const sameNameOnNumber = newOnNumber
    ? onNumber.find(p => p.full_name.trim().toLowerCase() === form.fullName.trim().toLowerCase()) ?? null
    : null

  const pick = (p: PatientSearchResult) => {
    setPicked(p); setNewOnNumber(false); setErr('')
    setForm(f => ({
      ...f, fullName: p.full_name, relation: p.relation || 'self', gender: p.gender ?? '',
      age: p.age_years != null ? String(p.age_years) : '', mrn: p.mrn ?? '',
    }))
    getPatientSummary(p.patient_member_id, businessId).then(s => {
      if (s) setForm(f => ({ ...f, bloodGroup: s.blood_group ?? f.bloodGroup, pinCode: s.pin_code ?? f.pinCode }))
    }, () => undefined)
  }
  const addNew = () => {
    setPicked(null); setNewOnNumber(true); setErr('')
    setForm(f => ({ ...f, fullName: '', relation: 'self', gender: '', age: '', bloodGroup: '', mrn: '' }))
  }
  const opdDoctorId = underDoctor ?? (doctors.length === 1 ? doctors[0].practitioner_id : null)
  const opdDoctor = doctors.find(d => d.practitioner_id === opdDoctorId) ?? null

  const save = async () => {
    const payErr = toOpd ? feePaidProblem(paidHow, feeDueOf(fee, opdDoctor)) : null
    if (payErr) { setErr(payErr); return }
    setBusy(true); setErr('')
    try {
      const id = await registerPatient(businessId, {
        fullName: form.fullName.trim(),
        phone: form.phone.trim(),
        relation: form.relation,
        gender: form.gender || undefined,
        ageYears: form.age ? Number(form.age) : null,
        bloodGroup: form.bloodGroup || undefined,
        mrn: form.mrn.trim() || undefined,
        pinCode: form.pinCode.trim() || undefined,
        memberId: picked?.patient_member_id ?? null,
        alsoKnownAs: picked ? undefined : form.alsoKnownAs,
      })
      // 0183: the address lives on the family's account; set right after.
      if (form.address.trim() || form.city.trim()) {
        await setPatientAddress(businessId, id, form.address, form.city, form.pinCode)
      }
      const doc = underDoctor ?? (doctors.length === 1 ? doctors[0].practitioner_id : null)
      if (doc) await setPatientDoctor(businessId, id, doc)
      if (!toOpd) { onDone(id); return }
      const r = await opdVisit({
        businessId, patientMemberId: id, practitionerId: doc,
        fee: feeToCharge(fee), discountReason: fee.mode === 'full' ? null : fee.reason.trim(),
        payments: feePayments(paidHow, feeDueOf(fee, opdDoctor)),
      })
      setDone({ id, queueId: r.queue_id, token: r.token_number, fee: Number(r.fee ?? 0), paid: Number(r.paid ?? 0) })
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const phoneErr = form.phone.trim() ? phoneProblem(form.phone, true, true) : null
  // Why the button is off, said in words: a greyed button on its own looks broken, and the
  // empty box is often scrolled out of sight. Every rule the button has is listed here.
  const phoneBad = phoneProblem(form.phone, true, true)
  const missing = [
    form.fullName.trim().length > 1 ? null : "enter the patient's full name (top of this form)",
    !phoneBad ? null : form.phone.trim() ? 'correct the phone number' : 'enter the phone number',
    !choosing ? null : 'pick who on this number has come, or choose a new person',
    !toOpd || doctors.length <= 1 || underDoctor ? null : 'choose the doctor they came to see',
    !toOpd || feeValid(fee, opdDoctor) ? null : 'complete the discount or free visit (amount and reason)',
  ].filter((m): m is string => !!m)
  const ready = missing.length === 0
  // Not on a form nobody has touched yet.
  const started = !!(form.phone.trim() || form.fullName.trim() || picked || newOnNumber)
  const noName = started && !picked && form.fullName.trim().length <= 1
  const noPhone = started && !form.phone.trim()
  const noDoctor = started && toOpd && doctors.length > 1 && !underDoctor
  const fieldError = (text: string) => <div style={{ fontSize: 12, color: '#b3261e', marginTop: 3 }}>{text}</div>

  if (done) {
    return (
      <div style={card}>
        <div style={{ fontSize: 14, color: BIZ.ink, marginBottom: 10 }}>
          ✓ Registered{done.token != null ? ` · Token ${done.token}` : ''}{opdDoctor ? ` for ${opdDoctor.full_name}` : ''}.{' '}
          {done.token != null && <FeePaidNote fee={done.fee} paid={done.paid} />}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {done.queueId && (
            <a href={opdSlipUrl(done.queueId)} target="_blank" rel="noreferrer"
              style={{ ...btn(true), textDecoration: 'none' }}>Print OPD slip</a>
          )}
          <button style={btn()} onClick={() => onDone(done.id)}>Open record</button>
        </div>
      </div>
    )
  }

  return (
    <div style={card}>
      <div style={{ ...label, marginBottom: 10 }}>{picked ? 'Returning patient' : 'New patient'}</div>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ flex: '2 1 220px' }}><div style={label}>Full name</div>
            <input style={{ ...input, ...(picked ? { background: '#f4f4f1' } : {}), ...(noName ? { borderColor: '#d64545' } : {}) }} value={form.fullName} autoFocus
              readOnly={!!picked}
              onChange={e => setForm({ ...form, fullName: e.target.value })} />
            {noName && fieldError("Enter the patient's full name")}</div>
          <div style={{ flex: '1 1 150px' }}><div style={label}>Mobile number</div>
            <input style={{ ...input, ...(phoneErr || noPhone ? { borderColor: '#d64545' } : {}) }} inputMode="tel" placeholder="10 digits, or +44… for a foreign number"
              value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value.replace(/[^\d+ ]/g, '') })} />
            {phoneErr ? fieldError(phoneErr) : noPhone && fieldError('Enter the mobile number')}</div>
        </div>
        {!picked && (
          <div><div style={label}>Also known as <span style={{ fontWeight: 400 }}>(maiden name or another name — optional)</span></div>
            <input style={input} value={form.alsoKnownAs} maxLength={80} placeholder="e.g. Anjana Gupta"
              onChange={e => setForm({ ...form, alsoKnownAs: e.target.value })} /></div>
        )}

        {choosing && (
          <div style={{ fontSize: 13, background: '#fff8eb', border: '2px solid #d64545', borderRadius: 9, padding: '10px 12px' }}>
            {fieldError('Choose who has come, or add a new person')}
            <b>Registered on this number — who has come?</b>
            {onNumber.map(r => (
              <button key={r.patient_member_id} onClick={() => pick(r)}
                style={{ ...btn(), display: 'block', width: '100%', textAlign: 'left', marginTop: 6 }}>
                <b>{r.full_name}</b>
                {[r.age_years != null ? `${r.age_years}y` : null, r.gender, r.mrn ? `file ${r.mrn}` : null].filter(Boolean).map(t => ` · ${t}`).join('')}
              </button>
            ))}
            <button style={{ ...btn(true), marginTop: 10 }} onClick={addNew}>
              <Plus size={14} style={{ verticalAlign: -2 }} /> New patient on this number
            </button>
          </div>
        )}
        {picked && (
          <div style={{ fontSize: 12.5, color: BIZ.mutedWarm }}>
            Returning patient — this visit goes on their existing record{picked.mrn ? ` (file ${picked.mrn})` : ''}.
            To correct their details, open the record.{' '}
            <button style={{ ...btn(), fontSize: 12, padding: '2px 8px' }} onClick={() => { setPicked(null); setForm(f => ({ ...f, fullName: '', mrn: '' })) }}>
              Not them
            </button>
          </div>
        )}
        {newOnNumber && (
          <div style={{ fontSize: 12.5, color: BIZ.mutedWarm }}>
            {sameNameOnNumber
              ? <><b style={{ color: '#8a2b2b' }}>{sameNameOnNumber.full_name} is already registered on this number.</b>{' '}
                  <button style={{ ...btn(), fontSize: 12, padding: '2px 8px' }} onClick={() => pick(sameNameOnNumber)}>Use their record</button></>
              : <>A new person on this number.{' '}
                  <button style={{ ...btn(), fontSize: 12, padding: '2px 8px' }} onClick={() => { setNewOnNumber(false); setForm(f => ({ ...f, fullName: '' })) }}>
                    Back to the list
                  </button></>}
          </div>
        )}

        {!choosing && (<>
        <div><div style={label}>Whose number is this?</div>
          <select style={input} value={form.relation} disabled={!!picked}
            onChange={e => setForm({ ...form, relation: e.target.value })}>
            {RELATIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <div style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 4 }}>
            One number often covers a whole family. Each person gets their own
            record, so the right history and the right allergies come up.
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ flex: '0 1 110px' }}><div style={label}>Age</div>
            <input style={input} inputMode="numeric" value={form.age} readOnly={!!picked && picked.age_years != null}
              onChange={e => setForm({ ...form, age: e.target.value })} /></div>
          <div style={{ flex: '0 1 130px' }}><div style={label}>Gender</div>
            <select style={input} value={form.gender} disabled={!!picked && !!picked.gender}
              onChange={e => setForm({ ...form, gender: e.target.value })}>
              <option value="">—</option><option value="male">Male</option>
              <option value="female">Female</option><option value="other">Other</option>
            </select></div>
          <div style={{ flex: '0 1 120px' }}><div style={label}>Blood group</div>
            <select style={input} value={form.bloodGroup}
              onChange={e => setForm({ ...form, bloodGroup: e.target.value })}>
              <option value="">—</option>
              {['A+','A-','B+','B-','AB+','AB-','O+','O-'].map(g => <option key={g} value={g}>{g}</option>)}
            </select></div>
          <div style={{ flex: '1 1 140px' }}><div style={label}>File number (optional)</div>
            <input style={input} value={form.mrn} placeholder="your own numbering"
              readOnly={!!picked && !!picked.mrn?.trim()}
              onChange={e => setForm({ ...form, mrn: e.target.value })} /></div>
          <div style={{ flex: '1 1 100%' }}><div style={label}>Address</div>
            <input style={input} value={form.address} maxLength={300}
              placeholder="House / street / village"
              onChange={e => setForm({ ...form, address: e.target.value })} /></div>
          <div style={{ flex: '1 1 160px' }}><div style={label}>City / town</div>
            <input style={input} value={form.city} maxLength={80}
              onChange={e => setForm({ ...form, city: e.target.value })} /></div>
          <div style={{ flex: '0 1 130px' }}><div style={label}>PIN code</div>
            <input style={input} inputMode="numeric" maxLength={6} value={form.pinCode}
              placeholder="6 digits"
              onChange={e => {
                const pinCode = e.target.value.replace(/\D/g, '')
                setForm({ ...form, pinCode })
                lookupPin(pinCode).then(f => { if (f) setForm(now => now.pinCode === pinCode && !now.city ? { ...now, city: f.city } : now) })
              }} /></div>
          {doctors.length > 1 && (
            <div style={{ flex: '1 1 200px' }}><div style={label}>Came to see</div>
              <DoctorSelect doctors={doctors} value={underDoctor} onChange={v => { setUnderDoctor(v); setFee(emptyFee) }} allLabel="Choose the doctor" style={{ ...input, ...(noDoctor ? { borderColor: '#d64545' } : {}) }} />
              {noDoctor && fieldError('Choose the doctor they came to see')}</div>
          )}
        </div>

        {hasOpd && <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: BIZ.ink }}>
          <input type="checkbox" checked={toOpd} onChange={e => setToOpd(e.target.checked)} />
          OPD visit now — give a token{opdDoctor ? ` for ${opdDoctor.full_name}` : ''} and add the fee
        </label>}
        {toOpd && <FeeChooser doctor={opdDoctor} value={fee} onChange={setFee} input={input} />}
        {toOpd && <FeePaidChooser due={feeDueOf(fee, opdDoctor)} value={paidHow} onChange={setPaidHow} />}

        {err && <div style={{ fontSize: 12.5, color: '#8a2b2b' }}>{err}</div>}

        <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>
          A file number, once given, stays with the patient — it is not
          replaced at the counter.
        </div>
        </>)}

        {!ready && started && (
          <div role="alert" style={{ fontSize: 13, fontWeight: 700, color: '#b3261e' }}>
            To continue: {missing.join('; ')}.
          </div>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button style={btn(true)} disabled={!ready || busy} onClick={save}>
            {busy ? 'Registering…' : picked ? (toOpd ? 'Give token' : 'Open record') : toOpd ? 'Register & give token' : 'Register and open'}
          </button>
          <button style={btn()} onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  )
}

// ── One patient ─────────────────────────────────────────────────────────────

// Panes that show the medical record rather than the logistics around it.
// Mirrors the table list gated in 0057; if one moves, both move.
const CLINICAL_PANES = new Set(['history', 'clinical', 'rx', 'docs', 'ot', 'lab'])

function PatientRecord({ memberId, businessId, practitionerId, doctorId, focusVisitId, startPane, onClose }: {
  memberId: string
  businessId: string
  practitionerId?: string | null
  /** The signed-in person when they are a doctor here (0178's myDoctorId). */
  doctorId?: string | null
  focusVisitId?: string | null
  startPane?: 'ipd' | null
  onClose: () => void
}) {
  const [summary, setSummary] = useState<PatientSummary | null>(null)
  const [visits, setVisits] = useState<Visit[]>([])
  const [vitals, setVitals] = useState<Vital[]>([])
  const [allergies, setAllergies] = useState<Allergy[]>([])
  const [conditions, setConditions] = useState<Condition[]>([])
  const [meds, setMeds] = useState<Medication[]>([])
  const [scripts, setScripts] = useState<Prescription[]>([])
  const [docs, setDocs] = useState<PatientDocument[]>([])
  const [stays, setStays] = useState<Admission[]>([])
  const [charges, setCharges] = useState<Charge[]>([])
  const [payments, setPayments] = useState<PatientPayment[]>([])
  const [account, setAccount] = useState<Account | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // Starts false. RLS denies rather than errors, so without this a receptionist
  // would get the clinical panes rendering empty — which reads as "this patient
  // has no allergies" rather than "you cannot see them", and that is the more
  // dangerous of the two. Assume not-clinical until told otherwise.
  const [clinical, setClinical] = useState(false)
  // A nurse is clinical but is not a prescriber. Same reason as above for
  // starting false: the ordering form is offered only once we know.
  const [prescriber, setPrescriber] = useState(false)
  const [pane, setPane] = useState<'history' | 'clinical' | 'vitals' | 'rx' | 'docs' | 'ipd' | 'ot' | 'lab' | 'money' | 'refer'>(startPane ?? 'history')
  // 0168: the Lab tests pane, where the clinic runs a lab (or is one).
  const [labOn, setLabOn] = useState(false)
  useEffect(() => { getLabSettings(businessId).then(s => setLabOn(s.on)).catch(() => setLabOn(false)) }, [businessId])
  // 0277: what this business runs. A pathology lab keeps patients and their
  // reports — no visits, prescriptions or admissions to show. A switched-off
  // system hides its panes; the records stay (and an old admission still shows).
  const [care, setCare] = useState<{ opd: boolean; ipd: boolean; isLab: boolean } | null>(null)
  useEffect(() => {
    Promise.all([getModuleAccess(businessId), supabase.from('businesses').select('vertical').eq('id', businessId).maybeSingle()])
      .then(([m, b]) => setCare({ ...m, isLab: b.data?.vertical === 'lab' }))
      .catch(() => setCare(null))
  }, [businessId])

  // 0138: a doctor sees only patients they have been involved with here (or
  // were referred). Anyone else's shows a notice, not empty tabs that read as
  // "no allergies, no history".
  const [otherDoctors, setOtherDoctors] = useState(false)
  useEffect(() => {
    let cancelled = false
    getMyRole(businessId)
      .then(async r => {
        if (cancelled) return
        let sees = true
        if (isClinicalRole(r)) {
          const { data, error } = await supabase.rpc('sehat_caller_sees_patient', { p_business: businessId, p_member: memberId })
          sees = error ? true : data !== false   // older database without 0138: as before
        }
        if (cancelled) return
        setOtherDoctors(isClinicalRole(r) && !sees)
        setClinical(isClinicalRole(r) && sees); setPrescriber(mayPrescribe(r) && sees)
      })
      .catch(() => { /* stays false — the database refuses either way */ })
    return () => { cancelled = true }
  }, [businessId, memberId])

  // Note isClinicalRole returns TRUE against a database with no role system at
  // all (pre-0057), which is deliberate — see RoleLookup.enforced. It is the
  // behaviour that was in force before roles existed, not a bypass.

  // 'history' is the default and is clinical, so reception would land on an
  // empty Visits pane whose tab is not even drawn. Fall through to Admissions
  // rather than tracking the default in two places.
  // 0277: in a lab, the reports are the record — reception sees them too.
  const labRecord = !!care?.isLab && !care.opd
  const hasOpd = !care || care.opd || !care.isLab
  const hasIpd = !care || care.ipd || stays.length > 0
  const paneOn = (id: string) =>
    ['history', 'clinical', 'vitals', 'rx', 'refer'].includes(id) ? hasOpd
      : ['ipd', 'ot'].includes(id) ? hasIpd
      : id === 'money' ? !labRecord
      : true
  const fallback = labRecord ? 'lab' : 'ipd'
  const shown = (!clinical && CLINICAL_PANES.has(pane) && !(care?.isLab && pane === 'lab')) || !paneOn(pane) ? fallback : pane

  const reload = useCallback(async () => {
    try {
      const [s, v, vt, a, c, m, rx, dc, ad, ch, pm, acc] = await Promise.all([
        getPatientSummary(memberId, businessId),
        getVisits(memberId, businessId),
        getVitals(memberId, businessId),
        getAllergies(memberId, businessId),
        getConditions(memberId, businessId),
        getMedications(memberId, businessId),
        getPrescriptions(memberId, businessId),
        getDocuments(memberId, businessId),
        getAdmissions(memberId, businessId),
        getCharges(memberId, businessId),
        getPayments(memberId, businessId),
        getAccount(memberId, businessId),
      ])
      setSummary(s); setVisits(v); setVitals(vt)
      setAllergies(a); setConditions(c); setMeds(m)
      setScripts(rx); setDocs(dc); setStays(ad)
      setCharges(ch); setPayments(pm); setAccount(acc)
      setError('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [memberId, businessId])

  useEffect(() => { setLoading(true); reload() }, [reload])

  if (loading) return <div style={{ ...card, textAlign: 'center' }}><Spinner /></div>
  if (error) return <div style={{ ...card, color: '#8a2b2b' }}>{error}</div>
  if (!summary) return <div style={{ ...card }}>That patient is not on this clinic's list.</div>

  const live = allergies.filter(a => a.is_active)

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {/* header */}
      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 20, fontWeight: 800, color: BIZ.ink }}>{summary.full_name}
              {summary.also_known_as && <span style={{ fontSize: 13, fontWeight: 500, color: BIZ.muted, marginLeft: 8 }}>also known as {summary.also_known_as}</span>}</div>
            <div style={{ fontSize: 13, color: BIZ.muted, marginTop: 3 }}>
              {summary.phone}
              {age(summary) != null && ` · ${age(summary)}y`}
              {summary.gender && ` · ${summary.gender}`}
              {summary.blood_group && ` · ${summary.blood_group}`}
              {summary.mrn && ` · file ${summary.mrn}`}
            </div>
            <OtherNumbers businessId={businessId} memberId={memberId} />
            <PatientDetailsEditor businessId={businessId} memberId={memberId} summary={summary} onSaved={reload} />
            <AbhaLine businessId={businessId} memberId={memberId} summary={summary} onSaved={reload}
              address={<PatientAddress key={String(summary.abha_verified_at)} businessId={businessId} memberId={memberId} />} />
            <div style={{ fontSize: 12.5, color: BIZ.mutedWarm, marginTop: 3 }}>
              {summary.visits_here} visit{summary.visits_here === 1 ? '' : 's'} here
              {summary.last_seen_at && ` · last seen ${when(summary.last_seen_at)}`}
              {' · added via '}{summary.source.replace('_', ' ')}
            </div>
            <RegisteredUnder businessId={businessId} memberId={memberId} />
          </div>
          <button onClick={onClose} aria-label="Close record" style={{ ...btn(), padding: 7 }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Allergies come first and in red. A prescribing screen that makes this
            something you scroll to find is unsafe. */}
        {live.length > 0 && (
          <div style={{
            marginTop: 13, padding: '10px 12px', borderRadius: 10,
            background: '#fdf1f1', border: '1px solid #f0c9c9',
            display: 'flex', gap: 9, alignItems: 'flex-start',
          }}>
            <AlertTriangle className="w-4 h-4" style={{ color: '#b3261e', flex: '0 0 auto', marginTop: 1 }} />
            <div style={{ fontSize: 13.5, color: '#8a2b2b', fontWeight: 700 }}>
              Allergic to {live.map(a => a.substance + (a.severity ? ` (${a.severity})` : '')).join(', ')}
            </div>
          </div>
        )}

        {(summary.conditions?.length || summary.next_follow_up) && (
          <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 7 }}>
            {(summary.conditions ?? []).map(c => (
              <span key={c} style={{
                fontSize: 12, fontWeight: 700, padding: '4px 9px', borderRadius: 999,
                background: BIZ.chipBg, color: BIZ.chipText,
              }}>{c}</span>
            ))}
            {summary.next_follow_up && (
              <span style={{
                fontSize: 12, fontWeight: 700, padding: '4px 9px', borderRadius: 999,
                background: '#fff5e5', color: '#8a5a00',
              }}>
                <Calendar className="w-3 h-3" style={{ display: 'inline', marginRight: 4 }} />
                Follow-up due {when(summary.next_follow_up)}
              </span>
            )}
          </div>
        )}
      </div>

      {/* The consent toggle is clinical too. It is the gate on recording a
          consultation, and it is not reception's to give on a doctor's behalf —
          0057 refuses the write regardless. */}
      {/* Anyone at the clinic, reception included: it is usually asked at the
          desk. It decides whether this clinic's WhatsApp broadcasts reach them. */}
      <MarketingConsent memberId={summary.patient_member_id} businessId={businessId} />

      {/* Hidden unless RECORDING_ENABLED — see env.ts for why. */}
      {RECORDING_ENABLED && clinical && (
        <RecordingConsent
          summary={summary}
          businessId={businessId}
          onChange={reload}
        />
      )}

      {RECORDING_ENABLED && clinical && summary.recording_consent && (
        <ConsultationRecorder
          memberId={memberId} businessId={businessId}
          practitionerId={practitionerId} visits={visits} onChange={reload}
        />
      )}

      {hasOpd && <OpdVisitCard memberId={memberId} businessId={businessId} practitionerId={practitionerId} onChange={reload} />}

      {/* Panes. The clinical ones are not shown to reception — the database
          refuses them either way, but a tab that opens onto nothing looks like
          a patient with no history rather than a permission you do not have. */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {([
          ['history', 'Visits', true], ['clinical', 'Medical history', true],
          ['vitals', 'Vitals', false], ['rx', 'Prescriptions', true],
          ['docs', 'Documents', true], ['ipd', 'Admissions', false], ['ot', 'Operations', true],
          // 0290: every clinic has Lab tests — with no lab of its own it sends them to another.
          ['lab', care?.isLab ? 'Reports' : 'Lab tests', !care?.isLab] as const,
          ['money', 'Billing', false], ['refer', 'Refer to doctor', false],
        ] as const)
          .filter(([id, , needsClinical]) => (clinical || !needsClinical) && paneOn(id))
          .map(([id, lbl]) => (
            <button key={id} onClick={() => setPane(id)}
              style={{ ...btn(shown === id), fontSize: 12.5 }}>{lbl}</button>
          ))}
      </div>

      {/* 0152: today's vitals up front for the consultation, whichever pane is
          open — taken at the queue by the nurse or the desk. */}
      {clinical && vitals[0] && new Date(vitals[0].recorded_at).toDateString() === new Date().toDateString() && (
        <div style={{ ...card, fontSize: 13, color: '#0f4f37', background: '#f3faf6', borderColor: '#bfe3d0' }}>
          <b>Today's vitals</b> ({new Date(vitals[0].recorded_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}):{' '}
          {vitalsLine(vitals[0]) || '—'}
        </div>
      )}

      {!clinical && otherDoctors && (
        <div style={{ ...card, fontSize: 13, color: BIZ.ink, background: '#fff8eb', borderColor: '#f0dcb0' }}>
          This patient is under another doctor here, so their medical record is not shown to you.
          It opens once they are referred to you, booked with you, or seen in your OPD.
        </div>
      )}
      {!clinical && !otherDoctors && !labRecord && (
        <div style={{ fontSize: 12.5, color: BIZ.mutedWarm }}>
          Your account is not registered as a doctor here, so the medical record
          is not shown. Beds, the queue and billing are.
        </div>
      )}

      {shown === 'history' && (
        <VisitHistory
          visits={visits} memberId={memberId} businessId={businessId}
          practitionerId={practitionerId} doctorId={doctorId ?? null} focusVisitId={focusVisitId ?? null} onAdded={reload}
        />
      )}
      {shown === 'clinical' && (
        <ClinicalPane
          memberId={memberId} businessId={businessId}
          allergies={allergies} conditions={conditions} meds={meds} onChange={reload}
        />
      )}
      {shown === 'vitals' && (
        <VitalsPane memberId={memberId} businessId={businessId} vitals={vitals} onChange={reload} />
      )}
      {shown === 'rx' && (
        <PrescriptionsPane
          scripts={scripts} summary={summary} memberId={memberId} businessId={businessId}
          practitionerId={practitionerId} allergies={live} onChange={reload}
        />
      )}
      {shown === 'ipd' && (
        <AdmissionsPane
          stays={stays} memberId={memberId} businessId={businessId}
          practitionerId={practitionerId} doctorId={doctorId ?? null} onChange={reload}
          clinical={clinical} prescriber={prescriber}
        />
      )}
      {shown === 'lab' && (
        <LabTestsPane memberId={memberId} businessId={businessId} visits={visits} labOn={labOn || !!care?.isLab}
          admitted={stays.some(s => s.status === 'admitted')} />
      )}
      {shown === 'ot' && (
        <OperationsPane memberId={memberId} businessId={businessId} stays={stays} />
      )}
      {shown === 'refer' && (
        <ReferPane memberId={memberId} businessId={businessId} practitionerId={practitionerId} onChange={reload} />
      )}
      {shown === 'money' && (
        <BillingPane
          charges={charges} payments={payments} account={account} stays={stays}
          memberId={memberId} businessId={businessId}
          practitionerId={practitionerId} doctorId={doctorId ?? null} onChange={reload}
        />
      )}
      {shown === 'docs' && (
        <DocumentsPane
          docs={docs} memberId={memberId} businessId={businessId}
          practitionerId={practitionerId} onChange={reload}
        />
      )}
    </div>
  )
}

// ── Lab tests (0168) ────────────────────────────────────────────────────────
//
// The doctor orders tests or a package from the visit, into the clinic's own
// lab; the order goes to the lab's queue and the charge onto the patient's
// account. Results come back here as the approved report.

function LabTestsPane({ memberId, businessId, visits, labOn, admitted }: {
  memberId: string; businessId: string; visits: Visit[]; labOn: boolean; admitted: boolean
}) {
  const [orders, setOrders] = useState<LabOrder[]>([])
  // 0290: sending tests to another lab on Sehatsandhi.
  const [referring, setReferring] = useState(false)
  const [referTick, setReferTick] = useState(0)
  const [tests, setTests] = useState<LabTest[]>([])
  const [packages, setPackages] = useState<LabPackage[]>([])
  const [ordering, setOrdering] = useState(false)
  const [testIds, setTestIds] = useState<string[]>([])
  const [packageIds, setPackageIds] = useState<string[]>([])
  const [visitId, setVisitId] = useState('')
  const [urgent, setUrgent] = useState(false)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [uploads, setUploads] = useState<UploadedReport[]>([])
  const load = useCallback(() => {
    if (!labOn) return
    getOrders(businessId, { memberId }).then(setOrders).catch(() => setOrders([]))
    getUploads(businessId, { memberId }).then(setUploads).catch(() => setUploads([]))
  }, [businessId, memberId, labOn])
  useEffect(load, [load])
  useEffect(() => {
    if (!labOn) return
    getTests(businessId).then(setTests).catch(() => setTests([]))
    getPackages(businessId).then(setPackages).catch(() => setPackages([]))
  }, [businessId, labOn])
  const today = new Date().toISOString().slice(0, 10)
  const openOrder = () => {
    setVisitId(visits.find(v => (v.visit_date ?? '') === today)?.id ?? '')
    setTestIds([]); setPackageIds([]); setUrgent(false); setNotes(''); setErr(''); setOrdering(true)
  }
  const submit = async () => {
    setBusy(true); setErr('')
    try {
      await createOrder(businessId, { memberId, testIds, packageIds, visitId: visitId || null, priority: urgent ? 'urgent' : 'routine', notes })
      setOrdering(false); load()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {!ordering && !referring && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {labOn && <button style={btn(true)} onClick={openOrder} disabled={!tests.length}>
            <Plus className="w-3.5 h-3.5" style={{ display: 'inline', marginRight: 4 }} />Order lab tests
          </button>}
          <button style={btn(!labOn)} onClick={() => setReferring(true)}>Send to another lab</button>
          {labOn && !tests.length && <span style={{ fontSize: 12.5, color: BIZ.muted }}>Your lab has no tests set up yet.</span>}
        </div>
      )}
      {referring && (
        <ReferTests businessId={businessId} memberId={memberId} admitted={admitted}
          visitId={visits.find(v => (v.visit_date ?? '') === today)?.id ?? null}
          onSent={() => { setReferring(false); setReferTick(t => t + 1) }} onClose={() => setReferring(false)} />
      )}
      <ReferredList businessId={businessId} memberId={memberId} reloadKey={referTick} />
      {ordering && (
        <div style={{ ...card, display: 'grid', gap: 10 }}>
          <TestPicker tests={tests} packages={packages} testIds={testIds} packageIds={packageIds} setTestIds={setTestIds} setPackageIds={setPackageIds} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <select style={{ ...input, flex: '1 1 220px' }} value={visitId} onChange={e => setVisitId(e.target.value)}>
              <option value="">Not linked to a visit</option>
              {visits.slice(0, 10).map(v => <option key={v.id} value={v.id}>Visit {when(v.visit_date)}{v.diagnosis ? ` · ${v.diagnosis}` : ''}</option>)}
            </select>
            <input style={{ ...input, flex: '2 1 240px' }} placeholder="Note for the lab (fasting, clinical details)" value={notes} onChange={e => setNotes(e.target.value)} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}><input type="checkbox" checked={urgent} onChange={e => setUrgent(e.target.checked)} /> Urgent</label>
          </div>
          {err && <div style={{ color: '#8a2b2b', fontSize: 13 }}>{err}</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={btn(true)} disabled={busy || (!testIds.length && !packageIds.length)} onClick={submit}>{busy ? 'Ordering…' : 'Send to lab'}</button>
            <button style={btn()} onClick={() => setOrdering(false)}>Cancel</button>
          </div>
        </div>
      )}
      {labOn && orders.length === 0 && !ordering && <div style={{ ...card, color: BIZ.muted, fontSize: 13.5 }}>No tests in our lab for this patient.</div>}
      {orders.map(o => (
        <div key={o.id} style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14.5, fontWeight: 700, color: BIZ.ink }}>{o.order_no}{o.priority === 'urgent' ? ' · URGENT' : ''}</span>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: o.status === 'reported' ? BIZ.green : BIZ.mutedWarm }}>{STATUS_LABEL[o.status]} · {when(o.created_at)}</span>
          </div>
          <div style={{ fontSize: 13, color: BIZ.ink, marginTop: 4 }}>{o.items.map(i => i.name).join(', ')}</div>
          <div style={{ fontSize: 12, color: BIZ.muted, marginTop: 4 }}>
            Ordered by {o.ordered_by_name ?? o.created_by_name ?? '—'}
            {o.latest_report && <> · <a href={`/lab/${o.latest_report.token}`} target="_blank" rel="noreferrer" style={{ color: BIZ.green, fontWeight: 700 }}>View report {o.latest_report.report_no}</a>
              {' '}(signed {o.latest_report.approved_by_name})</>}
            {uploads.filter(u => u.order_id === o.id && !u.purged_at).map(u => (
              <span key={u.id}> · <a href={`/lab/file/${u.public_token}`} target="_blank" rel="noreferrer" style={{ color: BIZ.green, fontWeight: 700 }}>Open report file</a></span>
            ))}
          </div>
        </div>
      ))}
      {uploads.some(u => !u.order_id) && (
        <div style={card}>
          <div style={{ ...label, marginBottom: 6 }}>Uploaded lab reports</div>
          {uploads.filter(u => !u.order_id).map(u => (
            <div key={u.id} style={{ fontSize: 13, padding: '5px 0', borderTop: `1px solid ${BIZ.border}` }}>
              {u.purged_at ? <span style={{ color: BIZ.muted }}>{u.title} — removed after the retention period</span>
                : <a href={`/lab/file/${u.public_token}`} target="_blank" rel="noreferrer" style={{ color: BIZ.green, fontWeight: 700 }}>{u.title}</a>}
              <span style={{ color: BIZ.muted }}> · {when(u.report_date ?? u.created_at)} · kept until {when(u.expires_on)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Operations (0162) ───────────────────────────────────────────────────────
//
// The OT register for one patient: every surgery as its own record — the day
// it was done, major or minor OT, surgeon, anaesthesia, findings, implants and
// what the patient was told after — so it can be found later by any of them.

const blankSurgery = (): NewSurgery => ({
  admission_id: null, performed_on: new Date().toISOString().slice(0, 10), start_time: null, end_time: null,
  ot_type: 'major', urgency: 'elective', procedure_name: '', indication: null, surgeon_id: null, surgeon_name: null,
  assistants: null, anaesthetist: null, anaesthesia: null, findings: null, procedure_notes: null, implants: null,
  specimen: null, complications: null, post_op_instructions: null,
})

function OperationsPane({ memberId, businessId, stays }: { memberId: string; businessId: string; stays: Admission[] }) {
  const [list, setList] = useState<Surgery[]>([])
  const [adding, setAdding] = useState(false)
  const [f, setF] = useState<NewSurgery>(blankSurgery)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [cancelling, setCancelling] = useState<string | null>(null)
  const [why, setWhy] = useState('')
  // 0289: the planned surgery this record is being made from, if any.
  const [fromPlan, setFromPlan] = useState<string | null>(null)
  const [planTick, setPlanTick] = useState(0)
  const doctors = useDoctors(businessId)
  const load = useCallback(() => { getSurgeries(memberId, businessId).then(setList) }, [memberId, businessId])
  useEffect(load, [load])

  const set = (k: keyof NewSurgery) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF(x => ({ ...x, [k]: e.target.value || null }))
  const text = (k: keyof NewSurgery, lbl: string, ph = '') => (
    <div style={{ flex: '1 1 100%' }}><div style={label}>{lbl}</div>
      <textarea style={{ ...input, minHeight: 54 }} placeholder={ph} value={(f[k] as string) ?? ''} onChange={set(k)} /></div>
  )
  const save = async () => {
    setBusy(true); setErr('')
    try {
      const id = await recordSurgery(memberId, businessId, f)
      if (fromPlan) await markPlannedDone(fromPlan, id)
      setAdding(false); setF(blankSurgery()); setFromPlan(null); setPlanTick(t => t + 1); load()
    }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const recordFromPlan = (p: PlannedSurgery) => {
    const base = blankSurgery()
    setF({ ...base, procedure_name: p.procedure_name, ot_type: p.ot_type, admission_id: p.admission_id,
           // The planned day once it has come; today if it was done early.
           performed_on: p.planned_on <= base.performed_on ? p.planned_on : base.performed_on,
           surgeon_id: p.surgeon_id, surgeon_name: p.surgeon_id ? null : p.surgeon_name,
           start_time: p.planned_time?.slice(0, 5) ?? null })
    setFromPlan(p.id); setAdding(true)
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <PlannedSurgeries businessId={businessId} memberId={memberId} stays={stays} doctors={doctors}
        onRecord={recordFromPlan} refreshKey={planTick} />
      {!adding && (
        <div><button style={btn(true)} onClick={() => {
          const open = stays.find(s => s.status === 'admitted')
          setF({ ...blankSurgery(), admission_id: open?.id ?? null, ot_type: open ? 'major' : 'minor' }); setAdding(true)
        }}>
          <Plus className="w-3.5 h-3.5" style={{ display: 'inline', marginRight: 4 }} />Record an operation
        </button></div>
      )}

      {adding && (
        <div style={{ ...card, display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ flex: '2 1 260px' }}><div style={label}>Operation / procedure *</div>
              <input style={input} value={f.procedure_name} onChange={e => setF({ ...f, procedure_name: e.target.value })}
                placeholder="Laparoscopic cholecystectomy" /></div>
            <div style={{ flex: '0 1 150px' }}><div style={label}>Date performed *</div>
              <input type="date" style={input} value={f.performed_on} onChange={e => setF({ ...f, performed_on: e.target.value })} /></div>
            <div style={{ flex: '0 1 110px' }}><div style={label}>Start</div>
              <input type="time" style={input} value={f.start_time ?? ''} onChange={set('start_time')} /></div>
            <div style={{ flex: '0 1 110px' }}><div style={label}>End</div>
              <input type="time" style={input} value={f.end_time ?? ''} onChange={set('end_time')} /></div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ flex: '0 1 140px' }}><div style={label}>OT</div>
              <select style={input} value={f.ot_type} onChange={e => setF({ ...f, ot_type: e.target.value as OtType })}>
                <option value="major">Major OT</option><option value="minor">Minor OT</option></select></div>
            <div style={{ flex: '0 1 140px' }}><div style={label}>Urgency</div>
              <select style={input} value={f.urgency} onChange={e => setF({ ...f, urgency: e.target.value as NewSurgery['urgency'] })}>
                <option value="elective">Elective</option><option value="emergency">Emergency</option></select></div>
            <div style={{ flex: '0 1 150px' }}><div style={label}>Anaesthesia</div>
              <select style={input} value={f.anaesthesia ?? ''} onChange={set('anaesthesia')}>
                <option value="">—</option>
                {ANAESTHESIA.map(a => <option key={a} value={a}>{a[0].toUpperCase() + a.slice(1)}</option>)}</select></div>
            <div style={{ flex: '1 1 200px' }}><div style={label}>Admission (IPD)</div>
              <select style={input} value={f.admission_id ?? ''} onChange={set('admission_id')}>
                <option value="">None — OPD / day care</option>
                {stays.map(s => <option key={s.id} value={s.id}>{s.admission_no} · {when(s.admitted_at)}</option>)}</select></div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 200px' }}><div style={label}>Surgeon</div>
              <select style={input} value={f.surgeon_id ?? ''} onChange={set('surgeon_id')}>
                <option value="">Visiting surgeon (type the name)</option>
                {doctors.map(d => <option key={d.practitioner_id} value={d.practitioner_id}>{d.full_name}</option>)}</select></div>
            {!f.surgeon_id && (
              <div style={{ flex: '1 1 180px' }}><div style={label}>Surgeon's name</div>
                <input style={input} value={f.surgeon_name ?? ''} onChange={set('surgeon_name')} /></div>
            )}
            <div style={{ flex: '1 1 180px' }}><div style={label}>Assistants</div>
              <input style={input} value={f.assistants ?? ''} onChange={set('assistants')} /></div>
            <div style={{ flex: '1 1 180px' }}><div style={label}>Anaesthetist</div>
              <input style={input} value={f.anaesthetist ?? ''} onChange={set('anaesthetist')} /></div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {text('indication', 'Indication / pre-op diagnosis')}
            {text('findings', 'Findings')}
            {text('procedure_notes', 'Procedure notes')}
            {text('implants', 'Implants', 'Mesh, plate, IOL… with size and lot number')}
            {text('specimen', 'Specimen sent')}
            {text('complications', 'Complications')}
            {text('post_op_instructions', 'Post-op instructions', 'No heavy lifting for 6 weeks, dressing on day 3…')}
          </div>
          {err && <div style={{ color: '#8a2b2b', fontSize: 13 }}>{err}</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={btn(true)} disabled={busy || f.procedure_name.trim().length < 3 || !f.performed_on} onClick={save}>
              {busy ? 'Saving…' : 'Save operation'}</button>
            <button style={btn()} onClick={() => { setAdding(false); setFromPlan(null) }}>Cancel</button>
          </div>
        </div>
      )}

      {list.length === 0 && !adding && (
        <div style={{ ...card, color: BIZ.muted, fontSize: 13.5 }}>No operations recorded for this patient.</div>
      )}
      {list.map(s => (
        <div key={s.id} style={{ ...card, opacity: s.status === 'cancelled' ? 0.55 : 1 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: BIZ.ink, textDecoration: s.status === 'cancelled' ? 'line-through' : 'none' }}>
              {s.procedure_name}
            </span>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: s.ot_type === 'major' ? '#9a3412' : BIZ.mutedWarm }}>
              {s.ot_type === 'major' ? 'Major OT' : 'Minor OT'}{s.urgency === 'emergency' ? ' · Emergency' : ''} · {when(s.performed_on)}
              {s.start_time ? ` · ${s.start_time.slice(0, 5)}${s.end_time ? `–${s.end_time.slice(0, 5)}` : ''}` : ''}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 3 }}>
            {[s.surgeon_name && `Surgeon ${s.surgeon_name}`, s.assistants && `assisted by ${s.assistants}`,
              s.anaesthesia && `${s.anaesthesia} anaesthesia`, s.anaesthetist && `by ${s.anaesthetist}`,
              stays.find(a => a.id === s.admission_id)?.admission_no].filter(Boolean).join(' · ')}
          </div>
          {([['Indication', s.indication], ['Findings', s.findings], ['Procedure', s.procedure_notes], ['Implants', s.implants],
             ['Specimen', s.specimen], ['Complications', s.complications], ['Post-op instructions', s.post_op_instructions]] as const)
            .filter(([, v]) => v).map(([k, v]) => (
              <div key={k} style={{ fontSize: 13, color: BIZ.ink, marginTop: 4, whiteSpace: 'pre-wrap' }}><b>{k}:</b> {v}</div>
            ))}
          <div style={{ fontSize: 11.5, color: BIZ.mutedWarm, marginTop: 6 }}>
            Recorded by {s.recorded_by_name ?? '—'} on {when(s.created_at)}
            {s.status === 'cancelled' && ` · cancelled: ${s.cancelled_reason}`}
            {s.status === 'done' && cancelling !== s.id && (
              <button style={{ ...btn(), padding: '2px 8px', fontSize: 11.5, marginLeft: 8 }} onClick={() => { setCancelling(s.id); setWhy('') }}>
                Recorded by mistake?</button>
            )}
          </div>
          {cancelling === s.id && (
            <div style={{ display: 'flex', gap: 7, marginTop: 8 }}>
              <input style={input} placeholder="Why is this record wrong?" value={why} onChange={e => setWhy(e.target.value)} />
              <button style={btn(true)} disabled={why.trim().length < 3}
                onClick={async () => { try { await cancelSurgery(s.id, why); setCancelling(null); load() } catch (e) { setErr((e as Error).message) } }}>
                Cancel record</button>
              <button style={btn()} onClick={() => setCancelling(null)}>Keep</button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

// ── Prescriptions ───────────────────────────────────────────────────────────

const blankItem = (): PrescriptionItem => ({ drug_name: '', strength: '', dosage: '', duration: '', instructions: '' })

function PrescriptionsPane({ scripts, summary, memberId, businessId, practitionerId, allergies, onChange }: {
  scripts: Prescription[]
  summary: PatientSummary
  memberId: string
  businessId: string
  practitionerId?: string | null
  allergies: Allergy[]
  onChange: () => void
}) {
  const [writing, setWriting] = useState(false)
  const [items, setItems] = useState<PrescriptionItem[]>([blankItem()])
  const [diagnosis, setDiagnosis] = useState('')
  const [advice, setAdvice] = useState('')
  const [followUp, setFollowUp] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')

  const setItem = (i: number, patch: Partial<PrescriptionItem>) =>
    setItems(list => list.map((it, j) => j === i ? { ...it, ...patch } : it))
  // 1 Oct 2026: suggestions from the clinic's own pharmacy — in stock only.
  const [stock, setStock] = useState<StockRow[]>([])
  const [suggestAt, setSuggestAt] = useState<number | null>(null)
  useEffect(() => { if (writing) inStockMedicines(businessId).then(setStock) }, [writing, businessId])

  const issue = async () => {
    if (!practitionerId) {
      setErr('Only a registered doctor can issue a prescription, and this login is not one. '
        + 'Ask the doctor to sign in, or add them to the roster under Business.')
      return
    }
    setBusy(true); setErr(''); setNote('')
    try {
      await issuePrescription({
        patientMemberId: memberId, businessId, practitionerId,
        items, diagnosis, advice, followUpDate: followUp || null,
      })
      setItems([blankItem()]); setDiagnosis(''); setAdvice(''); setFollowUp('')
      setWriting(false); onChange()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {!writing && (
        <button onClick={() => setWriting(true)} style={{ ...btn(true), justifySelf: 'start' }}>
          <Plus className="w-4 h-4" style={{ display: 'inline', marginRight: 5 }} /> Write a prescription
        </button>
      )}

      {writing && (
        <div style={card}>
          {/* The allergy warning is repeated here on purpose. It is in the
              header too, but this is the moment it matters — a doctor typing a
              drug name should not have to scroll up to be reminded. */}
          {allergies.length > 0 && (
            <div style={{
              marginBottom: 12, padding: '9px 11px', borderRadius: 9,
              background: '#fdf1f1', border: '1px solid #f0c9c9',
              color: '#8a2b2b', fontSize: 13, fontWeight: 700,
            }}>
              <AlertTriangle className="w-4 h-4" style={{ display: 'inline', marginRight: 6 }} />
              Allergic to {allergies.map(a => a.substance).join(', ')}
            </div>
          )}

          <div style={{ display: 'grid', gap: 10 }}>
            <div><div style={label}>Diagnosis</div>
              <input style={input} value={diagnosis} onChange={e => setDiagnosis(e.target.value)} /></div>

            <div>
              <div style={label}>Medicines</div>
              {items.map((it, i) => (
                <div key={i} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 7 }}>
                  <div style={{ flex: '2 1 160px', position: 'relative' }}>
                    <input style={{ ...input, width: '100%' }} placeholder={stock.length ? 'Medicine — type to pick from stock' : 'Medicine'}
                      value={it.drug_name} onFocus={() => setSuggestAt(i)} onBlur={() => setTimeout(() => setSuggestAt(x => x === i ? null : x), 150)}
                      onChange={e => { setItem(i, { drug_name: e.target.value }); setSuggestAt(i) }} />
                    {suggestAt === i && suggestMedicines(stock, it.drug_name).length > 0 && (
                      <div style={{ position: 'absolute', zIndex: 20, top: '100%', left: 0, right: 0, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 10, boxShadow: '0 6px 18px rgba(0,0,0,.08)', marginTop: 2 }}>
                        {suggestMedicines(stock, it.drug_name).map(sv => (
                          <button key={sv.id} type="button" onMouseDown={e => e.preventDefault()}
                            onClick={() => { const r = rxFromStock(sv); setItem(i, { drug_name: r.drug_name, strength: r.strength ?? it.strength, form: r.form }); setSuggestAt(null) }}
                            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13.5 }}>
                            {itemLabel(sv)} <span style={{ color: BIZ.muted }}>· {sv.qty_available} {sv.unit} in stock</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <input style={{ ...input, flex: '0 1 92px' }} placeholder="500 mg"
                    value={it.strength ?? ''} onChange={e => setItem(i, { strength: e.target.value })} />
                  <input style={{ ...input, flex: '0 1 88px' }} placeholder="1-0-1"
                    value={it.dosage ?? ''} onChange={e => setItem(i, { dosage: e.target.value })} />
                  <input style={{ ...input, flex: '0 1 88px' }} placeholder="5 days"
                    value={it.duration ?? ''} onChange={e => setItem(i, { duration: e.target.value })} />
                  <input style={{ ...input, flex: '1 1 120px' }} placeholder="after food"
                    value={it.instructions ?? ''} onChange={e => setItem(i, { instructions: e.target.value })} />
                  {items.length > 1 && (
                    <button aria-label="Remove medicine" style={{ ...btn(), padding: 8 }}
                      onClick={() => setItems(l => l.filter((_, j) => j !== i))}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
              <button style={{ ...btn(), marginTop: 8, fontSize: 12.5 }}
                onClick={() => setItems(l => [...l, blankItem()])}>
                <Plus className="w-3.5 h-3.5" style={{ display: 'inline', marginRight: 4 }} /> Another medicine
              </button>
            </div>

            <div><div style={label}>Advice</div>
              <textarea style={{ ...input, minHeight: 64, resize: 'vertical' }}
                value={advice} onChange={e => setAdvice(e.target.value)} /></div>

            <div><div style={label}>Come back on</div>
              <input type="date" style={input} value={followUp} onChange={e => setFollowUp(e.target.value)} /></div>

            <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>
              Once issued a prescription cannot be edited — a correction is a new
              one that replaces it. Check the doses before you sign.
            </div>

            {err && <div style={{ fontSize: 12.5, color: '#8a2b2b' }}>{err}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={issue} disabled={busy || !items.some(i => i.drug_name.trim())}
                style={btn(true)}>Issue prescription</button>
              <button onClick={() => setWriting(false)} style={btn()}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {note && <div style={{ ...card, background: '#f3faf6', borderColor: '#bfe3d0', fontSize: 13 }}>{note}</div>}
      {err && !writing && <div style={{ ...card, color: '#8a2b2b', fontSize: 13 }}>{err}</div>}

      {scripts.length === 0 && !writing && (
        <div style={{ ...card, color: BIZ.muted, fontSize: 13.5 }}>
          No prescriptions issued here yet.
        </div>
      )}

      {scripts.map(rx => (
        <div key={rx.id} style={{
          ...card,
          opacity: rx.status === 'issued' ? 1 : .72,
          borderColor: rx.status === 'cancelled' ? '#f0c9c9' : BIZ.border,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink }}>
              {rx.prescription_no}
              <span style={{ fontWeight: 600, color: BIZ.muted, marginLeft: 8 }}>{when(rx.issued_at)}</span>
              {rx.status !== 'issued' && (
                <span style={{
                  fontSize: 11, fontWeight: 800, marginLeft: 8, padding: '2px 7px', borderRadius: 999,
                  background: rx.status === 'cancelled' ? '#fdf1f1' : '#fff5e5',
                  color: rx.status === 'cancelled' ? '#8a2b2b' : '#8a5a00', textTransform: 'uppercase',
                }}>{rx.status}</span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {rx.status === 'issued' && (
                <SendMenu kind="prescription" id={rx.id} businessId={businessId} style={{ ...btn(), fontSize: 12 }} disabled={busy}
                  onSent={n => { setErr(''); setNote(n); onChange() }}>
                  <Send className="w-3.5 h-3.5" style={{ display: 'inline', marginRight: 4 }} />
                  {rx.sent_at ? 'Send again' : 'Send to patient'}
                </SendMenu>
              )}
              {rx.status === 'issued' && (
                <button style={{ ...btn(), fontSize: 12 }} disabled={busy}
                  onClick={async () => {
                    const why = window.prompt('Why is this being cancelled?')
                    if (why === null) return
                    setBusy(true)
                    try { await cancelPrescription(rx.id, why); onChange() }
                    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
                  }}>Cancel</button>
              )}
            </div>
          </div>

          <div style={{ marginTop: 9 }}>
            {rx.items.map((it, i) => (
              <div key={i} style={{ fontSize: 13.5, color: BIZ.ink }}>
                {i + 1}. <strong>{it.drug_name}</strong>
                {it.strength && ` ${it.strength}`}
                {it.dosage && ` · ${it.dosage}`}
                {it.duration && ` · ${it.duration}`}
                {it.instructions && <span style={{ color: BIZ.muted }}> — {it.instructions}</span>}
              </div>
            ))}
          </div>

          <div style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 8 }}>
            {rx.prescriber_name}
            {rx.prescriber_reg_number && ` · Reg. ${rx.prescriber_reg_number}`}
            {rx.sent_at && ` · sent ${when(rx.sent_at)}`}
            {rx.sent_channels?.length ? ` (${rx.sent_channels.join(', ')})` : ''}
          </div>
        </div>
      ))}

      <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>
        Patient {summary.full_name} is sent a link, not a file — it opens on their
        phone and expires after 90 days.
      </div>
    </div>
  )
}

// ── Uploaded documents ──────────────────────────────────────────────────────

const DOC_KINDS: [string, string][] = [
  ['prescription_scan', 'Prescription (paper)'],
  ['lab_report', 'Lab report'],
  ['discharge_summary', 'Discharge summary'],
  ['imaging', 'X-ray / scan'],
  ['consent_form', 'Consent form'],
  ['insurance', 'Insurance'],
  ['other', 'Other'],
]

function DocumentsPane({ docs, memberId, businessId, practitionerId, onChange }: {
  docs: PatientDocument[]
  memberId: string
  businessId: string
  practitionerId?: string | null
  onChange: () => void
}) {
  const [files, setFiles] = useState<File[]>([])
  const [kind, setKind] = useState('lab_report')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const upload = async () => {
    if (!files.length) return
    setBusy(true); setErr('')
    try {
      await uploadDocument(files, {
        businessId, patientMemberId: memberId, kind,
        title: title.trim() || files[0].name.replace(/\.[^.]+$/, ''), uploadedBy: practitionerId ?? null,
      })
      setFiles([]); setTitle(''); onChange()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const open = async (d: PatientDocument) => {
    try {
      // A private bucket has no permanent address, so this mints a short-lived
      // one each time rather than storing a URL that would outlive the session.
      window.open(await documentUrl(d.storage_path), '_blank', 'noopener')
    } catch (e) { setErr((e as Error).message) }
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={card}>
        <div style={{ ...label, marginBottom: 9 }}>Add a document</div>
        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="file" multiple onChange={e => setFiles(Array.from(e.target.files ?? []))}
            accept="image/*,application/pdf"
            style={{ ...input, flex: '1 1 220px', padding: 7 }} />
          <select style={{ ...input, flex: '0 1 170px' }} value={kind} onChange={e => setKind(e.target.value)}>
            {DOC_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <input style={{ ...input, flex: '1 1 160px' }} placeholder="Title (optional)"
            value={title} onChange={e => setTitle(e.target.value)} />
          <button style={btn(true)} disabled={!files.length || busy} onClick={upload}>
            <Upload className="w-4 h-4" style={{ display: 'inline', marginRight: 5 }} /> {busy ? 'Compressing…' : 'Upload'}
          </button>
        </div>
        <div style={{ fontSize: 12, color: BIZ.muted, marginTop: 6 }}>
          A PDF, or photos — pick all pages of a report together and they are compressed into one PDF.
        </div>
        {err && <div style={{ fontSize: 12.5, color: '#8a2b2b', marginTop: 8 }}>{err}</div>}
      </div>

      {docs.length === 0 ? (
        <div style={{ ...card, color: BIZ.muted, fontSize: 13.5 }}>
          <FileText className="w-4 h-4" style={{ display: 'inline', marginRight: 6 }} />
          Nothing uploaded yet. Photograph a paper prescription or a lab report and it stays on the chart.
        </div>
      ) : docs.map(d => (
        <div key={d.id} style={{ ...card, display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: BIZ.ink }}>{d.title}</div>
            <div style={{ fontSize: 12.5, color: BIZ.muted }}>
              {DOC_KINDS.find(k => k[0] === d.kind)?.[1] ?? d.kind}
              {' · '}{when(d.created_at)}
              {d.size_bytes ? ` · ${Math.max(1, Math.round(d.size_bytes / 1024))} KB` : ''}
            </div>
            {/* When this is due to be destroyed, and whether something is
                stopping that. Shown because a clinic asked for a document in
                two years needs to know now whether it will still be here. */}
            {d.legal_hold ? (
              <div style={{ fontSize: 12, color: '#8a5a00', fontWeight: 700, marginTop: 2 }}>
                On hold — kept indefinitely
                {d.legal_hold_reason && (
                  <span style={{ fontWeight: 400 }}> · {d.legal_hold_reason}</span>
                )}
              </div>
            ) : d.retain_until ? (
              <div style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 2 }}>
                Kept until {when(d.retain_until)}
              </div>
            ) : null}
          </div>
          <div style={{ display: 'flex', gap: 6, flex: '0 0 auto' }}>
            <button style={{ ...btn(), fontSize: 12 }} onClick={() => open(d)}>Open</button>
            <button style={{ ...btn(), fontSize: 12 }} disabled={busy}
              onClick={async () => {
                setBusy(true); setErr('')
                try {
                  if (d.legal_hold) {
                    if (!window.confirm(`Release the hold on "${d.title}"? It becomes eligible for destruction again.`)) return
                    await setLegalHold(d.id, false)
                  } else {
                    const why = window.prompt('Why is this being held? (complaint, medico-legal case, insurance dispute)')
                    if (!why?.trim()) return
                    await setLegalHold(d.id, true, why.trim())
                  }
                  onChange()
                } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
              }}>
              {d.legal_hold ? 'Release' : 'Hold'}
            </button>
            <button aria-label="Delete document" style={{ ...btn(), padding: 8 }}
              onClick={async () => {
                if (!window.confirm(`Delete "${d.title}"? This cannot be undone.`)) return
                try { await deleteDocument(d); onChange() } catch (e) { setErr((e as Error).message) }
              }}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

// ── Registered under (0121) ─────────────────────────────────────────────────
// Which doctor this patient belongs to at this hospital. Shown on the record's
// header; changing it moves the patient onto that doctor's list.
function RegisteredUnder({ businessId, memberId }: { businessId: string; memberId: string }) {
  const doctors = useDoctors(businessId)
  const [doc, setDoc] = useState<string | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { getPatientDoctor(businessId, memberId).then(setDoc).catch(() => setDoc(null)) }, [businessId, memberId])
  if (doctors.length < 2) return null
  return (
    <div style={{ marginTop: 6, display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5, color: BIZ.muted, flexWrap: 'wrap' }}>
      Registered under
      <DoctorSelect doctors={doctors} value={doc} allLabel="No particular doctor"
        style={{ ...input, width: 'auto', padding: '4px 8px', fontSize: 12.5 }}
        onChange={async d => {
          setErr('')
          try { await setPatientDoctor(businessId, memberId, d); setDoc(d) } catch (e) { setErr((e as Error).message) }
        }} />
      {err && <span style={{ color: '#8a2b2b' }}>{err}</span>}
    </div>
  )
}

// ── Consent, and the toggle that depends on it ──────────────────────────────

// WhatsApp updates from THIS clinic (0116). Per clinic, not per phone.
// 0239: a patient is on the clinic's list until they say stop — by replying
// STOP, or by telling the desk, which is what the button here records.
function MarketingConsent({ memberId, businessId }: { memberId: string; businessId: string }) {
  const [state, setState] = useState<{ granted: boolean; at: string | null } | null>(null)
  const [asking, setAsking] = useState(false)
  const [basis, setBasis] = useState('Asked at the front desk to get updates again')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = () => getMarketingConsent(memberId, businessId).then(setState).catch(e => setErr((e as Error).message))
  useEffect(() => { load() }, [memberId, businessId]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (granted: boolean) => {
    if (granted && !basis.trim()) { setErr('Say how the patient asked — it is the evidence.'); return }
    setBusy(true); setErr('')
    try {
      await setMarketingConsent(memberId, businessId, granted, granted ? basis.trim() : 'Patient asked the clinic to stop')
      setAsking(false); await load()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  if (!state) return null
  const on = state.granted
  return (
    <div style={{ ...card, background: on ? '#f3faf6' : '#fff', borderColor: on ? '#bfe3d0' : BIZ.border }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', minWidth: 0 }}>
          <MessageCircle className="w-4 h-4" style={{ color: on ? BIZ.green : BIZ.mutedWarm }} />
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: BIZ.ink }}>
              WhatsApp updates from this clinic {on ? 'on' : 'stopped'}
            </div>
            <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 2, maxWidth: 560 }}>
              {on
                ? 'They receive your camp, notice and health-tip broadcasts. They can stop any time by replying STOP; if they ask at the desk, stop it here.'
                : `Stopped${state.at ? ` ${shortDate(state.at)}` : ''}. They receive no broadcasts from you. Turn it back on only if they ask.`}
            </div>
          </div>
        </div>
        {on
          ? <button onClick={() => save(false)} disabled={busy} style={btn()}>Stop for this patient</button>
          : <button onClick={() => setAsking(a => !a)} style={btn(true)}>Patient asked to start again…</button>}
      </div>
      {asking && !on && (
        <div style={{ marginTop: 13, display: 'grid', gap: 8 }}>
          <div style={label}>How did they ask?</div>
          <input value={basis} onChange={e => setBasis(e.target.value)} style={input}
            placeholder="e.g. asked at the desk and agreed, or signed form no. 412" />
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => save(true)} disabled={busy} style={btn(true)}>Save consent</button>
            <button onClick={() => setAsking(false)} style={btn()}>Cancel</button>
          </div>
        </div>
      )}
      {err && <div style={{ marginTop: 8, fontSize: 12.5, color: '#b42318' }}>{err}</div>}
    </div>
  )
}

function RecordingConsent({ summary, businessId, onChange }: {
  summary: PatientSummary
  businessId: string
  onChange: () => void
}) {
  const [asking, setAsking] = useState(false)
  const [basis, setBasis] = useState('Asked in the consulting room and agreed')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const on = summary.recording_consent

  const grant = async () => {
    if (!basis.trim()) { setErr('Say how the patient agreed — it is the evidence.'); return }
    setBusy(true); setErr('')
    try {
      await grantRecordingConsent(summary.patient_member_id, businessId, basis.trim())
      setAsking(false); onChange()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const withdraw = async () => {
    setBusy(true); setErr('')
    try {
      await withdrawRecordingConsent(summary.patient_member_id, businessId)
      onChange()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={{ ...card, background: on ? '#f3faf6' : '#fff', borderColor: on ? '#bfe3d0' : BIZ.border }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', minWidth: 0 }}>
          {on ? <Mic className="w-4 h-4" style={{ color: BIZ.green }} />
              : <MicOff className="w-4 h-4" style={{ color: BIZ.mutedWarm }} />}
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: BIZ.ink }}>
              Consultation recording {on ? 'allowed' : 'not allowed'}
            </div>
            <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 2, maxWidth: 560 }}>
              {on
                ? 'This patient has agreed. The recording is transcribed into English and the audio is deleted straight away — you then check and correct the text.'
                : 'The patient has to agree before a consultation can be recorded. Ask them, then record what they said here.'}
            </div>
          </div>
        </div>
        {on
          ? <button onClick={withdraw} disabled={busy} style={btn()}>Withdraw</button>
          : <button onClick={() => setAsking(a => !a)} style={btn(true)}>Patient agreed…</button>}
      </div>

      {asking && !on && (
        <div style={{ marginTop: 13, display: 'grid', gap: 8 }}>
          <div style={label}>How did they ask?</div>
          <input value={basis} onChange={e => setBasis(e.target.value)} style={input}
            placeholder="e.g. asked verbally and agreed, or signed form no. 412" />
          <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>
            Stored as the evidence for this consent, alongside the date. Consent you
            cannot evidence is consent you cannot defend.
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={grant} disabled={busy} style={btn(true)}>Save consent</button>
            <button onClick={() => setAsking(false)} style={btn()}>Cancel</button>
          </div>
        </div>
      )}
      {err && <div style={{ marginTop: 9, fontSize: 12.5, color: '#8a2b2b' }}>{err}</div>}
    </div>
  )
}

// ── Address (0183) ──────────────────────────────────────────────────────────
// On the family's account (patients), shown and edited from any record.
function PatientAddress({ businessId, memberId }: { businessId: string; memberId: string }) {
  const [a, setA] = useState<{ address: string; city: string; pin: string } | null>(null)
  const [edit, setEdit] = useState<{ address: string; city: string; pin: string } | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(() => {
    supabase.from('patient_members').select('patients(address, city, pin_code)').eq('id', memberId).maybeSingle()
      .then(({ data }) => {
        const p = (data as { patients?: { address?: string | null; city?: string | null; pin_code?: string | null } | null } | null)?.patients
        setA({ address: p?.address ?? '', city: p?.city ?? '', pin: p?.pin_code ?? '' })
      })
  }, [memberId])
  useEffect(load, [load])
  if (!a) return null
  if (edit) return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
      <input style={{ ...input, flex: '1 1 260px' }} placeholder="Address" value={edit.address} maxLength={300} onChange={e => setEdit({ ...edit, address: e.target.value })} />
      <input style={{ ...input, flex: '1 1 120px' }} placeholder="City / town" value={edit.city} maxLength={80} onChange={e => setEdit({ ...edit, city: e.target.value })} />
      <input style={{ ...input, flex: '0 1 100px' }} placeholder="PIN" inputMode="numeric" maxLength={6} value={edit.pin} onChange={e => {
        const pin = e.target.value.replace(/\D/g, '')
        setEdit({ ...edit, pin })
        lookupPin(pin).then(f => { if (f) setEdit(now => now && now.pin === pin && !now.city ? { ...now, city: f.city } : now) })
      }} />
      <button style={btn(true)} onClick={async () => {
        setErr('')
        try { await setPatientAddress(businessId, memberId, edit.address, edit.city, edit.pin); setEdit(null); load() }
        catch (e) { setErr((e as Error).message) }
      }}>Save</button>
      <button style={btn()} onClick={() => setEdit(null)}>Cancel</button>
      {err && <div style={{ fontSize: 12, color: '#8a2b2b', width: '100%' }}>{err}</div>}
    </div>
  )
  const line = [a.address, a.city, a.pin].filter(Boolean).join(', ')
  return (
    <div style={{ fontSize: 13, color: BIZ.muted, marginTop: 3 }}>
      {line || <span style={{ color: BIZ.mutedWarm }}>No address</span>}
      <button onClick={() => setEdit(a)} style={{ marginLeft: 8, fontSize: 12, color: '#0f6b4a', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline', padding: 0 }}>
        {line ? 'Edit' : 'Add address'}
      </button>
    </div>
  )
}

// ── Visits ──────────────────────────────────────────────────────────────────

function VisitHistory({ visits, memberId, businessId, practitionerId, doctorId, focusVisitId, onAdded }: {
  visits: Visit[]
  memberId: string
  businessId: string
  /** Who is signed in (author of findings). */
  practitionerId?: string | null
  /** The signed-in person if they are a doctor here — the default doctor. */
  doctorId?: string | null
  /** 0182: open this visit for editing (the queue's Consult). */
  focusVisitId?: string | null
  onAdded: () => void
}) {
  const [adding, setAdding] = useState(false)
  const [f, setF] = useState({ chiefComplaint: '', diagnosis: '', advice: '', followUpDue: '', notes: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  // 0182: a visit belongs to the DOCTOR who saw the patient — it decides the
  // speciality form. A nurse or manager recording one picks the doctor.
  const [doctors, setDoctors] = useState<BusinessDoctor[]>([])
  const [forDoctor, setForDoctor] = useState<string>(doctorId ?? '')
  const [names, setNames] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<string | null>(focusVisitId ?? null)
  const [ef, setEf] = useState({ chiefComplaint: '', diagnosis: '', advice: '', followUpDue: '' })
  useEffect(() => {
    listBusinessDoctors(businessId).then(d => {
      setDoctors(d)
      if (!doctorId && d.length === 1) setForDoctor(d[0].practitioner_id)
    }).catch(() => setDoctors([]))
    staffNames(businessId).then(setNames).catch(() => setNames({}))
  }, [businessId, doctorId])
  useEffect(() => {
    const v = visits.find(x => x.id === editing)
    if (v) setEf({ chiefComplaint: v.chief_complaint ?? '', diagnosis: v.diagnosis ?? '', advice: v.advice ?? '', followUpDue: v.follow_up_due ?? '' })
  }, [editing, visits])
  useEffect(() => {
    if (focusVisitId) setTimeout(() => document.getElementById(`visit-${focusVisitId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300)
  }, [focusVisitId])

  const save = async () => {
    if (!forDoctor) { setErr('Choose the doctor who saw the patient.'); return }
    setBusy(true); setErr('')
    try {
      await addVisit(memberId, businessId, { ...f, followUpDue: f.followUpDue || null, practitionerId: forDoctor })
      setF({ chiefComplaint: '', diagnosis: '', advice: '', followUpDue: '', notes: '' })
      setAdding(false); onAdded()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  // A visit whose patient is still with the doctor can be finished from here.
  const [openTokens, setOpenTokens] = useState<Record<string, string>>({})
  const loadTokens = useCallback(() => {
    const ids = visits.map(v => v.id)
    if (!ids.length) { setOpenTokens({}); return }
    supabase.from('opd_queue').select('id, visit_id').in('visit_id', ids).in('status', ['called', 'in_consultation'])
      .then(({ data }) => setOpenTokens(Object.fromEntries(((data ?? []) as { id: string; visit_id: string }[]).map(r => [r.visit_id, r.id]))))
  }, [visits])
  useEffect(loadTokens, [loadTokens])
  const finishVisit = async (v: Visit) => {
    const tok = openTokens[v.id]
    if (!tok) return
    if (!(v.diagnosis ?? '').trim() && !window.confirm('No diagnosis is recorded for this visit. Finish the consultation anyway?')) return
    setBusy(true); setErr('')
    try { await setTokenStatus(tok, 'completed'); loadTokens(); onAdded() }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const saveEdit = async (id: string) => {
    setBusy(true); setErr('')
    try { await updateVisit(id, ef); setEditing(null); onAdded() }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {/* 1 Oct 2026: no "Record a visit" here. A visit made from the record
          skipped the token, the queue and the consultation charge. Visits now
          start only from the queue (Consult), which makes one for the token's
          doctor; existing visits are completed and edited below. */}
      <div style={{ fontSize: 12.5, color: BIZ.mutedWarm }}>
        A visit starts from the queue: give the patient a token, then press <b>Consult</b>.
      </div>

      {adding && (
        <div style={card}>
          <div style={{ display: 'grid', gap: 10 }}>
            <div><div style={label}>Doctor who saw the patient</div>
              <select style={input} value={forDoctor} onChange={e => setForDoctor(e.target.value)}>
                <option value="">Choose…</option>
                {doctors.map(d => <option key={d.practitioner_id} value={d.practitioner_id}>{d.full_name}</option>)}
              </select></div>
            <div><div style={label}>Complaint</div>
              <input style={input} value={f.chiefComplaint}
                onChange={e => setF({ ...f, chiefComplaint: e.target.value })}
                placeholder="What brought them in" /></div>
            <div><div style={label}>Diagnosis</div>
              <input style={input} value={f.diagnosis}
                onChange={e => setF({ ...f, diagnosis: e.target.value })} /></div>
            <div><div style={label}>Advice</div>
              <textarea style={{ ...input, minHeight: 70, resize: 'vertical' }} value={f.advice}
                onChange={e => setF({ ...f, advice: e.target.value })} /></div>
            <div><div style={label}>Follow-up due</div>
              <input type="date" style={input} value={f.followUpDue}
                onChange={e => setF({ ...f, followUpDue: e.target.value })} />
              <div style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 4 }}>
                A date here is what a reminder can be sent from later.
              </div></div>
            {err && <div style={{ fontSize: 12.5, color: '#8a2b2b' }}>{err}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={save} disabled={busy} style={btn(true)}>Save visit</button>
              <button onClick={() => setAdding(false)} style={btn()}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {visits.length === 0 && !adding && (
        <div style={{ ...card, color: BIZ.muted, fontSize: 13.5 }}>
          No visits recorded here yet.
        </div>
      )}

      {visits.map(v => (
        <div key={v.id} id={`visit-${v.id}`} style={{ ...card, ...(v.id === focusVisitId ? { boxShadow: `0 0 0 2px ${BIZ.green}` } : {}) }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink }}>
              {when(v.visit_date ?? v.created_at)}
              <span style={{
                fontSize: 11, fontWeight: 700, marginLeft: 8, padding: '2px 7px', borderRadius: 999,
                background: BIZ.creamAlt, color: BIZ.muted, textTransform: 'uppercase',
              }}>{v.visit_type}</span>
            </div>
            {v.follow_up_due && (
              <div style={{ fontSize: 12, color: '#8a5a00', fontWeight: 700 }}>
                follow-up {when(v.follow_up_due)}
              </div>
            )}
          </div>
          <div style={{ fontSize: 12, color: BIZ.muted, marginTop: 2 }}>
            {v.practitioner_id ? `Doctor: ${names[v.practitioner_id] ?? '—'}` : 'No doctor recorded'}
            {v.created_by && v.created_by !== v.practitioner_id ? ` · recorded by ${names[v.created_by] ?? 'staff'}` : ''}
          </div>
          {editing === v.id ? (
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              <div><div style={label}>Complaint</div>
                <input style={input} value={ef.chiefComplaint} onChange={e => setEf({ ...ef, chiefComplaint: e.target.value })} /></div>
              <div><div style={label}>Diagnosis</div>
                <input style={input} value={ef.diagnosis} autoFocus={v.id === focusVisitId} onChange={e => setEf({ ...ef, diagnosis: e.target.value })} /></div>
              <div><div style={label}>Advice</div>
                <textarea style={{ ...input, minHeight: 60, resize: 'vertical' }} value={ef.advice} onChange={e => setEf({ ...ef, advice: e.target.value })} /></div>
              <div><div style={label}>Follow-up due</div>
                <input type="date" style={input} value={ef.followUpDue} onChange={e => setEf({ ...ef, followUpDue: e.target.value })} /></div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => saveEdit(v.id)} disabled={busy} style={btn(true)}>Save</button>
                <button onClick={() => setEditing(null)} style={btn()}>Cancel</button>
                {openTokens[v.id] && (
                  <button onClick={async () => { await saveEdit(v.id); await finishVisit({ ...v, diagnosis: ef.diagnosis }) }} disabled={busy} style={btn(true)}>Save &amp; finish consultation</button>
                )}
              </div>
              <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>The examination for this doctor’s speciality is below. Prescribe from the Prescriptions tab.</div>
            </div>
          ) : (
            <>
              {v.chief_complaint && <Row k="Complaint" v={v.chief_complaint} />}
              {v.diagnosis ? <Row k="Diagnosis" v={v.diagnosis} /> : <div style={{ fontSize: 12.5, color: '#8a5a00', marginTop: 4 }}>No diagnosis yet</div>}
              {v.advice && <Row k="Advice" v={v.advice} />}
              <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                <button onClick={() => setEditing(v.id)} style={{ ...btn(), fontSize: 12 }}>Edit visit</button>
                {openTokens[v.id] && (
                  <button onClick={() => finishVisit(v)} disabled={busy} style={{ ...btn(true), fontSize: 12 }}>✓ Finish consultation</button>
                )}
              </div>
            </>
          )}
          {/* Imported register lines carry notes and nothing else. */}
          {v.notes && <Row k="Notes" v={v.notes} />}

          <Examination visitId={v.id} practitionerId={practitionerId} doctorId={v.practitioner_id} />
        </div>
      ))}
    </div>
  )
}

// ── The examination this speciality actually performs ───────────────────────
//
// An eye doctor's finding IS the refraction and a dentist's is a chart of
// thirty-two teeth; neither fits "complaint, diagnosis, advice". 0066 holds the
// fields as data, so this renders whatever the doctor's speciality asks for and
// a new speciality needs no release.
//
// Two layouts, decided by how many sites a field has. A few sites is a table —
// which is how a refraction is written on paper, fields down and eyes across.
// Thirty-two is a chart, laid out in quadrants the way a dentist reads it.

function Examination({ visitId, practitionerId, doctorId }: {
  visitId: string
  /** Who is signed in — recorded as the person who took the findings. */
  practitionerId?: string | null
  /** 0167: the visit's own doctor, whose speciality decides the form. */
  doctorId?: string | null
}) {
  const [open, setOpen] = useState(false)
  const [speciality, setSpeciality] = useState<string | null>(null)
  const [fields, setFields] = useState<SpecialityField[]>([])
  const [saved, setSaved] = useState<Finding[]>([])
  // keyed `${code}::${site ?? ''}`
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const key = (code: string, site?: string | null) => `${code}::${site ?? ''}`

  const load = useCallback(async () => {
    try {
      const rows = await getFindings(visitId)
      setSaved(rows)
      const v: Record<string, string> = {}
      rows.forEach(r => {
        v[key(r.field_code, r.site)] = r.value_text ?? (r.value_num != null ? String(r.value_num) : '')
      })
      setValues(v)
    } catch (e) { setErr((e as Error).message) }
  }, [visitId])
  useEffect(() => { load() }, [load])

  // The speciality comes from the doctor, not the clinic: a hospital has an eye
  // surgeon and a dentist, and the form has to follow whoever is examining.
  // 0167: it follows the VISIT's doctor, so the nurse or optometrist who takes
  // the refraction or the growth measurements before the consultation sees
  // that doctor's form. The signed-in doctor is the fallback for a visit with
  // no doctor on it, and a doctor with no speciality set gets the general form.
  const formDoctor = doctorId ?? practitionerId ?? null
  useEffect(() => {
    if (!formDoctor) return
    let off = false
    getPractitionerSpeciality(formDoctor)
      .then(sp => { if (!off) setSpeciality(sp || (doctorId || practitionerId ? 'GEN' : null)) })
      .catch(() => { /* no speciality, no form — the general case */ })
    return () => { off = true }
  }, [formDoctor, doctorId, practitionerId])

  useEffect(() => {
    if (!speciality) return
    getSpecialityFields(speciality).then(setFields).catch(() => setFields([]))
  }, [speciality])

  const save = async () => {
    if (!speciality) return
    setBusy(true); setErr('')
    try {
      const payload = fields.flatMap(f => (f.sites ?? [null]).map(site => {
        const raw = (values[key(f.code, site)] ?? '').trim()
        return {
          code: f.code,
          site,
          num: f.kind === 'number' && raw ? raw : null,
          text: f.kind === 'number' ? null : (raw || null),
        }
      }))
      await saveFindings(visitId, speciality, payload, practitionerId)
      await load(); setOpen(false)
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  // Nothing defined for this speciality yet, and nothing recorded. Say nothing
  // rather than showing an empty box on every visit of every general clinic.
  if (!fields.length && !saved.length) return null

  const sections = Array.from(new Set(fields.map(f => f.section ?? 'Examination')))
  const cell: React.CSSProperties = { ...input, padding: '7px 9px', fontSize: 13 }

  const control = (f: SpecialityField, site: string | null) => {
    const k = key(f.code, site)
    const set = (val: string) => setValues(v => ({ ...v, [k]: val }))
    if (f.kind === 'select') {
      return (
        <select style={cell} value={values[k] ?? ''} onChange={e => set(e.target.value)}>
          <option value="">—</option>
          {(f.options ?? []).map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      )
    }
    return (
      <input style={cell} value={values[k] ?? ''}
        inputMode={f.kind === 'number' ? 'decimal' : 'text'}
        placeholder={f.unit ?? ''} onChange={e => set(e.target.value)} />
    )
  }

  return (
    <div style={{ marginTop: 10, borderTop: `1px solid ${BIZ.border}`, paddingTop: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
        <div style={label}>Examination{speciality ? ` · ${SPECIALITIES.find(sp => sp.id === speciality)?.en ?? speciality}` : ''}</div>
        {fields.length > 0 && (
          <button style={{ ...btn(), fontSize: 12 }} onClick={() => setOpen(o => !o)}>
            {open ? 'Close' : saved.length ? 'Edit' : 'Record'}
          </button>
        )}
      </div>

      {/* What was found, read-only, so it reads as part of the visit. */}
      {!open && saved.length > 0 && (
        <div style={{ fontSize: 13, color: BIZ.ink, marginTop: 6, display: 'grid', gap: 3 }}>
          {sections.map(sec => {
            const rows = saved.filter(r => (r.section ?? 'Examination') === sec)
            if (!rows.length) return null
            return (
              <div key={sec}>
                <span style={{ color: BIZ.mutedWarm, fontSize: 12 }}>{sec}: </span>
                {rows.map((r, i) => (
                  <span key={i}>
                    {i > 0 && ' · '}
                    {r.label ?? r.field_code}{r.site ? ` ${r.site}` : ''}{' '}
                    <strong>{r.value_text ?? r.value_num}{r.unit ? ` ${r.unit}` : ''}</strong>
                  </span>
                ))}
              </div>
            )
          })}
        </div>
      )}

      {open && (
        <div style={{ marginTop: 10, display: 'grid', gap: 14 }}>
          {sections.map(sec => {
            const inSec = fields.filter(f => (f.section ?? 'Examination') === sec)
            return (
              <div key={sec}>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: BIZ.ink, marginBottom: 6 }}>{sec}</div>

                {inSec.map(f => {
                  const sites = f.sites ?? []

                  // A chart. Quadrants, because that is how a dentist reads a
                  // mouth — not one long list of thirty-two boxes.
                  if (sites.length > 4) {
                    const quads = [sites.slice(0, 8), sites.slice(8, 16), sites.slice(16, 24), sites.slice(24, 32)]
                    return (
                      <div key={f.code} style={{ marginBottom: 8 }}>
                        {f.help && <div style={{ fontSize: 11.5, color: BIZ.mutedWarm, marginBottom: 5 }}>{f.help}</div>}
                        <div style={{ display: 'grid', gap: 6 }}>
                          {quads.map((q, qi) => (
                            <div key={qi} style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                              {q.map(site => (
                                <div key={site} style={{ width: 74 }}>
                                  <div style={{ fontSize: 10.5, color: BIZ.mutedWarm, textAlign: 'center' }}>{site}</div>
                                  {control(f, site)}
                                </div>
                              ))}
                            </div>
                          ))}
                        </div>
                      </div>
                    )
                  }

                  // A pair, or a scalar. Fields down, sites across — a refraction
                  // written the way it is written on paper.
                  return (
                    <div key={f.code} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 7, flexWrap: 'wrap' }}>
                      <div style={{ flex: '1 1 150px', minWidth: 120 }}>
                        <div style={label}>{f.label}{f.unit ? ` (${f.unit})` : ''}</div>
                        {f.help && <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>{f.help}</div>}
                      </div>
                      {(sites.length ? sites : [null]).map(site => (
                        <div key={site ?? 'one'} style={{ width: sites.length ? 120 : 200 }}>
                          {site && <div style={{ fontSize: 11, color: BIZ.mutedWarm }}>{site === 'R' ? 'Right' : site === 'L' ? 'Left' : site}</div>}
                          {control(f, site)}
                        </div>
                      ))}
                    </div>
                  )
                })}
              </div>
            )
          })}

          {err && <div style={{ fontSize: 12.5, color: '#8a2b2b' }}>{err}</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={btn(true)} disabled={busy} onClick={save}>
              {busy ? 'Saving…' : 'Save examination'}
            </button>
            <button style={btn()} onClick={() => { setOpen(false); load() }}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <div style={{ marginTop: 8 }}>
    <div style={label}>{k}</div>
    <div style={{ fontSize: 13.5, color: BIZ.ink, whiteSpace: 'pre-wrap' }}>{v}</div>
  </div>
)

// ── Allergies, conditions, medicines ────────────────────────────────────────

function ClinicalPane({ memberId, businessId, allergies, conditions, meds, onChange }: {
  memberId: string
  businessId: string
  allergies: Allergy[]
  conditions: Condition[]
  meds: Medication[]
  onChange: () => void
}) {
  const [allergy, setAllergy] = useState({ substance: '', reaction: '', severity: '' })
  const [cond, setCond] = useState('')
  const [condNote, setCondNote] = useState('')
  const [med, setMed] = useState({ drug_name: '', strength: '', dosage: '', duration: '' })
  const [err, setErr] = useState('')

  const guard = async (fn: () => Promise<void>) => {
    try { await fn(); setErr(''); onChange() } catch (e) { setErr((e as Error).message) }
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {err && <div style={{ ...card, color: '#8a2b2b', fontSize: 13 }}>{err}</div>}

      <div style={card}>
        <div style={{ ...label, marginBottom: 9 }}>Allergies</div>
        {allergies.filter(a => a.is_active).map(a => (
          <div key={a.id} style={{ fontSize: 13.5, color: BIZ.ink, marginBottom: 4 }}>
            <strong>{a.substance}</strong>
            {a.reaction && ` — ${a.reaction}`}
            {a.severity && <span style={{ color: '#b3261e', fontWeight: 700 }}> ({a.severity})</span>}
          </div>
        ))}
        {allergies.filter(a => a.is_active).length === 0 && (
          <div style={{ fontSize: 13, color: BIZ.muted }}>
            None recorded. That is not the same as none — ask.
          </div>
        )}
        <div style={{ display: 'flex', gap: 7, marginTop: 11, flexWrap: 'wrap' }}>
          <input style={{ ...input, flex: '1 1 140px' }} placeholder="Substance"
            value={allergy.substance} onChange={e => setAllergy({ ...allergy, substance: e.target.value })} />
          <input style={{ ...input, flex: '1 1 140px' }} placeholder="Reaction"
            value={allergy.reaction} onChange={e => setAllergy({ ...allergy, reaction: e.target.value })} />
          <select style={{ ...input, flex: '0 1 130px' }} value={allergy.severity}
            onChange={e => setAllergy({ ...allergy, severity: e.target.value })}>
            <option value="">Severity…</option>
            <option value="mild">mild</option>
            <option value="moderate">moderate</option>
            <option value="severe">severe</option>
          </select>
          <button style={btn(true)} disabled={!allergy.substance.trim()}
            onClick={() => guard(async () => {
              await addAllergy(memberId, businessId, allergy)
              setAllergy({ substance: '', reaction: '', severity: '' })
            })}>Add</button>
        </div>
      </div>

      <div style={card}>
        <div style={{ ...label, marginBottom: 4 }}>Medical history</div>
        <div style={{ fontSize: 12.5, color: BIZ.muted, marginBottom: 9 }}>Long-term illnesses and past procedures — blood pressure, diabetes, a heart stent, an operation. Shown on top of the record at every visit.</div>
        {conditions.filter(c => c.status === 'active').map(c => (
          <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13.5, color: BIZ.ink, marginBottom: 5, alignItems: 'center' }}>
            <span><strong>{c.condition}</strong>{c.notes ? <span style={{ color: BIZ.muted }}> · {c.notes}</span> : null}</span>
            <button style={{ ...btn(), fontSize: 11.5, padding: '4px 9px' }} onClick={() => guard(() => resolveCondition(c.id))}>Remove</button>
          </div>
        ))}
        {conditions.filter(c => c.status === 'active').length === 0 && (
          <div style={{ fontSize: 13, color: BIZ.muted }}>None recorded. That is not the same as none — ask.</div>
        )}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 11 }}>
          {HISTORY_SUGGESTIONS.filter(s => !conditions.some(c => c.status === 'active' && c.condition.toLowerCase() === s.toLowerCase())).map(s => (
            <button key={s} type="button" onClick={() => setCond(s)}
              style={{ fontFamily: 'inherit', fontSize: 12, padding: '4px 10px', borderRadius: 999, cursor: 'pointer', border: `1px solid ${cond === s ? BIZ.green : BIZ.inputBorder}`, background: cond === s ? '#f3faf6' : '#fff', color: BIZ.ink }}>{s}</button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 7, marginTop: 9, flexWrap: 'wrap' }}>
          <input style={{ ...input, flex: '2 1 180px' }} placeholder="Illness or procedure — tap one above or type"
            value={cond} onChange={e => setCond(e.target.value)} />
          <input style={{ ...input, flex: '2 1 180px' }} placeholder="Since when / details (optional) — e.g. 10 years, stent 2021"
            value={condNote} onChange={e => setCondNote(e.target.value)} maxLength={200} />
          <button style={btn(true)} disabled={!cond.trim()}
            onClick={() => guard(async () => {
              await addCondition(memberId, businessId, { condition: cond.trim(), notes: condNote.trim() || undefined })
              setCond(''); setCondNote('')
            })}>Add</button>
        </div>
      </div>

      <div style={card}>
        <div style={{ ...label, marginBottom: 9 }}>Current medicines</div>
        {meds.filter(m => m.is_current).map(m => (
          <div key={m.id} style={{
            display: 'flex', justifyContent: 'space-between', gap: 10,
            fontSize: 13.5, color: BIZ.ink, marginBottom: 5, alignItems: 'center',
          }}>
            <span>
              <strong>{m.drug_name}</strong>
              {m.strength && ` ${m.strength}`}
              {m.dosage && ` · ${m.dosage}`}
              {m.duration && ` · ${m.duration}`}
            </span>
            <button style={{ ...btn(), fontSize: 11.5, padding: '4px 9px' }}
              onClick={() => guard(() => stopMedication(m.id))}>Stop</button>
          </div>
        ))}
        {meds.filter(m => m.is_current).length === 0 && (
          <div style={{ fontSize: 13, color: BIZ.muted }}>Nothing recorded as current.</div>
        )}
        <div style={{ display: 'flex', gap: 7, marginTop: 11, flexWrap: 'wrap' }}>
          <input style={{ ...input, flex: '1 1 150px' }} placeholder="Medicine"
            value={med.drug_name} onChange={e => setMed({ ...med, drug_name: e.target.value })} />
          <input style={{ ...input, flex: '0 1 100px' }} placeholder="500 mg"
            value={med.strength} onChange={e => setMed({ ...med, strength: e.target.value })} />
          <input style={{ ...input, flex: '0 1 100px' }} placeholder="1-0-1"
            value={med.dosage} onChange={e => setMed({ ...med, dosage: e.target.value })} />
          <input style={{ ...input, flex: '0 1 100px' }} placeholder="5 days"
            value={med.duration} onChange={e => setMed({ ...med, duration: e.target.value })} />
          <button style={btn(true)} disabled={!med.drug_name.trim()}
            onClick={() => guard(async () => {
              await addMedication(memberId, businessId, med)
              setMed({ drug_name: '', strength: '', dosage: '', duration: '' })
            })}>Add</button>
        </div>
      </div>
    </div>
  )
}

// ── Vitals ──────────────────────────────────────────────────────────────────

function VitalsPane({ memberId, businessId, vitals, onChange }: {
  memberId: string
  businessId: string
  vitals: Vital[]
  onChange: () => void
}) {
  const [v, setV] = useState<Record<string, string>>({})
  // 0182: who took each reading (stamped by the database).
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => { staffNames(businessId).then(setNames).catch(() => setNames({})) }, [businessId])
  const [err, setErr] = useState('')

  const num = (k: string) => (v[k] ?? '').trim() === '' ? null : Number(v[k])

  const save = async () => {
    try {
      await addVital(memberId, businessId, {
        bp_systolic: num('bp_systolic'), bp_diastolic: num('bp_diastolic'),
        pulse: num('pulse'), temperature_c: num('temperature_c'),
        weight_kg: num('weight_kg'), spo2: num('spo2'),
        blood_sugar_mg_dl: num('blood_sugar_mg_dl'),
      } as Partial<Vital>)
      setV({}); setErr(''); onChange()
    } catch (e) { setErr((e as Error).message) }
  }

  const fields: [string, string, string][] = [
    ['bp_systolic', 'BP systolic', '120'],
    ['bp_diastolic', 'BP diastolic', '80'],
    ['pulse', 'Pulse', '72'],
    ['spo2', 'SpO₂ %', '98'],
    ['temperature_c', 'Temp °C', '37'],
    ['weight_kg', 'Weight kg', '68'],
    ['blood_sugar_mg_dl', 'Sugar mg/dL', '110'],
  ]

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={card}>
        <div style={{ ...label, marginBottom: 9 }}>Record today's readings</div>
        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
          {fields.map(([k, lbl, ph]) => (
            <div key={k} style={{ flex: '0 1 108px' }}>
              <div style={{ ...label, fontSize: 10 }}>{lbl}</div>
              <input style={input} inputMode="decimal" placeholder={ph}
                value={v[k] ?? ''} onChange={e => setV({ ...v, [k]: e.target.value })} />
            </div>
          ))}
        </div>
        {err && <div style={{ fontSize: 12.5, color: '#8a2b2b', marginTop: 8 }}>{err}</div>}
        <button style={{ ...btn(true), marginTop: 11 }}
          disabled={Object.values(v).every(x => !x?.trim())} onClick={save}>Save readings</button>
      </div>

      {vitals.length === 0 ? (
        <div style={{ ...card, color: BIZ.muted, fontSize: 13.5 }}>
          <Activity className="w-4 h-4" style={{ display: 'inline', marginRight: 6 }} />
          Nothing recorded yet. Readings build a trend, which is the part worth reading.
        </div>
      ) : (
        <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: BIZ.cream }}>
                {['Date', 'BP', 'Pulse', 'SpO₂', 'Temp', 'Weight', 'Sugar', 'By'].map(h => (
                  <th key={h} style={{ textAlign: 'left', padding: '9px 12px', ...label }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {vitals.map(r => (
                <tr key={r.id} style={{ borderTop: `1px solid ${BIZ.border}` }}>
                  <td style={{ padding: '9px 12px' }}>{when(r.recorded_at)}</td>
                  <td style={{ padding: '9px 12px' }}>
                    {r.bp_systolic && r.bp_diastolic ? `${r.bp_systolic}/${r.bp_diastolic}` : '—'}
                  </td>
                  <td style={{ padding: '9px 12px' }}>{r.pulse ?? '—'}</td>
                  <td style={{ padding: '9px 12px' }}>{r.spo2 ?? '—'}</td>
                  <td style={{ padding: '9px 12px' }}>{r.temperature_c ?? '—'}</td>
                  <td style={{ padding: '9px 12px' }}>{r.weight_kg ?? '—'}</td>
                  <td style={{ padding: '9px 12px' }}>{r.blood_sugar_mg_dl ?? '—'}</td>
                  <td style={{ padding: '9px 12px', color: BIZ.muted }}>{(r as Vital & { recorded_by?: string | null }).recorded_by ? (names[(r as Vital & { recorded_by?: string | null }).recorded_by!] ?? 'staff') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ── Inpatient stays ─────────────────────────────────────────────────────────
//
// The chart side of IPD. The bed board lives in its own tab because "where is
// everyone" is a different question from "what happened to this person" — but
// a stay is part of one person's story, so it belongs here beside their visits
// and prescriptions rather than somewhere a doctor has to go looking.

function AdmissionsPane({ stays, memberId, businessId, practitionerId, doctorId, onChange, clinical, prescriber }: {
  stays: Admission[]
  memberId: string
  businessId: string
  practitionerId?: string | null
  /** The signed-in person only if a doctor here — the attending default. */
  doctorId?: string | null
  onChange: () => void
  clinical: boolean
  prescriber: boolean
}) {
  const [admitting, setAdmitting] = useState(false)
  const [free, setFree] = useState<OccupancyRow[]>([])
  const [form, setForm] = useState({ bedId: '', reason: '', diagnosis: '', expected: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [openNotes, setOpenNotes] = useState<string | null>(null)
  const [openBeds, setOpenBeds] = useState<string | null>(null)
  const [openDrugs, setOpenDrugs] = useState<string | null>(null)
  const doctors = useDoctors(businessId)
  // Whose patient this admission is (0121). A doctor admitting defaults to
  // themselves; reception picks. Charges during the stay are credited to them.
  // Only a doctor defaults to themselves (0184): a manager or nurse admitting
  // picks the doctor, or the clinic's only doctor is used.
  const [attending, setAttendingDoc] = useState<string | null>(doctorId ?? null)

  const current = stays.find(s => s.status === 'admitted')

  useEffect(() => {
    if (!admitting) return
    getOccupancy(businessId)
      .then(rows => setFree(rows.filter(r => !r.occupied)))
      .catch(e => setErr((e as Error).message))
  }, [admitting, businessId])

  const admit = async () => {
    const doc = attending ?? (doctors.length === 1 ? doctors[0].practitioner_id : null)
    if (doctors.length > 1 && !doc) { setErr('Choose the attending doctor.'); return }
    setBusy(true); setErr('')
    try {
      await admitPatient({
        patientMemberId: memberId, businessId,
        bedId: form.bedId || null,
        attendingPractitionerId: doc ?? doctorId ?? null,
        reason: form.reason, admittingDiagnosis: form.diagnosis,
        expectedDischarge: form.expected || null,
      })
      setForm({ bedId: '', reason: '', diagnosis: '', expected: '' })
      setAdmitting(false); onChange()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {!current && !admitting && (
        <button onClick={() => setAdmitting(true)} style={{ ...btn(true), justifySelf: 'start' }}>
          <BedDouble className="w-4 h-4" style={{ display: 'inline', marginRight: 5 }} /> Admit
        </button>
      )}

      {admitting && (
        <div style={card}>
          <div style={{ display: 'grid', gap: 10 }}>
            <div><div style={label}>Bed</div>
              <select style={input} value={form.bedId} onChange={e => setForm({ ...form, bedId: e.target.value })}>
                <option value="">No bed yet — admit and assign later</option>
                {free.map(f => (
                  <option key={f.bed_id} value={f.bed_id}>{f.ward_name} / bed {f.bed_label}</option>
                ))}
              </select>
              {free.length === 0 && (
                <div style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 4 }}>
                  No free beds. You can still admit — set the bed from the Beds tab when one opens.
                </div>
              )}
            </div>
            {doctors.length > 1 && (
              <div><div style={label}>Attending doctor</div>
                <DoctorSelect doctors={doctors} value={attending} onChange={setAttendingDoc} allLabel="Choose a doctor…" style={input} /></div>
            )}
            <div><div style={label}>Reason for admission</div>
              <input style={input} value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} /></div>
            <div><div style={label}>Admitting diagnosis</div>
              <input style={input} value={form.diagnosis} onChange={e => setForm({ ...form, diagnosis: e.target.value })} /></div>
            <div><div style={label}>Expected discharge</div>
              <input type="date" style={input} value={form.expected}
                onChange={e => setForm({ ...form, expected: e.target.value })} /></div>
            {err && <div style={{ fontSize: 12.5, color: '#8a2b2b' }}>{err}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={admit} disabled={busy} style={btn(true)}>Admit</button>
              <button onClick={() => setAdmitting(false)} style={btn()}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {err && !admitting && <div style={{ ...card, color: '#8a2b2b', fontSize: 13 }}>{err}</div>}

      {stays.length === 0 && !admitting && (
        <div style={{ ...card, color: BIZ.muted, fontSize: 13.5 }}>
          Never admitted here.
        </div>
      )}

      {stays.map(a => (
        <div key={a.id} style={{
          ...card,
          borderColor: a.status === 'admitted' ? '#bfe3d0' : BIZ.border,
          background: a.status === 'admitted' ? '#f6fbf8' : '#fff',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink }}>
                {a.admission_no}
                <span style={{
                  fontSize: 11, fontWeight: 800, marginLeft: 8, padding: '2px 7px', borderRadius: 999,
                  background: a.status === 'admitted' ? BIZ.chipBg : BIZ.creamAlt,
                  color: a.status === 'admitted' ? BIZ.chipText : BIZ.muted,
                  textTransform: 'uppercase',
                }}>{a.status.replace('_', ' ')}</span>
              </div>
              <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 3 }}>
                {when(a.admitted_at)}
                {a.discharged_at ? ` → ${when(a.discharged_at)}` : ''}
                {` · ${a.days_stayed} day${a.days_stayed === 1 ? '' : 's'}`}
                {a.ward_name && ` · ${a.ward_name} / ${a.bed_label}`}
                {a.attending_name && ` · ${a.attending_name}`}
              </div>
              {/* Move a current admission to another doctor (0121). */}
              {a.status === 'admitted' && doctors.length > 1 && (
                <div style={{ marginTop: 6, display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: BIZ.muted }}>
                  Attending
                  <DoctorSelect doctors={doctors} value={a.attending_practitioner_id} allLabel="Not assigned"
                    style={{ ...input, width: 'auto', padding: '4px 8px', fontSize: 12.5 }}
                    onChange={async doc => {
                      setErr('')
                      try { await setAttending(a.id, doc); onChange() } catch (e) { setErr((e as Error).message) }
                    }} />
                </div>
              )}
            </div>
            {/* Clinical only since 0071. Discharging writes a discharge
                diagnosis and a condition on discharge, which are findings, not
                desk work — the front desk keeps the bed, not the reason. */}
            {clinical && a.status === 'admitted' && (
              <button style={{ ...btn(), fontSize: 12 }} disabled={busy}
                onClick={async () => {
                  const summary = window.prompt('Discharge summary (optional):')
                  if (summary === null) return
                  setBusy(true)
                  try {
                    await dischargePatient(a.id, {
                      dischargeSummary: summary || undefined,
                      practitionerId: practitionerId ?? null,
                    })
                    onChange()
                  } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
                }}>Discharge</button>
            )}
          </div>

          {a.admitting_diagnosis && <Row k="Admitted for" v={a.admitting_diagnosis} />}
          {a.reason && !a.admitting_diagnosis && <Row k="Reason" v={a.reason} />}
          {a.discharge_diagnosis && <Row k="Discharge diagnosis" v={a.discharge_diagnosis} />}
          {a.discharge_summary && <Row k="Discharge summary" v={a.discharge_summary} />}

          {/* 0270: the deposit, what is left of it, and medicines from the pharmacy. */}
          <StayMoney stay={a} memberId={memberId} businessId={businessId} practitionerId={practitionerId} clinical={clinical} />

          <button style={{ ...btn(), fontSize: 12, marginTop: 10 }}
            onClick={() => setOpenNotes(openNotes === a.id ? null : a.id)}>
            {openNotes === a.id ? 'Hide ward notes' : 'Ward notes'}
          </button>
          <button style={{ ...btn(), fontSize: 12, marginTop: 10, marginLeft: 7 }}
            onClick={() => setOpenBeds(openBeds === a.id ? null : a.id)}>
            {openBeds === a.id ? 'Hide bed history' : 'Bed history'}
          </button>
          {/* Same rule as the clinical panes, and for the same reason: RLS denies
              the orders rather than erroring, so reception opening this got a
              chart reading "Nothing prescribed yet" over a patient who is on
              Ceftriaxone. On a drug chart that is the worst possible wrong
              answer — an empty chart is how a missed dose is recorded. Don't
              offer the button to somebody the database will not answer. */}
          {clinical && (
            <button style={{ ...btn(), fontSize: 12, marginTop: 10, marginLeft: 7 }}
              onClick={() => setOpenDrugs(openDrugs === a.id ? null : a.id)}>
              {openDrugs === a.id ? 'Hide drug chart' : 'Drug chart'}
            </button>
          )}

          {openNotes === a.id && (
            <WardNotes admissionId={a.id} businessId={businessId} practitionerId={practitionerId} />
          )}

          {openBeds === a.id && (
            <BedHistory admissionId={a.id} businessId={businessId}
              practitionerId={practitionerId} onChange={onChange} />
          )}

          {clinical && openDrugs === a.id && (
            <DrugChart admissionId={a.id} memberId={memberId} prescriber={prescriber} stay={a}
              practitionerId={practitionerId} closed={a.status !== 'admitted'} />
          )}

          {/* The document they leave with. Only once the stay has ended —
              a summary of an unfinished admission is not one, and the
              database refuses it too.

              Clinical only, to match discharge_summaries, whose read policy has
              always been sehat_caller_is_clinical(). Reception could see the
              list until 0074 solely because discharge_summary_detail ran as its
              owner and skipped that policy; issuing one has been refused since
              0071 either way, so the section was already half-dead for them. */}
          {clinical && a.status !== 'admitted' && (
            <DischargeSummarySection
              admission={a} memberId={memberId} businessId={businessId}
              practitionerId={practitionerId}
            />
          )}
        </div>
      ))}
    </div>
  )
}

// ── The discharge summary ───────────────────────────────────────────────────
//
// A stay usually has exactly one. It can have more, because the only way to fix
// a mistake in an issued summary is to issue a corrected one that supersedes
// it — so the list is newest first and the superseded ones stay visible.
//
// Almost every field is filled by the database from the admission: dates, ward,
// diagnoses, the consultant's registration number. What is asked for here is
// only what the doctor knows and nothing else does.

function DischargeSummarySection({ admission, memberId, businessId, practitionerId }: {
  admission: Admission
  memberId: string
  businessId: string
  practitionerId?: string | null
}) {
  const [list, setList] = useState<DischargeSummary[]>([])
  const [open, setOpen] = useState(false)
  const [scripts, setScripts] = useState<Prescription[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [sentNote, setSentNote] = useState('')
  const [form, setForm] = useState({
    course: '', investigations: '', procedures: '', advice: '',
    diet: '', activity: '', warnings: '', followUpWith: '', prescriptionId: '',
  })

  const load = useCallback(() => {
    getDischargeSummaries(admission.id).then(setList).catch(e => setErr((e as Error).message))
  }, [admission.id])
  useEffect(load, [load])

  // Only fetched when the form opens: the point is to LINK the discharge
  // prescription rather than retype the drugs into a second table.
  useEffect(() => {
    if (!open) return
    getPrescriptions(memberId, businessId)
      .then(rows => setScripts(rows.filter(r => r.status !== 'cancelled')))
      .catch(() => { /* linking is optional — a failure here must not block issuing */ })
  }, [open, memberId, businessId])

  const current = list.find(s => s.status === 'issued')

  const issue = async () => {
    if (!practitionerId) { setErr('Select which doctor is signing this first.'); return }
    setBusy(true); setErr('')
    try {
      await issueDischargeSummary({
        admissionId: admission.id,
        practitionerId,
        courseInHospital: form.course,
        investigations: form.investigations,
        procedures: form.procedures,
        advice: form.advice,
        dietAdvice: form.diet,
        activityAdvice: form.activity,
        warningSigns: form.warnings,
        followUpWith: form.followUpWith,
        prescriptionId: form.prescriptionId || null,
        // Issuing while one is already live means this is a correction.
        supersedes: current?.id ?? null,
      })
      setForm({
        course: '', investigations: '', procedures: '', advice: '',
        diet: '', activity: '', warnings: '', followUpWith: '', prescriptionId: '',
      })
      setOpen(false); load()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={{ marginTop: 11, borderTop: `1px solid ${BIZ.border}`, paddingTop: 11 }}>
      <div style={{ ...label, marginBottom: 7 }}>Discharge summary</div>

      {list.length === 0 && !open && (
        <div style={{ fontSize: 12.5, color: BIZ.muted, marginBottom: 8 }}>
          Not issued yet. The patient has nothing to show the next doctor.
        </div>
      )}

      {list.map(s => (
        <div key={s.id} style={{
          display: 'flex', justifyContent: 'space-between', gap: 10,
          flexWrap: 'wrap', alignItems: 'center',
          padding: '7px 0', borderBottom: `1px solid ${BIZ.border}`,
          opacity: s.status === 'issued' ? 1 : .6,
        }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>
              {s.summary_no}
              {s.status !== 'issued' && (
                <span style={{ fontSize: 11, fontWeight: 700, marginLeft: 7, color: BIZ.mutedWarm }}>
                  {s.status}
                </span>
              )}
            </div>
            <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
              {when(s.issued_at)} · {s.doctor_name}
              {s.prescription_no && ` · medicines on ${s.prescription_no}`}
              {s.sent_at && ' · sent'}
            </div>
          </div>
          {s.status === 'issued' && (
            <div style={{ display: 'flex', gap: 7 }}>
              <a href={`/ds/${s.public_token}`} target="_blank" rel="noreferrer"
                style={{ ...btn(), fontSize: 12, textDecoration: 'none' }}>
                Open
              </a>
              <SendMenu kind="discharge" id={s.id} businessId={businessId} style={{ ...btn(), fontSize: 12 }} disabled={busy}
                onSent={n => { setErr(''); setSentNote(n) }}>
                <Send className="w-3 h-3" style={{ display: 'inline', marginRight: 4 }} />
                {s.sent_at ? 'Resend' : 'Send to patient'}
              </SendMenu>
            </div>
          )}
        </div>
      ))}

      {sentNote && <div style={{ fontSize: 12.5, color: '#1c6b4a', marginTop: 7 }}>{sentNote}</div>}
      {err && <div style={{ fontSize: 12.5, color: '#8a2b2b', marginTop: 7 }}>{err}</div>}

      {!open && (
        <button style={{ ...btn(!current), fontSize: 12, marginTop: 9 }} onClick={() => setOpen(true)}>
          <FileText className="w-3 h-3" style={{ display: 'inline', marginRight: 4 }} />
          {current ? 'Issue a correction' : 'Issue discharge summary'}
        </button>
      )}

      {open && (
        <div style={{ display: 'grid', gap: 9, marginTop: 10 }}>
          {current && (
            <div style={{ fontSize: 12.5, color: '#8a5a00' }}>
              This will replace {current.summary_no}. The old one stays on file and
              stops opening for the patient.
            </div>
          )}

          <div style={{ fontSize: 12, color: BIZ.muted }}>
            The dates, ward, diagnoses and your registration number are filled in
            from the admission — you do not need to retype them.
          </div>

          <div><div style={label}>Course in hospital</div>
            <textarea style={{ ...input, minHeight: 66 }} value={form.course}
              placeholder="What happened between admission and discharge — the part the next doctor reads first."
              onChange={e => setForm({ ...form, course: e.target.value })} /></div>

          <div><div style={label}>Investigations</div>
            <textarea style={{ ...input, minHeight: 48 }} value={form.investigations}
              placeholder="Key results. Blood counts, imaging, cultures."
              onChange={e => setForm({ ...form, investigations: e.target.value })} /></div>

          <div><div style={label}>Procedures</div>
            <input style={input} value={form.procedures}
              onChange={e => setForm({ ...form, procedures: e.target.value })} /></div>

          <div><div style={label}>Medicines to continue at home</div>
            <select style={input} value={form.prescriptionId}
              onChange={e => setForm({ ...form, prescriptionId: e.target.value })}>
              <option value="">No discharge medication</option>
              {scripts.map(p => (
                <option key={p.id} value={p.id}>
                  {p.prescription_no} — {when(p.issued_at)}
                </option>
              ))}
            </select>
            <div style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 4 }}>
              Linked to a prescription rather than retyped, so the two can never
              disagree. Issue it from the Prescriptions tab first if it is not here.
            </div>
          </div>

          <div><div style={label}>Advice</div>
            <textarea style={{ ...input, minHeight: 48 }} value={form.advice}
              onChange={e => setForm({ ...form, advice: e.target.value })} /></div>

          <div><div style={label}>Diet</div>
            <input style={input} value={form.diet}
              onChange={e => setForm({ ...form, diet: e.target.value })} /></div>

          <div><div style={label}>Activity and rest</div>
            <input style={input} value={form.activity}
              onChange={e => setForm({ ...form, activity: e.target.value })} /></div>

          <div><div style={label}>Come back immediately if</div>
            <textarea style={{ ...input, minHeight: 48 }} value={form.warnings}
              placeholder="Fever above 101, bleeding, breathlessness — what would mean coming back before the follow-up date."
              onChange={e => setForm({ ...form, warnings: e.target.value })} />
            <div style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 4 }}>
              Printed in red on the patient's copy. This is the part that decides
              whether they come back here or end up in a casualty ward.
            </div>
          </div>

          <div><div style={label}>Follow up with</div>
            <input style={input} value={form.followUpWith}
              placeholder="Dr Sharma, OPD, Tuesday morning"
              onChange={e => setForm({ ...form, followUpWith: e.target.value })} /></div>

          <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>
            Once issued it cannot be edited — a mistake is fixed by issuing a
            correction, because the patient may already be holding a printed copy.
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={issue} disabled={busy} style={btn(true)}>
              {busy ? 'Issuing…' : 'Issue'}
            </button>
            <button onClick={() => { setOpen(false); setErr('') }} style={btn()}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

// ── The drug chart ──────────────────────────────────────────────────────────
//
// A grid, because that is what a paper chart is: drugs down the left, times
// across, one cell per dose. A ward reads it at a glance and that glance is the
// whole point — a list of events would not be.
//
// Prescribed and administered are separate facts (0067) and the gap between
// them is the record: an empty cell in the past is a MISSED dose, not an
// absence of data, and it is coloured accordingly.
//
// A doctor orders. A nurse gives. The buttons follow the same split the
// database enforces, so a nurse simply does not see "Order a drug" rather than
// seeing it and being refused.

const DOSE_COLOUR: Record<string, { bg: string; fg: string; label: string }> = {
  given:             { bg: '#e8f6ee', fg: '#1c6b4a', label: '✓' },
  due:               { bg: '#fff8e8', fg: '#8a5a00', label: '·' },
  missed:            { bg: '#fdf1f1', fg: '#8a2b2b', label: '!' },
  refused:           { bg: '#f3eefb', fg: '#5b21b6', label: 'R' },
  withheld:          { bg: '#f1f3f5', fg: '#495057', label: 'W' },
  omitted:           { bg: '#f1f3f5', fg: '#495057', label: 'O' },
  self_administered: { bg: '#e8f6ee', fg: '#1c6b4a', label: 'S' },
}

const FREQUENCIES: [string, string][] = [
  ['OD', 'Once a day'], ['BD', 'Twice a day'], ['TDS', 'Three times a day'],
  ['QID', 'Four times a day'], ['HS', 'At night'], ['Q6H', 'Every 6 hours'],
  ['Q8H', 'Every 8 hours'], ['SOS', 'As required (SOS)'], ['STAT', 'Once, now (STAT)'],
]
const ROUTES = ['oral','iv','im','sc','sl','ng','pr','pv','topical','inhaled','eye','ear']

function DrugChart({ admissionId, memberId, practitionerId, closed, prescriber, stay }: {
  admissionId: string
  memberId: string
  /** 0284: the stay, for sending the medicine to the pharmacy or printing a slip. */
  stay: Admission
  practitionerId?: string | null
  closed: boolean
  prescriber: boolean
}) {
  const [orders, setOrders] = useState<MedicationOrder[]>([])
  const [doses, setDoses] = useState<DueDose[]>([])
  const [ordering, setOrdering] = useState(false)
  const [form, setForm] = useState({ drug: '', dose: '', freq: 'BD', route: 'oral', prn: false, indication: '', instructions: '' })
  // 0284: where the medicine comes from — our pharmacy (sent now), the
  // attendant (a printed slip), or what the ward already holds.
  const [supply, setSupply] = useState<{ how: 'pharmacy' | 'slip' | 'ward'; qty: string }>({ how: 'ward', qty: '' })
  const [pharmacyOn, setPharmacyOn] = useState(false)
  useEffect(() => {
    supabase.from('businesses').select('pharmacy_module').eq('id', stay.business_id).maybeSingle()
      .then(({ data }) => { const on = !!(data as { pharmacy_module?: boolean } | null)?.pharmacy_module; setPharmacyOn(on); setSupply(x => ({ ...x, how: on ? 'pharmacy' : 'slip' })) })
  }, [stay.business_id])
  const [warn, setWarn] = useState<{ substance: string; severity: string | null; reaction: string | null }[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    try {
      const [o, d] = await Promise.all([getMedicationOrders(admissionId), getDueDoses(admissionId)])
      setOrders(o); setDoses(d)
    } catch (e) { setErr((e as Error).message) }
  }, [admissionId])
  useEffect(() => { load() }, [load])

  // Checked as they type the name, not on submit: a warning that arrives after
  // the decision is a warning that arrived too late.
  useEffect(() => {
    const drug = form.drug.trim()
    if (drug.length < 3) { setWarn([]); return }
    let off = false
    const t = setTimeout(() => {
      checkAllergy(memberId, drug).then(w => { if (!off) setWarn(w) })
    }, 350)
    return () => { off = true; clearTimeout(t) }
  }, [form.drug, memberId])

  const active = orders.filter(o => o.status === 'active')
  const scheduled = active.filter(o => !o.prn && o.times?.length)
  const asRequired = active.filter(o => o.prn || o.frequency_code === 'SOS' || o.frequency_code === 'STAT')

  // Columns are the distinct due times in the window, oldest first.
  const columns = Array.from(new Set(doses.map(d => d.due_at))).sort()
  const cellFor = (orderId: string, at: string) =>
    doses.find(d => d.order_id === orderId && d.due_at === at)

  const timeLabel = (iso: string) => new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  })

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr('')
    try { await fn(); await load() } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const give = (d: DueDose) => act(async () => {
    await recordDose({ orderId: d.order_id, status: 'given', dueAt: d.due_at, givenBy: practitionerId })
  })
  const notGiven = (d: DueDose) => act(async () => {
    const why = window.prompt('Not given — why? (refused, withheld, patient in theatre…)')
    if (!why?.trim()) return
    await recordDose({ orderId: d.order_id, status: 'withheld', dueAt: d.due_at, reason: why.trim(), givenBy: practitionerId })
  })

  const submit = () => act(async () => {
    const orderId = await orderMedication(admissionId, {
      drugName: form.drug.trim(),
      doseText: form.dose.trim(),
      frequencyCode: form.freq,
      route: form.route,
      prn: form.prn || form.freq === 'SOS',
      prnIndication: form.indication,
      instructions: form.instructions,
      // What makes the warning meaningful: the record shows the prescriber saw
      // it and decided, rather than never having been told.
      allergyOverride: warn.length
        ? `prescribed despite ${warn.map(w => w.substance).join(', ')}` : null,
    }, practitionerId)
    const item = { name: form.drug.trim(), qty: supply.qty.trim(), how: `${form.dose.trim()} ${form.freq}`.trim() }
    if (supply.how === 'pharmacy') await requestFromPharmacy(admissionId, [{ name: item.name, qty: item.qty, order_id: orderId }])
    if (supply.how === 'slip') printMedicineSlip(stay, [item])
    setSupply(x => ({ ...x, qty: '' }))
    setForm({ drug: '', dose: '', freq: 'BD', route: 'oral', prn: false, indication: '', instructions: '' })
    setWarn([]); setOrdering(false)
  })

  return (
    <div style={{ marginTop: 11, borderTop: `1px solid ${BIZ.border}`, paddingTop: 11 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={label}>Drug chart</div>
        {/* The split the comment above describes, now actually applied: a nurse
            reads the chart and gives the dose, a prescriber orders. */}
        {prescriber && !closed && !ordering && (
          <button style={{ ...btn(true), fontSize: 12 }} onClick={() => setOrdering(true)}>
            <Plus className="w-3 h-3" style={{ display: 'inline', marginRight: 4 }} /> Order a drug
          </button>
        )}
      </div>

      {closed && (
        <div style={{ fontSize: 12.5, color: BIZ.mutedWarm, marginTop: 6 }}>
          This stay has ended — the chart is kept as it was.
        </div>
      )}

      {ordering && (
        <div style={{ display: 'grid', gap: 9, marginTop: 10, padding: 12, borderRadius: 12, background: '#fdfcfa', border: `1px solid ${BIZ.border}` }}>
          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
            <input style={{ ...input, flex: '2 1 180px' }} placeholder="Drug name" autoFocus
              value={form.drug} onChange={e => setForm({ ...form, drug: e.target.value })} />
            <input style={{ ...input, flex: '1 1 110px' }} placeholder="Dose — 1 tab, 500 mg"
              value={form.dose} onChange={e => setForm({ ...form, dose: e.target.value })} />
          </div>

          {/* Loud on purpose. It does not stop the order — the decision is the
              prescriber's — but it must not be missable. */}
          {warn.length > 0 && (
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#fdf1f1', border: '2px solid #e88', color: '#8a2b2b' }}>
              <strong style={{ fontSize: 13 }}>⚠ Allergy recorded for this patient</strong>
              {warn.map((w, i) => (
                <div key={i} style={{ fontSize: 12.5, marginTop: 3 }}>
                  {w.substance}{w.severity ? ` · ${w.severity}` : ''}{w.reaction ? ` · ${w.reaction}` : ''}
                </div>
              ))}
              <div style={{ fontSize: 12, marginTop: 5 }}>
                You can still prescribe it. The order will record that you were shown this.
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
            <select style={{ ...input, flex: '1 1 150px' }} value={form.freq}
              onChange={e => setForm({ ...form, freq: e.target.value })}>
              {FREQUENCIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select style={{ ...input, flex: '0 1 110px' }} value={form.route}
              onChange={e => setForm({ ...form, route: e.target.value })}>
              {ROUTES.map(r => <option key={r} value={r}>{r.toUpperCase()}</option>)}
            </select>
          </div>

          {(form.prn || form.freq === 'SOS') && (
            <input style={input} placeholder="When should it be given? e.g. for fever above 101"
              value={form.indication} onChange={e => setForm({ ...form, indication: e.target.value })} />
          )}
          <input style={input} placeholder="Instructions (optional) — after food, with water…"
            value={form.instructions} onChange={e => setForm({ ...form, instructions: e.target.value })} />

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 12.5 }}>
            <span style={{ fontWeight: 700, color: BIZ.muted }}>Medicine from</span>
            {pharmacyOn && <label><input type="radio" checked={supply.how === 'pharmacy'} onChange={() => setSupply({ ...supply, how: 'pharmacy' })} /> Send to our pharmacy</label>}
            <label><input type="radio" checked={supply.how === 'slip'} onChange={() => setSupply({ ...supply, how: 'slip' })} /> Print slip for attendant</label>
            <label><input type="radio" checked={supply.how === 'ward'} onChange={() => setSupply({ ...supply, how: 'ward' })} /> Ward already has it</label>
            {supply.how !== 'ward' && (
              <input style={{ ...input, width: 90 }} inputMode="numeric" placeholder="Qty" value={supply.qty}
                onChange={e => setSupply({ ...supply, qty: e.target.value })} />
            )}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button style={btn(true)} disabled={busy || !form.drug.trim() || !form.dose.trim()
              || ((form.prn || form.freq === 'SOS') && !form.indication.trim())
              || (supply.how === 'pharmacy' && !supply.qty.trim())}
              onClick={submit}>{busy ? 'Ordering…' : supply.how === 'pharmacy' ? 'Order & send to pharmacy' : supply.how === 'slip' ? 'Order & print slip' : 'Order'}</button>
            <button style={btn()} onClick={() => { setOrdering(false); setWarn([]); setErr('') }}>Cancel</button>
          </div>
        </div>
      )}

      {err && <div style={{ fontSize: 12.5, color: '#8a2b2b', marginTop: 8 }}>{err}</div>}

      {scheduled.length === 0 && asRequired.length === 0 && (
        <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 8 }}>Nothing prescribed yet.</div>
      )}

      {/* The grid. Horizontally scrollable rather than wrapped: a chart that
          reflows is a chart you cannot read across. */}
      {scheduled.length > 0 && (
        <div style={{ marginTop: 10, overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '5px 10px 5px 0', position: 'sticky', left: 0, background: '#fff', minWidth: 170 }}>
                  <span style={label}>Drug</span>
                </th>
                {columns.map(at => (
                  <th key={at} style={{ padding: '5px 4px', fontSize: 10.5, color: BIZ.mutedWarm, fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {timeLabel(at)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {scheduled.map(o => (
                <tr key={o.id} style={{ borderTop: `1px solid ${BIZ.border}` }}>
                  <td style={{ padding: '7px 10px 7px 0', position: 'sticky', left: 0, background: '#fff' }}>
                    <div style={{ fontWeight: 700, color: BIZ.ink }}>
                      {o.drug_name}{o.strength ? ` ${o.strength}` : ''}
                    </div>
                    <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
                      {o.dose_text} · {o.route.toUpperCase()} · {o.frequency_code}
                      {o.allergy_override && <span style={{ color: '#8a2b2b' }}> · ⚠ allergy noted</span>}
                    </div>
                    {/* sehat_stop_medication refuses anyone who cannot prescribe
                        — stopping a drug is a prescribing decision. Same rule as
                        the order button: don't offer what the database refuses. */}
                    {prescriber && !closed && (
                      <button style={{ ...btn(), fontSize: 11, padding: '3px 8px', marginTop: 3 }} disabled={busy}
                        onClick={() => act(async () => {
                          const why = window.prompt(`Stop ${o.drug_name}? Why?`)
                          if (!why?.trim()) return
                          await stopDrugOrder(o.id, why.trim(), practitionerId)
                        })}>Stop</button>
                    )}
                  </td>
                  {columns.map(at => {
                    const d = cellFor(o.id, at)
                    if (!d) return <td key={at} style={{ padding: 3 }} />
                    const c = DOSE_COLOUR[d.slot_status] ?? DOSE_COLOUR.due
                    const actionable = !closed && (d.slot_status === 'due' || d.slot_status === 'missed')
                    return (
                      <td key={at} style={{ padding: 3, textAlign: 'center' }}>
                        <div title={d.reason ?? d.slot_status} style={{
                          background: c.bg, color: c.fg, borderRadius: 8, padding: '5px 4px',
                          fontWeight: 800, minWidth: 42,
                        }}>
                          {c.label}
                          {actionable && (
                            <div style={{ display: 'flex', gap: 2, marginTop: 3, justifyContent: 'center' }}>
                              <button title="Given" disabled={busy} onClick={() => give(d)}
                                style={{ border: 'none', borderRadius: 5, cursor: 'pointer', fontSize: 10, padding: '1px 5px', background: '#1c6b4a', color: '#fff' }}>✓</button>
                              <button title="Not given" disabled={busy} onClick={() => notGiven(d)}
                                style={{ border: 'none', borderRadius: 5, cursor: 'pointer', fontSize: 10, padding: '1px 5px', background: '#c99', color: '#fff' }}>✕</button>
                            </div>
                          )}
                        </div>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* As-required and one-off drugs have no slots to sit in — they answer to
          an indication, not a clock. */}
      {asRequired.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ ...label, marginBottom: 5 }}>As required / one-off</div>
          {asRequired.map(o => (
            <div key={o.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center',
              padding: '7px 0', borderTop: `1px solid ${BIZ.border}`, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>
                  {o.drug_name}{o.strength ? ` ${o.strength}` : ''} · {o.dose_text}
                </div>
                <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
                  {o.route.toUpperCase()} · {o.frequency_code}
                  {o.prn_indication ? ` · ${o.prn_indication}` : ''}
                  {o.max_per_day ? ` · max ${o.max_per_day}/day` : ''}
                </div>
              </div>
              {!closed && (
                <button style={{ ...btn(true), fontSize: 12 }} disabled={busy}
                  onClick={() => act(() => recordDose({ orderId: o.id, status: 'given', givenBy: practitionerId }))}>
                  Give now
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {orders.some(o => o.status === 'stopped') && (
        <div style={{ marginTop: 12, fontSize: 12, color: BIZ.mutedWarm }}>
          <div style={{ ...label, marginBottom: 4 }}>Stopped</div>
          {orders.filter(o => o.status === 'stopped').map(o => (
            <div key={o.id} style={{ textDecoration: 'line-through' }}>
              {o.drug_name} {o.dose_text} · {o.frequency_code}
              {o.stop_reason && <span style={{ textDecoration: 'none' }}> — {o.stop_reason}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Which beds, and when ────────────────────────────────────────────────────
//
// A stay is a series of periods, one per bed occupied, and the bill multiplies
// each by its own nightly rate. So this is not a log — it is the arithmetic,
// and a period recorded wrongly is money charged wrongly.
//
// Corrections go through 0062's functions rather than an edit, because the
// table is SELECT-only on purpose: an unvalidated UPDATE here could put a
// patient in two beds at once, or start a stay before they were admitted, and
// either would bill them for it. The functions check, then re-post the charges.
//
// Everything locks once the charges are on an issued bill. That is deliberate
// and it is the same rule the rest of billing follows: a document that has been
// handed to a patient or an insurer is changed by cancelling it, not by editing
// what it was built from.

function BedHistory({ admissionId, businessId, practitionerId, onChange }: {
  admissionId: string
  businessId: string
  practitionerId?: string | null
  onChange: () => void
}) {
  const [stays, setStays] = useState<BedStay[]>([])
  const [beds, setBeds] = useState<OccupancyRow[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [form, setForm] = useState({ from: '', to: '', bedId: '', reason: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(() => {
    getBedHistory(admissionId).then(setStays).catch(e => setErr((e as Error).message))
  }, [admissionId])
  useEffect(load, [load])
  useEffect(() => {
    if (!editing) return
    getOccupancy(businessId).then(rows => setBeds(rows.filter(r => !r.occupied))).catch(() => setBeds([]))
  }, [editing, businessId])

  // datetime-local wants 'YYYY-MM-DDTHH:mm' in local time; a timestamptz from
  // the database is UTC with an offset, and slicing it would shift by 5h30.
  const forInput = (iso: string | null) => {
    if (!iso) return ''
    const d = new Date(iso)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  const billed = stays.find(s => s.billed_on)?.billed_on ?? null

  const openEdit = (s: BedStay) => {
    setEditing(s.id); setErr('')
    setForm({ from: forInput(s.from_at), to: forInput(s.to_at), bedId: '', reason: '' })
  }

  const save = async (s: BedStay) => {
    setBusy(true); setErr('')
    try {
      await correctBedStay(s.id, form.reason.trim(), {
        // Only send what changed. The function treats null as "leave it", and
        // restating an unchanged value is how you alter it by accident.
        fromAt: form.from && form.from !== forInput(s.from_at) ? new Date(form.from).toISOString() : null,
        toAt: form.to && form.to !== forInput(s.to_at) ? new Date(form.to).toISOString() : null,
        bedId: form.bedId || null,
      }, practitionerId)
      setEditing(null); load(); onChange()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={{ marginTop: 11, borderTop: `1px solid ${BIZ.border}`, paddingTop: 11 }}>
      <div style={{ ...label, marginBottom: 7 }}>Bed history</div>

      {billed && (
        <div style={{ fontSize: 12.5, color: '#8a5a00', marginBottom: 9 }}>
          These charges are on bill <strong>{billed}</strong>, so the record is locked.
          Cancel that bill to correct it.
        </div>
      )}

      {stays.length === 0 && (
        <div style={{ fontSize: 12.5, color: BIZ.muted }}>No bed recorded for this stay.</div>
      )}

      {stays.map((s, i) => (
        <div key={s.id} style={{ padding: '8px 0', borderBottom: `1px solid ${BIZ.border}` }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>
                {[s.ward_name, s.bed_label && `bed ${s.bed_label}`].filter(Boolean).join(' / ') || 'Bed'}
                {s.current && (
                  <span style={{ fontSize: 11, fontWeight: 700, marginLeft: 7, color: BIZ.green }}>current</span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
                {when(s.from_at)} → {s.to_at ? when(s.to_at) : 'now'}
                {' · '}{s.days} day{s.days === 1 ? '' : 's'}
                {s.daily_charge_snapshot != null && ` × ${moneyExact(s.daily_charge_snapshot)}`}
                {s.corrected_at && ' · corrected'}
              </div>
              {s.correction_reason && (
                <div style={{ fontSize: 11.5, color: BIZ.muted, marginTop: 2 }}>
                  {s.correction_reason}
                </div>
              )}
            </div>
            {!billed && editing !== s.id && (
              <div style={{ display: 'flex', gap: 6 }}>
                <button style={{ ...btn(), fontSize: 12 }} onClick={() => openEdit(s)}>Correct</button>
                {/* Only a move can be undone. The first period is the admission
                    itself — undoing that is a discharge, not a correction. */}
                {i > 0 && (
                  <button style={{ ...btn(), fontSize: 12 }} disabled={busy}
                    onClick={async () => {
                      const why = window.prompt('Why is this move being undone? (it never happened)')
                      if (!why?.trim()) return
                      setBusy(true); setErr('')
                      try { await undoBedMove(s.id, why.trim(), practitionerId); load(); onChange() }
                      catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
                    }}>Undo move</button>
                )}
              </div>
            )}
          </div>

          {editing === s.id && (
            <div style={{ display: 'grid', gap: 8, marginTop: 9 }}>
              <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                <div><div style={label}>Moved in</div>
                  <input type="datetime-local" style={input} value={form.from}
                    onChange={e => setForm({ ...form, from: e.target.value })} /></div>
                {s.to_at && (
                  <div><div style={label}>Moved out</div>
                    <input type="datetime-local" style={input} value={form.to}
                      onChange={e => setForm({ ...form, to: e.target.value })} /></div>
                )}
              </div>
              <div><div style={label}>Wrong bed? Move this period to</div>
                <select style={input} value={form.bedId}
                  onChange={e => setForm({ ...form, bedId: e.target.value })}>
                  <option value="">Leave as {s.ward_name} / {s.bed_label}</option>
                  {beds.map(b => (
                    <option key={b.bed_id} value={b.bed_id}>{b.ward_name} / bed {b.bed_label}</option>
                  ))}
                </select>
                <div style={{ fontSize: 12, color: BIZ.mutedWarm, marginTop: 4 }}>
                  The nightly rate follows the bed — this re-prices the period.
                </div>
              </div>
              <div><div style={label}>Why</div>
                <input style={input} placeholder="transfer recorded two days late"
                  value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} /></div>
              <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>
                Saving re-posts the bed charges for this stay.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button style={btn(true)} disabled={busy || !form.reason.trim()} onClick={() => save(s)}>
                  {busy ? 'Saving…' : 'Save correction'}
                </button>
                <button style={btn()} onClick={() => { setEditing(null); setErr('') }}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      ))}

      {err && <div style={{ fontSize: 12.5, color: '#8a2b2b', marginTop: 8 }}>{err}</div>}
    </div>
  )
}

function WardNotes({ admissionId, businessId, practitionerId }: {
  admissionId: string
  businessId: string
  practitionerId?: string | null
}) {
  const [notes, setNotes] = useState<AdmissionNote[]>([])
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(() => {
    getAdmissionNotes(admissionId).then(setNotes).catch(e => setErr((e as Error).message))
  }, [admissionId])
  useEffect(load, [load])

  return (
    <div style={{ marginTop: 11, borderTop: `1px solid ${BIZ.border}`, paddingTop: 11 }}>
      <div style={{ display: 'flex', gap: 7 }}>
        <input style={{ ...input, flex: 1 }} placeholder="Add a progress note…"
          value={body} onChange={e => setBody(e.target.value)} />
        <button style={btn(true)} disabled={!body.trim() || busy}
          onClick={async () => {
            setBusy(true)
            try {
              await addAdmissionNote(admissionId, businessId, body.trim(), 'progress', practitionerId ?? null)
              setBody(''); load()
            } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
          }}>Add</button>
      </div>
      {err && <div style={{ fontSize: 12.5, color: '#8a2b2b', marginTop: 7 }}>{err}</div>}

      <div style={{ marginTop: 10, display: 'grid', gap: 7 }}>
        {notes.length === 0 && (
          <div style={{ fontSize: 12.5, color: BIZ.muted }}>No notes yet.</div>
        )}
        {notes.map(n => (
          <div key={n.id} style={{ fontSize: 13, color: BIZ.ink }}>
            <span style={{ color: BIZ.mutedWarm, fontSize: 11.5 }}>
              {new Date(n.recorded_at).toLocaleString('en-IN', {
                day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
              })}
              {n.note_type !== 'progress' && ` · ${n.note_type.replace('_', ' ')}`}
              {'  '}
            </span>
            {n.body}
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Billing ─────────────────────────────────────────────────────────────────
//
// The money side of one patient's care: OPD fees, bed days, medicines, tests,
// and what they have actually paid against it.
//
// Deliberately the clinic's own ledger and nothing to do with the invoices
// Sehatsandhi raises for a listing. Different payer, different payee, and a
// bill that mixed them would be wrong in a way nobody could unpick later.

const CHARGE_CATEGORIES: [ChargeCategory, string][] = [
  ['consultation', 'Consultation'],
  ['bed', 'Bed / room'],
  ['procedure', 'Procedure'],
  ['medicine', 'Medicine'],
  ['lab', 'Test'],
  ['consumable', 'Consumable'],
  ['product', 'Optical / products'],
  ['other', 'Other'],
]

// A returning patient's visits here and which doctor they saw, and a new OPD
// visit — back to their last doctor by default — with the fee and a token
// (0135). Visible to reception: it is the front desk's view of the patient.
function OpdVisitCard({ memberId, businessId, practitionerId, onChange }: {
  memberId: string; businessId: string; practitionerId?: string | null; onChange: () => void
}) {
  const doctors = useDoctors(businessId)
  const [history, setHistory] = useState<HistoryRow[]>([])
  const [open, setOpen] = useState(false)
  const [doc, setDoc] = useState<string | null>(null)
  const [fee, setFee] = useState<FeeChoice>(emptyFee)
  const [paidHow, setPaidHow] = useFeePaidHow()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [issued, setIssued] = useState<{ id: string; token: number; fee: number; paid: number } | null>(null)

  const load = useCallback(() => {
    patientHistory(businessId, memberId).then(h => {
      setHistory(h)
      const last = h.find(r => r.doctor_id)?.doctor_id ?? null
      setDoc(d => d ?? last ?? practitionerId ?? null)
    }).catch(() => setHistory([]))
  }, [businessId, memberId, practitionerId])
  useEffect(() => { load() }, [load])

  const chosen = doctors.find(d => d.practitioner_id === (doc ?? (doctors.length === 1 ? doctors[0].practitioner_id : null))) ?? null
  const seenBy = Array.from(new Set(history.map(h => h.doctor_name).filter(Boolean)))

  const go = async () => {
    const payErr = feePaidProblem(paidHow, feeDueOf(fee, chosen))
    if (payErr) { setErr(payErr); return }
    setBusy(true); setErr('')
    try {
      const r = await opdVisit({
        businessId, patientMemberId: memberId, practitionerId: chosen?.practitioner_id ?? null,
        reason, fee: feeToCharge(fee), discountReason: fee.mode === 'full' ? null : fee.reason.trim(),
        payments: feePayments(paidHow, feeDueOf(fee, chosen)),
      })
      setIssued({ id: r.queue_id, token: r.token_number, fee: Number(r.fee ?? 0), paid: Number(r.paid ?? 0) })
      setOpen(false); setFee(emptyFee); setReason('')
      load(); onChange()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ fontSize: 13, color: BIZ.ink }}>
          <b>History here:</b>{' '}
          {history.length === 0 ? 'first visit' : `${history.length} visit${history.length === 1 ? '' : 's'}`}
          {history[0] && `, last ${new Date(history[0].seen_on).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`}
          {seenBy.length > 0 && ` · seen by ${seenBy.join(', ')}`}
        </div>
        {!open && <button style={btn(true)} onClick={() => setOpen(true)}>New OPD visit</button>}
      </div>
      {issued && (
        <div style={{ fontSize: 13, marginTop: 8, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          ✓ Token {issued.token} issued.
          <FeePaidNote fee={issued.fee} paid={issued.paid} />
          <a href={opdSlipUrl(issued.id)} target="_blank" rel="noreferrer" style={{ color: BIZ.green, fontWeight: 700 }}>Print OPD slip</a>
        </div>
      )}
      {history.length > 0 && (
        <details style={{ marginTop: 6, fontSize: 12.5, color: BIZ.muted }}>
          <summary style={{ cursor: 'pointer' }}>All visits</summary>
          {history.map((h, i) => (
            <div key={i} style={{ padding: '3px 0' }}>
              {new Date(h.seen_on).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} · {h.kind} · {h.doctor_name ?? 'no doctor'}{h.detail ? ` — ${h.detail}` : ''}
            </div>
          ))}
        </details>
      )}
      {open && (
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          {doctors.length > 1 && (
            <DoctorSelect doctors={doctors} value={doc} onChange={v => { setDoc(v); setFee(emptyFee) }} allLabel="Which doctor?" style={input} />
          )}
          <FeeChooser doctor={chosen} value={fee} onChange={setFee} input={input} />
          <FeePaidChooser due={feeDueOf(fee, chosen)} value={paidHow} onChange={setPaidHow} />
          <input style={input} placeholder="What have they come for? (optional)" value={reason} onChange={e => setReason(e.target.value)} />
          {err && <div style={{ fontSize: 12.5, color: '#8a2b2b' }}>{err}</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={btn(true)} disabled={busy || (doctors.length > 1 && !chosen) || !feeValid(fee, chosen)} onClick={go}>
              {busy ? 'Adding…' : 'Give token & add fee'}
            </button>
            <button style={btn()} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

// Refer to another doctor of this clinic (0134). Their OPD fee from the system,
// a different price, or free — and into their queue today.
interface ReferralRow {
  id: string; created_at: string; note: string | null; fee_charged: number | null
  from_p: { full_name: string } | null; to_p: { full_name: string } | null
}

function ReferPane({ memberId, businessId, practitionerId, onChange }: {
  memberId: string; businessId: string; practitionerId?: string | null; onChange: () => void
}) {
  const doctors = useDoctors(businessId)
  const [to, setTo] = useState<string | null>(null)
  const [mode, setMode] = useState<'fee' | 'custom' | 'free'>('fee')
  const [custom, setCustom] = useState('')
  const [note, setNote] = useState('')
  const [queue, setQueue] = useState(true)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [past, setPast] = useState<ReferralRow[]>([])

  const load = useCallback(() => {
    supabase.from('patient_referrals')
      .select('id, created_at, note, fee_charged, from_p:practitioners!patient_referrals_from_practitioner_id_fkey(full_name), to_p:practitioners!patient_referrals_to_practitioner_id_fkey(full_name)')
      .eq('patient_member_id', memberId).eq('business_id', businessId)
      .order('created_at', { ascending: false }).limit(10)
      .then(({ data }) => setPast((data ?? []) as unknown as ReferralRow[]))
  }, [memberId, businessId])
  useEffect(() => { load() }, [load])

  const others = doctors.filter(d => d.practitioner_id !== practitionerId)
  const target = others.find(d => d.practitioner_id === to)
  const theirFee = target ? (target.discounted_fee ?? target.consultation_fee ?? 0) : 0

  const refer = async () => {
    if (!target) return
    setBusy(true); setErr(''); setMsg('')
    const fee = mode === 'fee' ? null : mode === 'free' ? 0 : Number(custom)
    const { data, error } = await supabase.rpc('sehat_refer_patient', {
      p_business: businessId, p_member: memberId, p_to_practitioner: target.practitioner_id,
      p_note: note.trim() || null, p_fee: fee, p_from_visit: null,
      p_from_practitioner: practitionerId ?? null, p_queue: queue,
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    const r = data as { fee: number; queue_id: string | null }
    setMsg(`Referred to ${target.full_name}. ${Number(r.fee) > 0 ? `${moneyExact(Number(r.fee))} added to the bill.` : 'No charge.'}`
      + (queue ? (r.queue_id ? ' Added to their queue today.' : ' Already in their queue today.') : ''))
    setTo(null); setMode('fee'); setCustom(''); setNote('')
    load(); onChange()
  }

  if (doctors.length < 2) {
    return <div style={{ ...card, fontSize: 13, color: BIZ.muted }}>Only one doctor works here, so there is nobody to refer to. Add doctors under Clinic → Your team.</div>
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={card}>
        <div style={{ ...label, marginBottom: 9 }}>Refer to another doctor here</div>
        <div style={{ display: 'grid', gap: 9 }}>
          <select style={input} value={to ?? ''} onChange={e => { setTo(e.target.value || null); setMode('fee') }}>
            <option value="">Choose a doctor…</option>
            {others.map(d => {
              const f = d.discounted_fee ?? d.consultation_fee ?? 0
              return <option key={d.practitioner_id} value={d.practitioner_id}>
                {d.full_name}{d.speciality ? ` — ${d.speciality}` : ''}{f > 0 ? ` · ₹${f}` : ''}
              </option>
            })}
          </select>
          {target && (
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 13, alignItems: 'center' }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input type="radio" name="refFee" checked={mode === 'fee'} onChange={() => setMode('fee')} />
                {theirFee > 0 ? `Their OPD fee ${moneyExact(theirFee)}` : 'Their OPD fee (not set — no charge)'}
              </label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input type="radio" name="refFee" checked={mode === 'custom'} onChange={() => setMode('custom')} /> Different amount
              </label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input type="radio" name="refFee" checked={mode === 'free'} onChange={() => setMode('free')} /> Free (₹0)
              </label>
              {mode === 'custom' && (
                <input style={{ ...input, width: 130 }} inputMode="decimal" placeholder="₹" value={custom}
                  onChange={e => setCustom(e.target.value.replace(/[^0-9.]/g, ''))} />
              )}
            </div>
          )}
          <input style={input} maxLength={300} placeholder="Reason for referral, e.g. needs cardiology opinion"
            value={note} onChange={e => setNote(e.target.value)} />
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={queue} onChange={e => setQueue(e.target.checked)} /> Add to their OPD queue today
          </label>
          {target && mode !== 'fee' && theirFee > 0 && (
            <div style={{ fontSize: 12, color: BIZ.muted }}>
              Below their fee is recorded as a referral discount in {target.full_name}'s report.
            </div>
          )}
          <div>
            <button style={btn(true)} disabled={busy || !target || (mode === 'custom' && custom === '')} onClick={refer}>
              {busy ? 'Referring…' : 'Refer'}
            </button>
          </div>
          {msg && <div style={{ fontSize: 13, color: BIZ.green }}>{msg}</div>}
          {err && <div style={{ fontSize: 13, color: '#8a2b2b' }}>{err}</div>}
        </div>
      </div>
      {past.length > 0 && (
        <div style={card}>
          <div style={{ ...label, marginBottom: 7 }}>Referrals</div>
          {past.map(r => (
            <div key={r.id} style={{ fontSize: 13, padding: '6px 0', borderTop: '1px solid #f0ebe0' }}>
              {shortDate(r.created_at)} · {r.from_p?.full_name ?? 'Clinic'} → <b>{r.to_p?.full_name ?? '—'}</b>
              {' · '}{Number(r.fee_charged ?? 0) > 0 ? moneyExact(Number(r.fee_charged)) : 'free'}
              {r.note ? ` · ${r.note}` : ''}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// 0159: credit and debit card apart, for checking against the machine slips.
const PAYMENT_METHODS = PAYMENT_METHOD_OPTIONS

function BillingPane({
  charges, payments, account, stays, memberId, businessId, practitionerId, doctorId, onChange,
}: {
  charges: Charge[]
  payments: PatientPayment[]
  account: Account | null
  stays: Admission[]
  memberId: string
  businessId: string
  /** Who is signed in — recorded as who took the charge / payment. */
  practitionerId?: string | null
  /** The signed-in person only if they are a doctor here. A manager or nurse
   *  billing is never credited as the doctor (that raised "That doctor does
   *  not work at this hospital"). */
  doctorId?: string | null
  onChange: () => void
}) {
  const [c, setC] = useState({ category: 'consultation' as ChargeCategory, description: '', quantity: '1', unitPrice: '' })
  const doctors = useDoctors(businessId)
  // Which doctor this charge is credited to (0121). Blank = automatic: the
  // admission's attending doctor, else nobody.
  const [creditTo, setCreditTo] = useState<string | null>(null)
  // 0301: a payment in parts — half UPI, half cash.
  const [p, setP] = useState<PayRow<PaymentMethod>[]>(() => [payRow<PaymentMethod>('cash')])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  // 0133: a consultation is charged at the doctor's fee from the system, or —
  // as the doctor asks — a discount or free, with the reason recorded.
  const [feeMode, setFeeMode] = useState<'full' | 'discount' | 'free'>('full')
  const [discPrice, setDiscPrice] = useState('')
  const [discReason, setDiscReason] = useState('')

  // 0160: owner, manager and doctor may give money back; reception hands it
  // over but does not decide it. The RPC refuses anyone else regardless.
  const [canRefund, setCanRefund] = useState(false)
  // 0225: the owner and manager keep the price list the counter invoices from.
  const [canPrice, setCanPrice] = useState(false)
  useEffect(() => {
    getMyRole(businessId).then(r => {
      setCanRefund(!r.enforced || ['owner', 'manager', 'doctor'].includes(r.role ?? ''))
      setCanPrice(!r.enforced || ['owner', 'manager'].includes(r.role ?? ''))
    })
  }, [businessId])
  const [refunding, setRefunding] = useState<string | null>(null)
  const [rf, setRf] = useState({ amount: '', method: 'cash' as PaymentMethod, reason: '', chargeId: '' })
  const refundedOf = (id: string) => -payments.filter(x => x.refund_of === id).reduce((s, x) => s + Number(x.amount), 0)
  // The fee a refund can also take off: an unbilled charge with money on it,
  // a consultation first.
  const waivable = charges.filter(x => !x.bill_id && Number(x.amount) > 0)
    .sort((a, b) => Number(b.category === 'consultation') - Number(a.category === 'consultation') || b.charged_on.localeCompare(a.charged_on))
  const openRefund = (pay: PatientPayment) => {
    const left = Number(pay.amount) - refundedOf(pay.id)
    const fee = waivable[0]
    setRefunding(pay.id)
    setRf({ amount: String(fee ? Math.min(left, Number(fee.amount)) : left), method: pay.method === 'card' ? 'cash' : pay.method, reason: '', chargeId: fee?.id ?? '' })
  }

  const balance = account?.balance ?? 0
  const openStay = stays.find(s => s.status === 'admitted')

  const guard = async (fn: () => Promise<void>) => {
    setBusy(true); setErr('')
    try { await fn(); onChange() } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  // Charges and payments interleaved, newest first — a statement reads as one
  // sequence, not two lists a reader has to merge in their head.
  const consultDocId = creditTo ?? practitionerId ?? (doctors.length === 1 ? doctors[0].practitioner_id : null)
  const consultDoc = doctors.find(d => d.practitioner_id === consultDocId)
  // The doctor's standing offer is the public price, so charging it needs no
  // reason; anything below it does.
  const docFee = consultDoc ? (consultDoc.discounted_fee ?? consultDoc.consultation_fee ?? 0) : 0
  const feeFlow = c.category === 'consultation' && docFee > 0
  const feeCharged = feeMode === 'full' ? docFee : feeMode === 'free' ? 0 : Number(discPrice)
  const feeValid = !feeFlow || (feeMode === 'full'
    || ((feeMode === 'free' || (discPrice !== '' && Number(discPrice) >= 0 && Number(discPrice) < docFee))
        && discReason.trim().length > 2))

  const ledger = [
    ...charges.map(x => ({ kind: 'charge' as const, on: x.charged_on, row: x })),
    ...payments.map(x => ({ kind: 'payment' as const, on: x.received_on, row: x })),
  ].sort((a, b) => b.on.localeCompare(a.on))

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{
        ...card,
        background: balance > 0 ? '#fdf8f1' : '#f3faf6',
        borderColor: balance > 0 ? '#eddcc0' : '#bfe3d0',
      }}>
        <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap' }}>
          <div>
            <div style={label}>Charged</div>
            <div style={{ fontSize: 19, fontWeight: 800, color: BIZ.ink }}>{moneyExact(account?.charged ?? 0)}</div>
          </div>
          <div>
            <div style={label}>Paid</div>
            <div style={{ fontSize: 19, fontWeight: 800, color: BIZ.ink }}>{moneyExact(account?.paid ?? 0)}</div>
          </div>
          <div>
            <div style={label}>{balance < 0 ? 'In advance' : 'Balance due'}</div>
            <div style={{ fontSize: 19, fontWeight: 800, color: balance > 0 ? '#8a5a00' : BIZ.green }}>
              {moneyExact(Math.abs(balance))}
            </div>
          </div>
        </div>
        {balance < 0 && (
          <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 8 }}>
            The patient has paid more than has been charged so far — ordinary during a stay.
          </div>
        )}
      </div>

      {err && <div style={{ ...card, color: '#8a2b2b', fontSize: 13 }}>{err}</div>}
      {note && <div style={{ ...card, background: '#f3faf6', borderColor: '#bfe3d0', fontSize: 13 }}>{note}</div>}

      <CounterInvoice memberId={memberId} businessId={businessId} practitionerId={practitionerId}
        charges={charges} canManage={canPrice} onChange={onChange} />

      {openStay && (
        <div style={{ ...card, display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ fontSize: 13, color: BIZ.ink }}>
            Currently admitted — {openStay.ward_name ? `${openStay.ward_name} / ${openStay.bed_label}` : 'no bed'},
            {' '}{openStay.days_stayed} day{openStay.days_stayed === 1 ? '' : 's'}.
          </div>
          <button style={btn()} disabled={busy} onClick={() => guard(async () => {
            const posted = await postBedCharges(openStay.id)
            setNote(posted > 0
              ? `Bed charge posted: ${moneyExact(posted)}.`
              : 'That bed has no daily rate set, so nothing was posted.')
          })}>Post bed charge</button>
        </div>
      )}

      <div style={card}>
        <div style={{ ...label, marginBottom: 9 }}>Add a charge</div>
        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
          <select style={{ ...input, flex: '0 1 150px' }} value={c.category}
            onChange={e => setC({ ...c, category: e.target.value as ChargeCategory })}>
            {CHARGE_CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <input style={{ ...input, flex: '2 1 180px' }} placeholder="What for"
            value={c.description} onChange={e => setC({ ...c, description: e.target.value })} />
          {!feeFlow && <>
            <input style={{ ...input, flex: '0 1 80px' }} inputMode="decimal" placeholder="Qty"
              value={c.quantity} onChange={e => setC({ ...c, quantity: e.target.value })} />
            <input style={{ ...input, flex: '0 1 110px' }} inputMode="decimal" placeholder="Rate ₹"
              value={c.unitPrice} onChange={e => setC({ ...c, unitPrice: e.target.value })} />
          </>}
          {doctors.length > 1 && (
            <DoctorSelect doctors={doctors} value={creditTo} onChange={setCreditTo}
              allLabel={openStay ? 'Credit: attending doctor' : doctorId ? 'Credit: me' : 'Credit: no doctor'}
              style={{ ...input, flex: '1 1 170px' }} />
          )}
          <button style={btn(true)}
            disabled={busy || (feeFlow ? !feeValid : (!c.description.trim() || !c.unitPrice.trim()))}
            onClick={() => guard(async () => {
              await addCharge(memberId, businessId, feeFlow ? {
                category: 'consultation',
                description: c.description.trim() || `OPD consultation — ${consultDoc!.full_name}`,
                quantity: 1,
                unitPrice: feeCharged,
                admissionId: openStay?.id ?? null,
                practitionerId: consultDocId,
                listPrice: docFee,
                discountReason: feeMode === 'full' ? null : discReason.trim(),
              } : {
                category: c.category,
                description: c.description.trim(),
                quantity: Number(c.quantity) || 1,
                unitPrice: Number(c.unitPrice) || 0,
                admissionId: openStay?.id ?? null,
                practitionerId: creditTo ?? (openStay ? null : doctorId ?? (doctors.length === 1 ? doctors[0].practitioner_id : null)),
              }, practitionerId)
              setC({ category: 'consultation', description: '', quantity: '1', unitPrice: '' })
              setFeeMode('full'); setDiscPrice(''); setDiscReason('')
            })}>Add</button>
        </div>
        {feeFlow && (
          <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
            <div style={{ fontSize: 13, color: BIZ.ink }}>
              {consultDoc!.full_name}'s OPD fee: <b>{moneyExact(docFee)}</b>
              {consultDoc!.discounted_fee != null && consultDoc!.consultation_fee
                ? <span style={{ color: BIZ.muted }}> (offer price; regular {moneyExact(consultDoc!.consultation_fee)})</span> : null}
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 13 }}>
              {([['full', `Full fee ${moneyExact(docFee)}`], ['discount', 'Discount'], ['free', 'Free']] as const).map(([v, l]) => (
                <label key={v} style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                  <input type="radio" name="feeMode" checked={feeMode === v} onChange={() => setFeeMode(v)} /> {l}
                </label>
              ))}
            </div>
            {feeMode === 'discount' && (
              <input style={{ ...input, maxWidth: 200 }} inputMode="decimal" placeholder={`Charge ₹ (below ${docFee})`}
                value={discPrice} onChange={e => setDiscPrice(e.target.value.replace(/[^0-9.]/g, ''))} />
            )}
            {feeMode !== 'full' && (
              <input style={input} maxLength={300}
                placeholder="Why? e.g. Doctor's advice — follow-up within 7 days, staff family, hardship"
                value={discReason} onChange={e => setDiscReason(e.target.value)} />
            )}
            {feeMode !== 'full' && (
              <div style={{ fontSize: 12, color: BIZ.muted }}>
                Recorded with your name and shown in the doctor's report.
              </div>
            )}
          </div>
        )}
      </div>

      <div style={card}>
        <div style={{ ...label, marginBottom: 9 }}>Record a payment</div>
        <div style={{ display: 'grid', gap: 8 }}>
          <PaymentSplit due={Math.max(balance, 0)} rows={p} onChange={setP} methods={PAYMENT_METHODS} credit={false} />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
              {payTotal(p) > Math.max(balance, 0) ? 'Anything above what is owed is kept as an advance.' : 'Each payment shows in today\'s Collections under your name.'}
            </span>
            <button style={btn(true)} disabled={busy || !toPayments(p).length}
              onClick={() => guard(async () => {
                await addPayments(memberId, businessId, toPayments(p), practitionerId, openStay?.id ?? null)
                setP([payRow<PaymentMethod>('cash')])
              })}>{toPayments(p).length > 1 ? `Record ${toPayments(p).length} payments` : 'Record'}</button>
          </div>
        </div>
      </div>

      <BillsSection
        charges={charges} stays={stays} memberId={memberId} businessId={businessId}
        practitionerId={practitionerId} onChange={onChange}
      />

      {ledger.length === 0 ? (
        <div style={{ ...card, color: BIZ.muted, fontSize: 13.5 }}>
          Nothing charged or paid here yet.
        </div>
      ) : (
        <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
          {ledger.map((e, i) => {
            const isRefund = e.kind === 'payment' && (e.row as PatientPayment).kind === 'refund'
            const refundLeft = e.kind === 'payment' && !isRefund ? Number(e.row.amount) - refundedOf(e.row.id) : 0
            return (
            <Fragment key={e.row.id}>
            <div style={{
              display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center',
              padding: '11px 15px', borderTop: i === 0 ? 'none' : `1px solid ${BIZ.border}`,
              background: isRefund ? '#fdf4f2' : e.kind === 'payment' ? '#f8fcfa' : '#fff',
            }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13.5, color: BIZ.ink }}>
                  {e.kind === 'charge'
                    ? (e.row as Charge).description
                    : isRefund
                      ? `Refund — ${methodLabel((e.row as PatientPayment).method)} · ${(e.row as PatientPayment).refund_reason}`
                      : `Payment — ${methodLabel((e.row as PatientPayment).method)}`}
                </div>
                <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
                  {when(e.on)}
                  {e.kind === 'charge' && (e.row as Charge).quantity > 1 &&
                    ` · ${(e.row as Charge).quantity} × ${moneyExact((e.row as Charge).unit_price)}`}
                  {e.kind === 'payment' && (e.row as PatientPayment).reference &&
                    ` · ${(e.row as PatientPayment).reference}`}
                  {e.kind === 'payment' && (e.row as PatientPayment).received_by_name &&
                    ` · ${isRefund ? 'given back by' : 'taken by'} ${(e.row as PatientPayment).received_by_name}`}
                  {e.kind === 'payment' && !isRefund && refundLeft < Number(e.row.amount) &&
                    ` · ${moneyExact(Number(e.row.amount) - refundLeft)} refunded`}
                  {e.kind === 'charge' && Number((e.row as Charge).discount_amount ?? 0) > 0 &&
                    ` · ${(e.row as Charge).discount_kind === 'free' ? 'free' : `${moneyExact(Number((e.row as Charge).discount_amount))} off`}: ${(e.row as Charge).discount_reason}`}
                  {e.row.bill_id && ' · billed'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 9, alignItems: 'center', flex: '0 0 auto' }}>
                <span style={{
                  fontSize: 14, fontWeight: 700,
                  color: isRefund ? '#b42318' : e.kind === 'payment' ? BIZ.green : BIZ.ink,
                }}>
                  {isRefund ? '+ ' : e.kind === 'payment' ? '− ' : ''}{moneyExact(Math.abs(Number(e.row.amount)))}
                </span>
                {canRefund && refundLeft > 0 && (
                  <button style={{ ...btn(), padding: '4px 9px', fontSize: 12 }} disabled={busy}
                    onClick={() => refunding === e.row.id ? setRefunding(null) : openRefund(e.row as PatientPayment)}>
                    Refund
                  </button>
                )}
                {/* A billed line has no delete. The database refuses it too, but
                    a button that always errors is worse than no button — the
                    way to change it is to cancel the bill. A refund is undone
                    by nobody: it is money that left the drawer. */}
                {!e.row.bill_id && !isRefund && (
                  <button aria-label="Remove line" style={{ ...btn(), padding: 6 }} disabled={busy}
                    onClick={() => guard(async () => {
                      if (!window.confirm('Remove this line?')) return
                      if (e.kind === 'charge') await removeCharge(e.row.id)
                      else await removePayment(e.row.id)
                    })}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            {refunding === e.row.id && (
              <div style={{ padding: '10px 15px', background: '#fdf8f1', borderTop: `1px solid ${BIZ.border}`, display: 'grid', gap: 8 }}>
                <div style={{ fontSize: 12.5, color: BIZ.ink, fontWeight: 700 }}>
                  Refund from this payment — up to {moneyExact(refundLeft)}
                </div>
                <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                  <input style={{ ...input, flex: '0 1 120px' }} inputMode="decimal" placeholder="Amount ₹"
                    value={rf.amount} onChange={ev => setRf({ ...rf, amount: ev.target.value })} />
                  <select style={{ ...input, flex: '0 1 160px' }} value={rf.method}
                    onChange={ev => setRf({ ...rf, method: ev.target.value as PaymentMethod })}>
                    {PAYMENT_METHODS.map(([v, l]) => <option key={v} value={v}>Given back by {l}</option>)}
                  </select>
                  <input style={{ ...input, flex: '1 1 200px' }} placeholder='Why — e.g. "Doctor waived the fee"'
                    value={rf.reason} onChange={ev => setRf({ ...rf, reason: ev.target.value })} />
                </div>
                <select style={input} value={rf.chargeId} onChange={ev => setRf({ ...rf, chargeId: ev.target.value })}>
                  <option value="">Money back only — keep the charges as they are</option>
                  {waivable.map(x => (
                    <option key={x.id} value={x.id}>
                      Also take it off: {x.description} ({when(x.charged_on)}, {moneyExact(Number(x.amount))})
                    </option>
                  ))}
                </select>
                <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
                  Taking it off the fee means the patient does not owe it again; it is recorded as a discount with this reason.
                  A fee already on an issued bill cannot be changed — cancel that bill first.
                </div>
                <div style={{ display: 'flex', gap: 7 }}>
                  <button style={btn(true)} disabled={busy || !(Number(rf.amount) > 0) || rf.reason.trim().length < 3}
                    onClick={() => guard(async () => {
                      await refundPayment(e.row.id, Number(rf.amount), rf.method, rf.reason.trim(), rf.chargeId || null)
                      setRefunding(null)
                    })}>Refund {rf.amount ? moneyExact(Number(rf.amount)) : ''}</button>
                  <button style={btn()} onClick={() => setRefunding(null)}>Cancel</button>
                </div>
              </div>
            )}
            </Fragment>
          )})}
        </div>
      )}
    </div>
  )
}

// ── Bills ───────────────────────────────────────────────────────────────────
//
// The ledger above is what the clinic knows; a bill is what the patient is
// handed. Numbered, itemised, and frozen once issued — because it goes to an
// insurer, who will hold a printed copy of it for months and reimburse against
// whatever it says.
//
// Issuing takes every UNBILLED charge in scope, so the count shown on the
// button is the honest answer to "what will be on this". A stay with nothing
// left unbilled offers a correction instead.

function BillsSection({ charges, stays, memberId, businessId, practitionerId, onChange }: {
  charges: Charge[]
  stays: Admission[]
  memberId: string
  businessId: string
  practitionerId?: string | null
  onChange: () => void
}) {
  const [bills, setBills] = useState<Bill[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [form, setForm] = useState({
    scope: '', discount: '', discountReason: '', roundOff: '',
  })

  const load = useCallback(() => {
    getBills(memberId, businessId).then(setBills).catch(e => setErr((e as Error).message))
  }, [memberId, businessId])
  useEffect(load, [load])

  // What this bill would actually pick up. Recomputed against the chosen scope,
  // because "bill this stay" and "bill everything" are very different numbers.
  const inScope = charges.filter(c =>
    !c.bill_id && (form.scope === '' || c.admission_id === form.scope))
  const subtotal = inScope.reduce((s, c) => s + Number(c.amount), 0)
  const discount = Number(form.discount) || 0
  const roundOff = Number(form.roundOff) || 0
  const net = subtotal - discount + roundOff

  const liveForScope = bills.find(b =>
    b.status === 'issued' && (form.scope === '' ? !b.admission_id : b.admission_id === form.scope))

  const issue = async () => {
    setBusy(true); setErr(''); setNote('')
    try {
      await issueBill({
        patientMemberId: memberId,
        businessId,
        admissionId: form.scope || null,
        discount,
        discountReason: form.discountReason,
        roundOff,
        issuedBy: practitionerId ?? null,
        supersedes: liveForScope?.id ?? null,
      })
      setForm({ scope: '', discount: '', discountReason: '', roundOff: '' })
      setOpen(false); load(); onChange()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(''); setNote('')
    try { await fn(); load(); onChange() }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
        <div style={label}>Bills</div>
        {!open && (
          <button style={{ ...btn(true), fontSize: 12 }} onClick={() => setOpen(true)}>
            <FileText className="w-3 h-3" style={{ display: 'inline', marginRight: 4 }} />
            Issue a bill
          </button>
        )}
      </div>

      {bills.length === 0 && !open && (
        <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 7 }}>
          Nothing issued yet. The patient has no itemised bill to pay against or
          claim with.
        </div>
      )}

      {bills.map(b => (
        <div key={b.id} style={{
          display: 'flex', justifyContent: 'space-between', gap: 10,
          flexWrap: 'wrap', alignItems: 'center',
          padding: '8px 0', borderBottom: `1px solid ${BIZ.border}`,
          opacity: b.status === 'issued' ? 1 : .55,
        }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>
              {b.bill_no}
              <span style={{ fontWeight: 500, color: BIZ.muted }}>
                {' '}· {b.bill_type === 'ipd' ? 'inpatient' : b.bill_type === 'opd' ? 'visit' : 'account'}
              </span>
              {b.status !== 'issued' && (
                <span style={{ fontSize: 11, fontWeight: 700, marginLeft: 7, color: BIZ.mutedWarm }}>
                  {b.status}
                </span>
              )}
            </div>
            <div style={{ fontSize: 11.5, color: BIZ.mutedWarm }}>
              {when(b.issued_at)} · {moneyExact(b.net_payable)}
              {b.balance_due > 0
                ? ` · ${moneyExact(b.balance_due)} due`
                : ' · paid'}
              {b.sent_at && ' · sent'}
            </div>
          </div>
          {b.status === 'issued' && (
            <div style={{ display: 'flex', gap: 6 }}>
              <a href={`/bill/${b.public_token}`} target="_blank" rel="noreferrer"
                style={{ ...btn(), fontSize: 12, textDecoration: 'none' }}>Open</a>
              <SendMenu kind="bill" id={b.id} businessId={businessId} style={{ ...btn(), fontSize: 12 }} disabled={busy}
                onSent={n => act(async () => { setNote(n) })}>
                <Send className="w-3 h-3" style={{ display: 'inline', marginRight: 4 }} />
                {b.sent_at ? 'Resend' : 'Send'}
              </SendMenu>
              <button style={{ ...btn(), fontSize: 12 }} disabled={busy}
                onClick={() => act(async () => {
                  const reason = window.prompt('Why is this bill being cancelled?')
                  if (!reason?.trim()) return
                  await cancelBill(b.id, reason.trim())
                  setNote(`${b.bill_no} cancelled. Its charges are billable again.`)
                })}>Cancel</button>
            </div>
          )}
        </div>
      ))}

      {note && <div style={{ fontSize: 12.5, color: '#1c6b4a', marginTop: 8 }}>{note}</div>}
      {err && <div style={{ fontSize: 12.5, color: '#8a2b2b', marginTop: 8 }}>{err}</div>}

      {open && (
        <div style={{ display: 'grid', gap: 9, marginTop: 12 }}>
          <div>
            <div style={label}>What this bill covers</div>
            <select style={input} value={form.scope}
              onChange={e => setForm({ ...form, scope: e.target.value })}>
              <option value="">Everything not yet billed</option>
              {stays.map(s => (
                <option key={s.id} value={s.id}>
                  {s.admission_no} — {when(s.admitted_at)}
                  {s.status === 'admitted' ? ' (still admitted)' : ''}
                </option>
              ))}
            </select>
          </div>

          {liveForScope && (
            <div style={{ fontSize: 12.5, color: '#8a5a00' }}>
              {liveForScope.bill_no} already covers this. Issuing now replaces it —
              its lines are released back and go onto the new bill.
            </div>
          )}

          <div style={{ fontSize: 13, color: BIZ.ink }}>
            {inScope.length === 0 && !liveForScope
              ? 'Nothing unbilled here. Add a charge first.'
              : `${inScope.length} line${inScope.length === 1 ? '' : 's'} · ${moneyExact(subtotal)}`}
          </div>

          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
            <input style={{ ...input, flex: '0 1 120px' }} inputMode="decimal" placeholder="Discount ₹"
              value={form.discount} onChange={e => setForm({ ...form, discount: e.target.value })} />
            <input style={{ ...input, flex: '1 1 180px' }} placeholder="Reason for the discount"
              value={form.discountReason}
              onChange={e => setForm({ ...form, discountReason: e.target.value })} />
            <input style={{ ...input, flex: '0 1 120px' }} inputMode="decimal" placeholder="Round off ₹"
              value={form.roundOff} onChange={e => setForm({ ...form, roundOff: e.target.value })} />
          </div>
          {discount > 0 && !form.discountReason.trim() && (
            <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>
              A discount needs a reason — it goes on the bill, and an unexplained
              one is what an audit stops on.
            </div>
          )}

          <div style={{ fontSize: 16, fontWeight: 800, color: BIZ.ink }}>
            Net payable {moneyExact(net)}
          </div>

          <div style={{ fontSize: 12, color: BIZ.mutedWarm }}>
            Once issued the bill cannot be edited, and every line on it is locked
            against deletion. Fix a mistake by cancelling it or issuing a
            replacement.
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={issue} style={btn(true)}
              disabled={busy || net < 0 || (discount > 0 && !form.discountReason.trim())
                || (inScope.length === 0 && !liveForScope)}>
              {busy ? 'Issuing…' : liveForScope ? 'Replace bill' : 'Issue bill'}
            </button>
            <button onClick={() => { setOpen(false); setErr('') }} style={btn()}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Recording a consultation ────────────────────────────────────────────────
//
// The capture half of the toggle above. Only rendered once the patient has
// agreed — the consent panel is the gate, and the database enforces the same
// thing independently.
//
// The shape of this component IS the safety rule: record, transcribe, then a
// text box the doctor edits, and nothing leaves this pane until they press
// Confirm. The draft is labelled as a machine's hearing every time it is shown,
// because a transcript that looks like a note gets read like one.

function ConsultationRecorder({ memberId, businessId, practitionerId, visits, onChange }: {
  memberId: string
  businessId: string
  practitionerId?: string | null
  visits: Visit[]
  onChange: () => void
}) {
  const [live, setLive] = useState<LiveRecording | null>(null)
  const [seconds, setSeconds] = useState(0)
  const [recordingId, setRecordingId] = useState<string | null>(null)
  const [rec, setRec] = useState<Recording | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')

  // A visible timer, because a recording light nobody can see is how a
  // consultation gets taped for forty minutes after everyone left.
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setSeconds(s => s + 1), 1000)
    return () => clearInterval(t)
  }, [live])

  // Release the microphone if this pane goes away mid-recording.
  useEffect(() => () => { live?.cancel() }, [live])

  if (!canRecord()) {
    return (
      <div style={{ ...card, fontSize: 13, color: BIZ.muted }}>
        This browser cannot record — it needs microphone access over a secure (https) connection.
      </div>
    )
  }

  const begin = async () => {
    setErr(''); setNote(''); setBusy('starting')
    try {
      // A recording belongs to a visit, so there has to be one. Today's if it
      // exists, otherwise a fresh one — the consultation is happening either way.
      const today = new Date().toISOString().slice(0, 10)
      const visitId = visits.find(v => v.visit_date === today)?.id
        ?? await addVisit(memberId, businessId, { practitionerId })

      const id = await startRecording(visitId, memberId, businessId, practitionerId)
      const mic = await startMicrophone()
      setRecordingId(id); setLive(mic); setSeconds(0)
    } catch (e) {
      setErr((e as Error).message)
    } finally { setBusy('') }
  }

  const finish = async () => {
    if (!live || !recordingId) return
    setBusy('transcribing'); setErr('')
    try {
      const blob = await live.stop()
      setLive(null)
      await stopRecording(recordingId, seconds)
      await uploadConsultationAudio(recordingId, businessId, blob)
      await requestTranscription(recordingId)
      const mine = await getRecording(recordingId)
      setRec(mine)
      setDraft(mine?.transcript_draft ?? '')
      if (!mine?.transcript_draft) {
        setErr('Nothing came back from transcription. Type the note yourself, or discard and try again.')
      }
    } catch (e) {
      setErr((e as Error).message)
    } finally { setBusy('') }
  }

  const abandon = () => {
    live?.cancel(); setLive(null); setRecordingId(null); setSeconds(0); setDraft(''); setRec(null)
  }

  const confirm = async () => {
    if (!recordingId || !draft.trim()) return
    setBusy('confirming'); setErr('')
    try {
      await confirmTranscript(recordingId, draft.trim(), practitionerId)
      // Belt and braces. Transcription now deletes the audio in the same
      // request that produces the text, so in the normal flow there is nothing
      // left here to remove. Kept for the cases that flow does not cover: a
      // recording made before that change, or one whose delete failed after the
      // transcript was written. It only clears audio_path and stamps
      // audio_deleted_at — it does not touch status, so it cannot undo the
      // confirmation that just happened.
      await discardConsultationAudio(recordingId, businessId)
      const s = await requestMedicineSuggestions(recordingId).catch(() => null)
      setNote(
        !s?.configured
          ? 'Note saved.'
          : s.suggestions?.medicines?.length
            ? `Note saved. ${s.suggestions.medicines.length} medicine${s.suggestions.medicines.length === 1 ? '' : 's'} read out — check them on the Prescriptions tab before issuing.`
            : 'Note saved. No medicines were read out of it.',
      )
      setRecordingId(null); setDraft(''); setRec(null); onChange()
    } catch (e) {
      setErr((e as Error).message)
    } finally { setBusy('') }
  }

  const mmss = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`

  return (
    <div style={{ ...card, borderColor: live ? '#e8b4b4' : BIZ.border }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {live
            ? <span style={{ width: 11, height: 11, borderRadius: '50%', background: '#d23b3b', flex: '0 0 auto' }} />
            : <Mic className="w-4 h-4" style={{ color: BIZ.mutedWarm }} />}
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: BIZ.ink }}>
              {live ? `Recording — ${mmss}` : busy === 'transcribing' ? 'Transcribing…' : 'Record this consultation'}
            </div>
            <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 2, maxWidth: 560 }}>
              {live
                ? 'The patient can ask you to stop at any time.'
                : 'The audio is deleted as soon as it is transcribed. You correct the English draft, which is what gets saved.'}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 7 }}>
          {!live && !recordingId && (
            <button style={btn(true)} disabled={!!busy} onClick={begin}>Start</button>
          )}
          {live && (
            <>
              <button style={btn(true)} onClick={finish}>Stop</button>
              <button style={btn()} onClick={abandon}>Discard</button>
            </>
          )}
        </div>
      </div>

      {err && <div style={{ marginTop: 10, fontSize: 12.5, color: '#8a2b2b' }}>{err}</div>}
      {note && <div style={{ marginTop: 10, fontSize: 12.5, color: BIZ.chipText }}>{note}</div>}

      {recordingId && !live && (
        <div style={{ marginTop: 13 }}>
          <div style={{
            display: 'flex', gap: 7, alignItems: 'center', marginBottom: 7,
            fontSize: 12, fontWeight: 700, color: '#8a5a00',
          }}>
            <AlertTriangle className="w-3.5 h-3.5" />
            This is what the machine heard. Read it before you confirm — doses especially.
          </div>
          <textarea
            style={{ ...input, minHeight: 170, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.55 }}
            value={draft} onChange={e => setDraft(e.target.value)}
            placeholder="The draft will appear here. You can also type the note yourself."
          />
          <div style={{ display: 'flex', gap: 8, marginTop: 9, alignItems: 'center', flexWrap: 'wrap' }}>
            <button style={btn(true)} disabled={!draft.trim() || !!busy} onClick={confirm}>
              Confirm note
            </button>
            <button style={btn()} disabled={!!busy} onClick={abandon}>Throw away</button>
            <span style={{ fontSize: 12, color: BIZ.mutedWarm }}>
              Confirming saves your version and deletes the recording.
              {rec?.transcript_engine && ` Heard by ${rec.transcript_engine}.`}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}


// 0193: correct a name, gender or age / date of birth typed wrong at
// registration — any staff member. Address and PIN are corrected just below
// (PatientAddress). The saved mobile number is not edited — another number is
// added instead (OtherNumbers). Every change is kept with who made it.
function PatientDetailsEditor({ businessId, memberId, summary, onSaved }: {
  businessId: string; memberId: string; summary: PatientSummary; onSaved: () => void
}) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ name: '', gender: '', age: '', dob: '', aka: '' })
  const [log, setLog] = useState<DetailChange[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  // 0383: what ABDM confirmed is not offered for editing at all (a blank may still be filled).
  const locked = useAbhaConfirmed(memberId, summary.abha_verified_at)
  const lockGender = locked && !!summary.gender
  const lockDob = locked && !!summary.date_of_birth

  const start = () => {
    setF({
      name: summary.full_name ?? '', gender: summary.gender ?? '',
      age: summary.age_years != null ? String(summary.age_years) : '',
      dob: summary.date_of_birth ?? '',
      aka: summary.also_known_as ?? '',
    })
    setErr(''); setMsg(''); setOpen(true)
    patientDetailChanges(businessId, memberId).then(setLog).catch(() => setLog([]))
  }

  const save = async () => {
    setBusy(true); setErr(''); setMsg('')
    try {
      const r = await updatePatientDetails(businessId, memberId, {
        fullName: f.name, gender: f.gender || undefined,
        dateOfBirth: f.dob || null,
        ageYears: !f.dob && f.age !== '' ? Number(f.age) : null,
      })
      // 0267: the other name is saved on its own, and counted with the rest.
      const akaChanged = f.aka.trim() !== (summary.also_known_as ?? '')
      if (akaChanged) await setAlsoKnownAs(businessId, memberId, f.aka)
      const n = r.changed + (akaChanged ? 1 : 0)
      setMsg(n === 0 ? 'Nothing changed.' : `Saved ${n} change${n === 1 ? '' : 's'}.`)
      setOpen(false); onSaved()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  if (!open) return (
    <div style={{ marginTop: 4, fontSize: 12.5 }}>
      <button onClick={start} style={{ color: '#0f6b4a', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline', padding: 0, fontSize: 12.5 }}>
        {locked ? (lockGender && lockDob ? 'Edit other name' : 'Edit other details') : 'Edit name, age, gender or other name'}
      </button>
      {msg && <span style={{ marginLeft: 8, color: BIZ.green }}>{msg}</span>}
    </div>
  )
  return (
    <div style={{ marginTop: 8, padding: 12, borderRadius: 10, background: '#f6faf8', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {!locked && <input style={{ ...input, flex: '2 1 220px' }} placeholder="Full name" value={f.name} maxLength={80} onChange={e => setF({ ...f, name: e.target.value })} aria-label="Full name" />}
        <input style={{ ...input, flex: '2 1 200px' }} placeholder="Also known as (maiden name)" value={f.aka} maxLength={80} onChange={e => setF({ ...f, aka: e.target.value })} aria-label="Also known as" />
        {!lockGender && <select style={{ ...input, flex: '0 1 120px' }} value={f.gender} onChange={e => setF({ ...f, gender: e.target.value })} aria-label="Gender">
          <option value="">Gender</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option>
        </select>}
      </div>
      {!lockDob && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input style={{ ...input, flex: '0 1 90px' }} placeholder="Age" inputMode="numeric" value={f.age} disabled={!!f.dob}
          onChange={e => setF({ ...f, age: e.target.value.replace(/\D/g, '').slice(0, 3) })} aria-label="Age in years" />
        <span style={{ fontSize: 12, color: BIZ.muted }}>or date of birth</span>
        <input type="date" style={{ ...input, flex: '0 1 160px' }} value={f.dob} onChange={e => setF({ ...f, dob: e.target.value })} aria-label="Date of birth" />
      </div>}
      {locked && <div style={{ fontSize: 12, color: BIZ.muted }}>Name, date of birth and gender are confirmed by ABDM (ABHA) and cannot be changed.</div>}
      {err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button style={btn(true)} disabled={busy || f.name.trim().length < 2} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
        <button style={btn()} onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {log && log.length > 0 && (
        <details style={{ fontSize: 12, color: BIZ.muted }}>
          <summary style={{ cursor: 'pointer' }}>Changes made ({log.length})</summary>
          <ul style={{ margin: '6px 0 0', paddingLeft: 16 }}>
            {log.map((c, i) => (
              <li key={i}>{new Date(c.changed_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} — {c.field}: {c.old_value ?? '—'} → {c.new_value ?? '—'}{c.changed_by_name ? ` · ${c.changed_by_name}` : ''}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

// 0193: other numbers a patient can be reached on. The saved main number stays
// as it is (it is their WhatsApp); a second number is added here, ten digits
// checked, and search finds them by it. One added by mistake can be removed.
function OtherNumbers({ businessId, memberId }: { businessId: string; memberId: string }) {
  const [list, setList] = useState<OtherPhone[]>([])
  const [adding, setAdding] = useState(false)
  const [phone, setPhone] = useState('')
  const [label, setLabel] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => { patientPhones(businessId, memberId).then(setList).catch(() => setList([])) }, [businessId, memberId])
  useEffect(load, [load])
  const problem = phone.trim() ? phoneProblem(phone, true, true) : null
  const add = async () => {
    const p = phoneProblem(phone, true, true); if (p) { setErr(p); return }
    setBusy(true); setErr('')
    try { await addPatientPhone(businessId, memberId, phone, label); setPhone(''); setLabel(''); setAdding(false); load() }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const remove = async (o: OtherPhone) => {
    try { await removePatientPhone(businessId, o.id); load() } catch (e) { setErr((e as Error).message) }
  }
  return (
    <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 3 }}>
      {list.map(o => (
        <span key={o.id} style={{ marginRight: 10, whiteSpace: 'nowrap' }}>
          Also: +{o.phone}{o.label ? ` (${o.label})` : ''}
          <button onClick={() => remove(o)} title="Remove this number" aria-label={`Remove ${o.phone}`}
            style={{ marginLeft: 4, background: 'none', border: 'none', color: '#b3261e', cursor: 'pointer', padding: 0 }}>×</button>
        </span>
      ))}
      {!adding ? (
        <button onClick={() => setAdding(true)} style={{ color: '#0f6b4a', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline', padding: 0, fontSize: 12.5 }}>
          Add another number
        </button>
      ) : (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start', marginTop: 6 }}>
          <div>
            <input style={{ ...input, width: 170, ...(problem ? { borderColor: '#d64545' } : {}) }} placeholder="10 digits, or + country code" inputMode="tel"
              value={phone} onChange={e => setPhone(e.target.value.replace(/[^\d+ ]/g, ''))} aria-label="Another mobile number" autoFocus />
            {problem && <div style={{ fontSize: 12, color: '#b3261e', marginTop: 2, maxWidth: 260 }}>{problem}</div>}
          </div>
          <input style={{ ...input, width: 150 }} placeholder="Whose? e.g. son (optional)" value={label} maxLength={40} onChange={e => setLabel(e.target.value)} aria-label="Whose number" />
          <button style={btn(true)} disabled={busy || !!problem || !phone.trim()} onClick={add}>{busy ? 'Adding…' : 'Add'}</button>
          <button style={btn()} onClick={() => { setAdding(false); setPhone(''); setErr('') }}>Cancel</button>
        </div>
      )}
      {err && <div style={{ fontSize: 12.5, color: '#b3261e', marginTop: 3 }}>{err}</div>}
    </div>
  )
}
