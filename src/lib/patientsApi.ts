// The clinic's patient records.
//
// Reads go through patient_summary and the clinical tables directly, because
// RLS already answers "may this clinic see this patient" — every policy in 0047
// resolves through sehat_caller_owns_business(), so a query that returns
// nothing is a query about somebody else's patient. Search is an RPC because it
// spans three tables and needs the caller's businesses resolved server-side.
//
// Two rules from the migration that this file must not quietly break:
//
//   1. Recording needs the PATIENT's consent, recorded against them. The toggle
//      lives in the doctor's UI but the permission is not the doctor's to give,
//      so grantRecordingConsent writes a patient_consents row and the database
//      re-checks it on every insert. Turning the toggle on without that call
//      fails at the trigger, by design.
//
//   2. A machine transcript is a draft. confirmTranscript is the only path from
//      draft to record, and it is what a prescription may later be built from —
//      never transcript_draft.

import { supabase } from './supabase'
import { activeConfig } from './env'

export interface PatientSearchResult {
  /** 0267: another name they go by — a maiden name. */
  also_known_as?: string | null
  patient_member_id: string
  business_id: string
  full_name: string
  relation: string
  phone: string
  age_years: number | null
  gender: string | null
  mrn: string | null
  last_seen_at: string | null
  visit_count: number
}

export interface PatientSummary {
  /** 0267: another name they go by — a maiden name. */
  also_known_as?: string | null
  patient_member_id: string
  business_id: string
  full_name: string
  relation: string
  gender: string | null
  age_years: number | null
  date_of_birth: string | null
  blood_group: string | null
  abha_number: string | null
  /** 0287 */
  abha_address?: string | null
  /** 0287: set when ABDM itself confirmed the ABHA; typed in by staff is null. */
  abha_verified_at?: string | null
  phone: string
  lang: string | null
  pin_code: string | null
  area: string | null
  mrn: string | null
  source: string
  first_seen_at: string
  last_seen_at: string | null
  visit_count: number
  visits_here: number
  allergies: string[] | null
  conditions: string[] | null
  next_follow_up: string | null
  recording_consent: boolean
}

export interface Visit {
  id: string
  visit_date: string | null
  visit_type: string
  chief_complaint: string | null
  diagnosis: string | null
  icd10_code: string | null
  advice: string | null
  follow_up_due: string | null
  practitioner_id: string | null
  appointment_id: string | null
  notes: string | null
  created_at: string
  /** 0182: who recorded it (stamped by the database). */
  created_by?: string | null
}

export interface Vital {
  id: string
  recorded_at: string
  bp_systolic: number | null
  bp_diastolic: number | null
  pulse: number | null
  temperature_c: number | null
  weight_kg: number | null
  height_cm: number | null
  spo2: number | null
  blood_sugar_mg_dl: number | null
  blood_sugar_type: string | null
  notes: string | null
}

export interface Allergy {
  id: string
  substance: string
  category: string | null
  reaction: string | null
  severity: 'mild' | 'moderate' | 'severe' | null
  is_active: boolean
  noted_on: string | null
}

export interface Condition {
  id: string
  condition: string
  icd10_code: string | null
  status: 'active' | 'resolved' | 'inactive'
  onset_date: string | null
  notes: string | null
}

export interface Medication {
  id: string
  drug_name: string
  strength: string | null
  dosage: string | null
  duration: string | null
  instructions: string | null
  is_current: boolean
  started_on: string | null
}

/**
 * One clinical record that matched a diagnosis search.
 *
 * A row per RECORD, not per patient: the caller is chasing follow-ups, so the
 * event and its date are the point. `source` says which clinical act it came
 * from and `matched_field` which column matched, so the UI can say "procedure"
 * rather than implying everything found was a diagnosis.
 */
export interface DiagnosisSearchResult {
  patient_member_id: string
  business_id: string
  full_name: string
  phone: string | null
  age_years: number | null
  gender: string | null
  mrn: string | null
  source: 'visit' | 'condition' | 'admission' | 'discharge' | 'prescription'
  source_id: string
  matched_field: string
  matched_text: string | null
  icd10_code: string | null
  event_date: string | null
  follow_up_date: string | null
}

const oops = (e: { message: string } | null) => { if (e) throw new Error(e.message) }

// ── Finding somebody ────────────────────────────────────────────────────────

/** 0356: a ready-made list — 'returning' (two or more visits) or 'lapsed' (not seen for six months). */
export async function patientSegment(businessId: string, segment: 'returning' | 'lapsed'): Promise<PatientSearchResult[]> {
  const { data, error } = await supabase.rpc('sehat_patient_segment', { p_business: businessId, p_segment: segment })
  oops(error)
  return (data ?? []) as PatientSearchResult[]
}

/** Name, phone or file number, across this caller's own clinics. */
export async function searchPatients(query: string, businessId?: string): Promise<PatientSearchResult[]> {
  const q = query.trim()
  if (q.length < 2) return []          // one character matches most of the register
  const { data, error } = await supabase.rpc('sehat_search_patients', {
    p_query: q,
    ...(businessId ? { p_business: businessId } : {}),
  })
  oops(error)
  return (data ?? []) as PatientSearchResult[]
}

/**
 * Find patients by what they were treated for — diagnosis, condition, ICD-10
 * code or procedure — across visits, the problem list, admissions, discharge
 * summaries and prescriptions.
 *
 * Answers "who did I operate on that needs seeing again?", which the name
 * search cannot. Clinical staff only: the RPC is gated on
 * sehat_caller_is_clinical, so reception gets an empty list rather than an
 * error, and the caller does not need to pre-check the role.
 */
export async function searchByDiagnosis(
  query: string,
  businessId: string,
  opts: { from?: string | null; to?: string | null; followUpOnly?: boolean } = {},
): Promise<DiagnosisSearchResult[]> {
  const q = query.trim()
  if (q.length < 2) return []          // same floor as the name search
  const { data, error } = await supabase.rpc('sehat_search_by_diagnosis', {
    p_query: q,
    p_business: businessId,
    p_from: opts.from ?? null,
    p_to: opts.to ?? null,
    p_follow_up_only: opts.followUpOnly ?? false,
  })
  oops(error)
  // Logged server-side rather than here: a bulk query for everyone with a given
  // disease is the one that gets asked about later, and a log the client can
  // forget to write is not a log.
  void supabase.rpc('sehat_log_diagnosis_search', { p_business: businessId, p_query: q })
    .then(() => undefined, () => undefined)
  return (data ?? []) as DiagnosisSearchResult[]
}

export async function getPatientSummary(memberId: string, businessId: string): Promise<PatientSummary | null> {
  const { data, error } = await supabase
    .from('patient_summary').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .maybeSingle()
  oops(error)
  return (data as PatientSummary) ?? null
}

// ── The record ──────────────────────────────────────────────────────────────

export async function getVisits(memberId: string, businessId: string): Promise<Visit[]> {
  const { data, error } = await supabase
    .from('patient_visits')
    .select('id,visit_date,visit_type,chief_complaint,diagnosis,icd10_code,advice,follow_up_due,practitioner_id,appointment_id,notes,created_at,created_by')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .order('visit_date', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
  oops(error)
  return (data ?? []) as Visit[]
}

export async function getVitals(memberId: string, businessId: string): Promise<Vital[]> {
  const { data, error } = await supabase
    .from('patient_vitals').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .order('recorded_at', { ascending: false }).limit(50)
  oops(error)
  return (data ?? []) as Vital[]
}

export async function getAllergies(memberId: string, businessId: string): Promise<Allergy[]> {
  const { data, error } = await supabase
    .from('patient_allergies').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .order('is_active', { ascending: false }).order('created_at', { ascending: false })
  oops(error)
  return (data ?? []) as Allergy[]
}

export async function getConditions(memberId: string, businessId: string): Promise<Condition[]> {
  const { data, error } = await supabase
    .from('patient_conditions').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .order('status').order('created_at', { ascending: false })
  oops(error)
  return (data ?? []) as Condition[]
}

export async function getMedications(memberId: string, businessId: string): Promise<Medication[]> {
  const { data, error } = await supabase
    .from('patient_medications').select('*')
    .eq('patient_member_id', memberId).eq('business_id', businessId)
    .order('is_current', { ascending: false }).order('started_on', { ascending: false })
  oops(error)
  return (data ?? []) as Medication[]
}

// ── Writing ─────────────────────────────────────────────────────────────────

export interface NewVisit {
  visitType?: string
  chiefComplaint?: string
  diagnosis?: string
  advice?: string
  followUpDue?: string | null
  notes?: string
  practitionerId?: string | null
  appointmentId?: string | null
}

export async function addVisit(memberId: string, businessId: string, v: NewVisit): Promise<string> {
  const { data, error } = await supabase.from('patient_visits').insert({
    patient_member_id: memberId,
    business_id: businessId,
    visit_date: new Date().toISOString().slice(0, 10),
    visit_type: v.visitType ?? 'opd',
    chief_complaint: v.chiefComplaint || null,
    diagnosis: v.diagnosis || null,
    advice: v.advice || null,
    follow_up_due: v.followUpDue || null,
    notes: v.notes || null,
    practitioner_id: v.practitionerId ?? null,
    appointment_id: v.appointmentId ?? null,
  }).select('id').single()
  oops(error)
  return (data as { id: string }).id
}

/** 0182: complete a visit already made — from the queue's Consult, or a correction. */
export async function updateVisit(visitId: string, v: { chiefComplaint?: string; diagnosis?: string; advice?: string; followUpDue?: string | null }) {
  const { error } = await supabase.from('patient_visits').update({
    chief_complaint: v.chiefComplaint?.trim() || null,
    diagnosis: v.diagnosis?.trim() || null,
    advice: v.advice?.trim() || null,
    follow_up_due: v.followUpDue || null,
    updated_at: new Date().toISOString(),
  }).eq('id', visitId)
  oops(error)
}

/** Names of everyone on this clinic's staff, for "by whom" lines. */
export async function staffNames(businessId: string): Promise<Record<string, string>> {
  const { data } = await supabase.from('business_practitioners')
    .select('practitioner_id, practitioners(full_name)').eq('business_id', businessId)
  const out: Record<string, string> = {}
  for (const r of (data ?? []) as unknown as { practitioner_id: string; practitioners: { full_name: string | null } | null }[]) {
    if (r.practitioners?.full_name) out[r.practitioner_id] = r.practitioners.full_name
  }
  return out
}

export async function addVital(memberId: string, businessId: string, v: Partial<Vital> & { visit_id?: string }) {
  const { error } = await supabase.from('patient_vitals').insert({
    patient_member_id: memberId, business_id: businessId, ...v,
  })
  oops(error)
}

export async function addAllergy(
  memberId: string, businessId: string,
  a: { substance: string; category?: string; reaction?: string; severity?: string },
) {
  const { error } = await supabase.from('patient_allergies').insert({
    patient_member_id: memberId, business_id: businessId,
    substance: a.substance, category: a.category || null,
    reaction: a.reaction || null, severity: a.severity || null,
  })
  oops(error)
}

export async function addCondition(
  memberId: string, businessId: string,
  c: { condition: string; icd10_code?: string; onset_date?: string; notes?: string },
) {
  const { error } = await supabase.from('patient_conditions').insert({
    patient_member_id: memberId, business_id: businessId,
    condition: c.condition, icd10_code: c.icd10_code || null,
    onset_date: c.onset_date || null, notes: c.notes || null,
  })
  oops(error)
}

/**
 * Medical history offered as one tap when it is first taken — the long-term
 * illnesses and past procedures a doctor asks every new patient about. Anything
 * else is typed. Kept as patient_conditions, with "since when" in the notes.
 */
export const HISTORY_SUGGESTIONS = [
  'High blood pressure', 'Diabetes', 'Heart disease', 'Heart stent', 'Bypass surgery', 'Stroke', 'Asthma / COPD',
  'Thyroid', 'Kidney disease', 'Epilepsy', 'Tuberculosis (past)', 'Cancer', 'Blood thinner use', 'Previous surgery', 'Pregnancy',
]

/** Take an entry off the history (entered by mistake, or no longer true). Kept on file as resolved. */
export async function resolveCondition(id: string) {
  const { data, error } = await supabase.from('patient_conditions')
    .update({ status: 'resolved', resolved_date: new Date().toISOString().slice(0, 10) }).eq('id', id).select('id')
  oops(error)
  if (!data?.length) throw new Error('You cannot change this patient\'s history.')
}

export async function addMedication(
  memberId: string, businessId: string,
  m: { drug_name: string; strength?: string; dosage?: string; duration?: string; instructions?: string; visit_id?: string },
) {
  const { error } = await supabase.from('patient_medications').insert({
    patient_member_id: memberId, business_id: businessId,
    drug_name: m.drug_name, strength: m.strength || null, dosage: m.dosage || null,
    duration: m.duration || null, instructions: m.instructions || null,
    visit_id: m.visit_id ?? null,
  })
  oops(error)
}

export async function stopMedication(id: string) {
  const { error } = await supabase.from('patient_medications')
    .update({ is_current: false, stopped_on: new Date().toISOString().slice(0, 10) })
    .eq('id', id)
  oops(error)
}

// ── Consent, and the recording that depends on it ───────────────────────────

/**
 * Record that the patient agreed to be recorded.
 *
 * `basis` is what actually happened in the room — "asked and agreed verbally,
 * 19 Aug" or a signed form's serial. It is stored because consent you cannot
 * evidence is consent you cannot defend, which is the same reasoning
 * patient_consents was built with in 0004.
 */
export async function grantRecordingConsent(
  memberId: string, businessId: string, basis: string, recordedBy?: string,
): Promise<string> {
  const { data, error } = await supabase.from('patient_consents').insert({
    patient_member_id: memberId,
    business_id: businessId,
    purpose: 'recording',
    channel: 'in_person',
    action: 'granted',
    basis,
    recorded_by: recordedBy ?? null,
  }).select('id').single()
  oops(error)
  return (data as { id: string }).id
}

/** Withdrawal is a newer row, never a deletion — the log is the evidence. */
export async function withdrawRecordingConsent(memberId: string, businessId: string, basis = 'withdrawn by patient') {
  const { error } = await supabase.from('patient_consents').insert({
    patient_member_id: memberId, business_id: businessId,
    purpose: 'recording', channel: 'in_person', action: 'withdrawn', basis,
  })
  oops(error)
}

export async function hasRecordingConsent(memberId: string, businessId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('sehat_has_consent', {
    p_member: memberId, p_purpose: 'recording', p_business: businessId,
  })
  oops(error)
  return Boolean(data)
}

/** The consent row a recording will cite. Null when there is nothing live. */
export async function liveRecordingConsentId(memberId: string, businessId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('patient_consents')
    .select('id,action')
    .eq('patient_member_id', memberId).eq('purpose', 'recording')
    .order('created_at', { ascending: false }).limit(1)
  oops(error)
  const top = (data ?? [])[0] as { id: string; action: string } | undefined
  return top && top.action === 'granted' ? top.id : null
}

export interface Recording {
  id: string
  visit_id: string
  status: 'recording' | 'transcribing' | 'draft' | 'confirmed' | 'discarded' | 'failed'
  started_at: string
  ended_at: string | null
  duration_seconds: number | null
  transcript_draft: string | null
  transcript_confirmed: string | null
  transcript_engine: string | null
  audio_deleted_at: string | null
}

/** One recording by its own id — what the recorder needs after transcription. */
export async function getRecording(id: string): Promise<Recording | null> {
  const { data, error } = await supabase
    .from('consultation_recordings')
    .select('id,visit_id,status,started_at,ended_at,duration_seconds,transcript_draft,transcript_confirmed,transcript_engine,audio_deleted_at')
    .eq('id', id).maybeSingle()
  oops(error)
  return (data as Recording) ?? null
}

/**
 * Open a recording against a visit.
 *
 * Throws if consent is missing or withdrawn — the check is a database trigger,
 * so this cannot be bypassed by calling the table directly from elsewhere.
 */
export async function startRecording(
  visitId: string, memberId: string, businessId: string, practitionerId?: string | null,
): Promise<string> {
  const consentId = await liveRecordingConsentId(memberId, businessId)
  if (!consentId) {
    throw new Error('This patient has not agreed to be recorded. Ask first, then turn recording on.')
  }
  const { data, error } = await supabase.from('consultation_recordings').insert({
    visit_id: visitId,
    patient_member_id: memberId,
    business_id: businessId,
    practitioner_id: practitionerId ?? null,
    consent_id: consentId,
    status: 'recording',
  }).select('id').single()
  oops(error)
  return (data as { id: string }).id
}

export async function stopRecording(recordingId: string, durationSeconds?: number) {
  const { error } = await supabase.from('consultation_recordings').update({
    status: 'transcribing',
    ended_at: new Date().toISOString(),
    duration_seconds: durationSeconds ?? null,
  }).eq('id', recordingId)
  oops(error)
}

/**
 * The only path from what a machine heard to what the record says.
 *
 * The doctor's confirmed text is stored separately from the draft, so the two
 * can always be told apart afterwards. Nothing downstream — a prescription, an
 * emailed summary — may read transcript_draft.
 */
export async function confirmTranscript(recordingId: string, confirmedText: string, practitionerId?: string | null) {
  const { error } = await supabase.from('consultation_recordings').update({
    status: 'confirmed',
    transcript_confirmed: confirmedText,
    confirmed_by: practitionerId ?? null,
    confirmed_at: new Date().toISOString(),
  }).eq('id', recordingId)
  oops(error)
}

export async function getRecordings(visitId: string): Promise<Recording[]> {
  const { data, error } = await supabase
    .from('consultation_recordings')
    .select('id,visit_id,status,started_at,ended_at,duration_seconds,transcript_draft,transcript_confirmed,transcript_engine,audio_deleted_at')
    .eq('visit_id', visitId).order('started_at', { ascending: false })
  oops(error)
  return (data ?? []) as Recording[]
}

// ── Capturing the consultation ──────────────────────────────────────────────

const AUDIO_BUCKET = 'consultation-audio'

/**
 * Is recording even possible here?
 *
 * getUserMedia needs a secure context, so this is false on plain http — worth
 * checking before offering a button that cannot work.
 */
export const canRecord = (): boolean =>
  typeof navigator !== 'undefined'
  && !!navigator.mediaDevices?.getUserMedia
  && typeof MediaRecorder !== 'undefined'

/**
 * A live consultation capture.
 *
 * Kept deliberately small: start, stop, and the stream handle so the
 * microphone can be released. Everything after the blob — upload, transcribe —
 * is a separate step, so a failure there never costs the recording.
 */
export interface LiveRecording {
  stop: () => Promise<Blob>
  /** Release the microphone without keeping anything. */
  cancel: () => void
}

export async function startMicrophone(): Promise<LiveRecording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
  })
  // opus in webm is what every current browser can produce and what speech
  // recognition services accept; falling back to the default keeps Safari working.
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus' : ''
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
  const chunks: BlobPart[] = []
  recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data) }
  recorder.start(1000)   // flush every second, so a crash loses a second not an hour

  const release = () => stream.getTracks().forEach(t => t.stop())

  return {
    stop: () => new Promise<Blob>((resolve) => {
      recorder.onstop = () => { release(); resolve(new Blob(chunks, { type: mime || 'audio/webm' })) }
      recorder.stop()
    }),
    cancel: () => { try { recorder.stop() } catch { /* already stopped */ } release() },
  }
}

/**
 * Put the audio where the edge function can read it.
 *
 * The path starts with the business id because the storage policy reads it —
 * the same convention as patient documents, and for the same reason.
 */
export async function uploadConsultationAudio(
  recordingId: string, businessId: string, audio: Blob,
): Promise<string> {
  const path = `${businessId}/${recordingId}.webm`
  const { error } = await supabase.storage.from(AUDIO_BUCKET)
    .upload(path, audio, { contentType: audio.type || 'audio/webm', upsert: true })
  if (error) throw new Error(error.message)

  await supabase.from('consultation_recordings')
    .update({ audio_path: path, status: 'transcribing' })
    .eq('id', recordingId)
  return path
}

const callTranscriber = async (body: Record<string, unknown>) => {
  const { url, anon } = activeConfig()
  if (!url || !anon) throw new Error('Not configured for transcription.')
  // The session token, not the anon key: the function reads the recording as
  // this user, so it only ever transcribes the clinic's own.
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Please sign in again to transcribe this.')
  const res = await fetch(`${url}/functions/v1/transcribe-consultation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`, apikey: anon },
    body: JSON.stringify(body),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out.error ?? 'That did not work.')
  return out
}

/** Turn the uploaded audio into a draft the doctor will correct. */
export async function requestTranscription(recordingId: string) {
  return callTranscriber({ action: 'transcribe', recordingId }) as Promise<{ characters: number }>
}

export interface MedicineSuggestion {
  drug_name: string
  strength: string
  dosage: string
  duration: string
  instructions: string
  /** The phrase this was read from, so the doctor can check the reading. */
  verbatim: string
  /** The model was unsure. Shown, never hidden. */
  uncertain: boolean
}

/**
 * Read medicines out of the CONFIRMED note.
 *
 * Only ever called after confirmTranscript. The edge function refuses anything
 * else, and 0048 refuses to build a prescription from an unconfirmed recording
 * — the same rule enforced twice, on purpose.
 */
export async function requestMedicineSuggestions(recordingId: string) {
  return callTranscriber({ action: 'suggest', recordingId }) as Promise<{
    configured: boolean
    suggestions?: { medicines: MedicineSuggestion[]; advice: string; follow_up: string }
  }>
}

/** Delete the audio now that the note is signed. Best effort — swept anyway. */
export async function discardConsultationAudio(recordingId: string, businessId: string) {
  await supabase.storage.from(AUDIO_BUCKET)
    .remove([`${businessId}/${recordingId}.webm`]).catch(() => undefined)
  await supabase.from('consultation_recordings')
    .update({ audio_deleted_at: new Date().toISOString(), audio_path: null })
    .eq('id', recordingId)
}

// ── The audit trail ─────────────────────────────────────────────────────────

/**
 * Note that somebody opened a record.
 *
 * Deliberately not awaited by callers: a failed log line must never stop a
 * doctor reading a chart in front of a patient. It is append-only in the
 * database, so nothing here can rewrite history either.
 */
export function logAccess(
  businessId: string, memberId: string | null,
  action: 'search' | 'view' | 'create' | 'update' | 'export' | 'email' | 'print',
  detail?: string,
) {
  void supabase.from('patient_record_access').insert({
    business_id: businessId,
    patient_member_id: memberId,
    action,
    detail: detail ?? null,
  }).then(() => undefined, () => undefined)
}

// ── Registering a walk-in ───────────────────────────────────────────────────
//
// Until 0063 a patient could only exist by having booked: the appointment
// trigger was the single way in, and a clinic could not write down somebody who
// walked through the door. In Indian OPD that is most of the day.
//
// One RPC rather than three inserts, because registering one person touches
// patients, patient_members and business_patients, and getting it wrong
// produces a second record for someone already on the list — so the allergy
// noted last month is not on the chart the doctor opens today.

export interface NewPatient {
  /** 10 digits as typed at the counter; the server normalises to 91XXXXXXXXXX. */
  phone: string
  fullName: string
  /** Who they are to the phone's owner. 'self' for the owner themselves. */
  relation?: string
  gender?: string
  ageYears?: number | null
  dateOfBirth?: string | null
  bloodGroup?: string | null
  /** The clinic's own file number, if they keep one. */
  mrn?: string
  /** Where they live, 6 digits. Optional; feeds "patients by area" (0111). */
  pinCode?: string
  /** 0258: the returning patient picked at the counter — the visit goes on
   *  this record whatever spelling or which of their numbers was typed. */
  memberId?: string | null
  /** 0267: a maiden name or other name to find them by. */
  alsoKnownAs?: string
}

/**
 * Register a patient at the front desk. Returns their patient_member_id.
 *
 * Safe to call for somebody already on the list: same phone AND same name is
 * treated as the same person returning, and only blank fields are filled in —
 * a doctor's earlier entry outranks a hurried one at the counter.
 */
export async function registerPatient(businessId: string, p: NewPatient): Promise<string> {
  const { data, error } = await supabase.rpc('sehat_register_patient', {
    p_business: businessId,
    p_phone: p.phone,
    p_full_name: p.fullName,
    p_relation: p.relation || 'self',
    p_gender: p.gender || null,
    p_age_years: p.ageYears ?? null,
    p_date_of_birth: p.dateOfBirth || null,
    p_blood_group: p.bloodGroup || null,
    p_mrn: p.mrn || null,
    p_source: 'walk_in',
    p_pin_code: p.pinCode || null,
    p_member: p.memberId || null,
  })
  if (error) throw new Error(error.message)
  if (p.alsoKnownAs?.trim()) await setAlsoKnownAs(businessId, data as string, p.alsoKnownAs)
  return data as string
}

/**
 * 2 Nov 2026: a patient put on the clinic's list for WhatsApp messages — typed in
 * or from an Excel sheet — with no visit. Source 'import', so no automatic
 * welcome message goes out (wa_auto triggers skip imports). Works without the
 * OPD software: sehat_register_patient asks only that the caller runs the clinic.
 */
export async function addListPatient(businessId: string, p: { fullName: string; phone: string; pinCode?: string }): Promise<string> {
  const { data, error } = await supabase.rpc('sehat_register_patient', {
    p_business: businessId, p_phone: p.phone, p_full_name: p.fullName,
    p_relation: 'self', p_source: 'import', p_pin_code: p.pinCode || null,
  })
  if (error) throw new Error(error.message)
  return data as string
}

/** 0267: set or clear the other name a patient goes by. Logged like any correction. */
export async function setAlsoKnownAs(businessId: string, memberId: string, name: string) {
  const { error } = await supabase.rpc('sehat_set_also_known_as', { p_business: businessId, p_member: memberId, p_name: name.trim() || null })
  if (error) throw new Error(error.message)
}

/** 0183: the patient's address (on the family's account). */
export async function setPatientAddress(businessId: string, memberId: string, address: string, city?: string, pinCode?: string) {
  const { error } = await supabase.rpc('sehat_set_patient_address', {
    p_business: businessId, p_member: memberId, p_address: address, p_city: city || null, p_pin_code: pinCode || null,
  })
  if (error) throw new Error(error.message)
}

// ── What this speciality actually examines ──────────────────────────────────
//
// A visit carries chief_complaint, diagnosis and advice, all free text, and
// vitals has fixed columns for BP and weight. That is a general physician's
// consultation and nobody else's. An eye doctor's finding IS the refraction;
// a dentist's is a chart of thirty-two teeth.
//
// Fields are defined per speciality in the database (0066), so a new speciality
// is rows rather than a release. `sites` is what makes one mechanism carry a
// pair, a chart and a scalar: 'R'/'L' for eyes, FDI numbers for teeth, null for
// everything else.

export interface SpecialityField {
  id: string
  speciality: string
  section: string | null
  code: string
  label: string
  kind: 'number' | 'text' | 'select' | 'boolean'
  unit: string | null
  options: string[] | null
  /** null = one value. Otherwise the field repeats once per site. */
  sites: string[] | null
  min_value: number | null
  max_value: number | null
  help: string | null
  sort_order: number
}

export interface Finding {
  field_code: string
  site: string | null
  value_num: number | null
  value_text: string | null
  unit: string | null
  label?: string | null
  section?: string | null
  visit_date?: string
}

/** The examination form for one speciality. Empty for specialities not yet defined. */
export async function getSpecialityFields(speciality: string): Promise<SpecialityField[]> {
  const { data, error } = await supabase
    .from('speciality_fields').select('*')
    .eq('speciality', speciality).eq('is_active', true)
    .order('sort_order')
  oops(error)
  return (data ?? []) as SpecialityField[]
}

export async function getFindings(visitId: string): Promise<Finding[]> {
  const { data, error } = await supabase
    .from('visit_findings_detail').select('*')
    .eq('visit_id', visitId).order('sort_order')
  oops(error)
  return (data ?? []) as Finding[]
}

/**
 * The whole examination in one call.
 *
 * Replaces the visit's findings wholesale rather than diffing: a refraction is
 * eight fields across two eyes, and a half-saved one is worse than none.
 * Blanks are dropped server-side, so an unexamined tooth stays distinguishable
 * from a sound one.
 */
export async function saveFindings(
  visitId: string, speciality: string,
  findings: { code: string; site?: string | null; num?: string | null; text?: string | null }[],
  recordedBy?: string | null,
): Promise<number> {
  const { data, error } = await supabase.rpc('sehat_save_findings', {
    p_visit_id: visitId,
    p_speciality: speciality,
    p_findings: findings,
    p_recorded_by: recordedBy ?? null,
  })
  oops(error)
  return Number(data ?? 0)
}

/** One field's history for a patient — what a refraction is actually for. */
export async function getFindingSeries(
  memberId: string, fieldCode: string,
): Promise<Finding[]> {
  const { data, error } = await supabase
    .from('visit_findings_detail').select('*')
    .eq('patient_member_id', memberId).eq('field_code', fieldCode)
    .order('recorded_at', { ascending: false }).limit(20)
  oops(error)
  return (data ?? []) as Finding[]
}

/**
 * Which speciality this doctor practises.
 *
 * Read from the practitioner rather than the clinic: a hospital has an eye
 * surgeon and a dentist, and the examination form has to follow whoever is
 * holding the consultation, not the building they are in.
 */
export async function getPractitionerSpeciality(practitionerId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('practitioners').select('speciality').eq('id', practitionerId).maybeSingle()
  if (error) return null
  return (data?.speciality as string) ?? null
}

// ── 0193: corrections and the register ─────────────────────────────────────

/** Correct a patient's name, gender, age / date of birth or phone. Any staff
 *  member at the clinic; every change is logged with who made it. A phone
 *  another household already has moves this one person into that household. */
export async function updatePatientDetails(businessId: string, memberId: string, d: {
  fullName?: string; gender?: string; ageYears?: number | null; dateOfBirth?: string | null; phone?: string
}): Promise<{ changed: number; moved_household: boolean; household_size: number }> {
  const { data, error } = await supabase.rpc('sehat_update_patient_details', {
    p_business: businessId, p_member: memberId,
    p_full_name: d.fullName ?? null, p_gender: d.gender ?? null, p_age_years: d.ageYears ?? null,
    p_date_of_birth: d.dateOfBirth || null, p_phone: d.phone ?? null,
  })
  oops(error)
  return data as { changed: number; moved_household: boolean; household_size: number }
}

/** Who else is on this person's phone number — a correction changes it for them too. */
export async function patientHousehold(businessId: string, memberId: string): Promise<{ phone: string; others: string[] }> {
  const { data, error } = await supabase.rpc('sehat_patient_household', { p_business: businessId, p_member: memberId })
  oops(error)
  return (data ?? { phone: '', others: [] }) as { phone: string; others: string[] }
}

export interface DetailChange { field: string; old_value: string | null; new_value: string | null; changed_by_name: string | null; changed_at: string }
export async function patientDetailChanges(businessId: string, memberId: string): Promise<DetailChange[]> {
  const { data, error } = await supabase.rpc('sehat_patient_detail_changes', { p_business: businessId, p_member: memberId })
  oops(error)
  return (data ?? []) as DetailChange[]
}

export type RegisterKind = 'visits' | 'patients' | 'new' | 'returning' | 'admissions' | 'follow_ups' | 'missed' | 'all'
export interface RegisterRow {
  on_date: string | null; kind: string; patient_member_id: string; full_name: string; phone: string | null; mrn: string | null
  age_years: number | null; gender: string | null; pin_code: string | null; city: string | null
  practitioner_id: string | null; doctor: string | null; visit_id: string | null
  chief_complaint: string | null; diagnosis: string | null; follow_up_due: string | null
  first_seen: string | null; visits_total: number
}
/** Who came when (0193) — the people behind every number on the Patient report
 *  and My practice, counted the same way. */
export async function visitRegister(businessId: string, o: {
  from?: string | null; to?: string | null; doctorId?: string | null; query?: string; kind?: RegisterKind
}): Promise<RegisterRow[]> {
  const { data, error } = await supabase.rpc('sehat_visit_register', {
    p_business: businessId, p_from: o.from ?? null, p_to: o.to ?? null,
    p_doctor: o.doctorId ?? null, p_query: o.query?.trim() || null, p_kind: o.kind ?? 'visits',
  })
  oops(error)
  return (data ?? []) as RegisterRow[]
}

/** 0193: other numbers a patient can be reached on. The saved main number is
 *  never edited — another is added instead. */
export interface OtherPhone { id: string; phone: string; label: string | null; added_by_name: string | null; created_at: string }
export async function patientPhones(businessId: string, memberId: string): Promise<OtherPhone[]> {
  const { data, error } = await supabase.rpc('sehat_patient_phones', { p_business: businessId, p_member: memberId })
  oops(error)
  return (data ?? []) as OtherPhone[]
}
export async function addPatientPhone(businessId: string, memberId: string, phone: string, label: string): Promise<void> {
  const { error } = await supabase.rpc('sehat_add_patient_phone', { p_business: businessId, p_member: memberId, p_phone: phone, p_label: label || null })
  oops(error)
}
export async function removePatientPhone(businessId: string, id: string): Promise<void> {
  const { error } = await supabase.rpc('sehat_remove_patient_phone', { p_business: businessId, p_id: id })
  oops(error)
}
