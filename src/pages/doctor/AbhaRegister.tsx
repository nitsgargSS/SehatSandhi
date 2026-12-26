import { useState } from 'react'
import { BIZ } from '../business/shared'
import { abhaMatch, abhaSave, type AbhaDetailFields, type AbhaMatch, type AbhaProfile } from '../../lib/abdmApi'
import { registerPatient } from '../../lib/patientsApi'
import AbhaLink from './AbhaLink'
import AbhaCardView from './AbhaCardView'
import AbhaCompare from './AbhaCompare'
import AbhaCreate from './AbhaCreate'
import { GuardianConfirm } from './Guardian'
import { isUnder18, type Guardian } from '../../../supabase/functions/_shared/abdm/guardian'
import AbhaDetails, { AbhaPhoto, detailsFrom } from './AbhaDetails'

// 0359: register a patient from their ABHA. ABDM confirms who they are (OTP); then:
//   1. already registered here with this ABHA → open that record, never a second one;
//   2. looks like an existing patient (name + mobile or date of birth) → staff choose to link;
//   3. nobody → a new patient, filled from ABDM (name, date of birth and gender cannot be edited).
// This is NHA's returning-patient rule (CRT_ABHA_116) and the "no duplicate" rule (VRFY_ABHA_308).

const box: React.CSSProperties = { marginTop: 8, padding: 14, borderRadius: 10, background: '#f6faf8', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 10, maxWidth: 640 }
const input: React.CSSProperties = { padding: '8px 11px', borderRadius: 8, border: `1px solid ${BIZ.border}`, fontSize: 14 }
const primary = (off: boolean): React.CSSProperties => ({ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#0f6b4a', color: '#fff', fontWeight: 700, cursor: off ? 'default' : 'pointer', opacity: off ? .55 : 1 })
const ghost: React.CSSProperties = { padding: '8px 14px', borderRadius: 8, border: `1px solid ${BIZ.border}`, background: '#fff', cursor: 'pointer' }

const gender = (g: string) => ({ M: 'male', F: 'female', O: 'other' } as Record<string, string>)[g?.toUpperCase()] ?? ''
const isoDob = (dob: string) => { const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(dob); return m ? `${m[3]}-${m[2]}-${m[1]}` : null }

export default function AbhaRegister({ businessId, onOpenPatient, onCancel }: {
  businessId: string; onOpenPatient: (memberId: string) => void; onCancel: () => void
}) {
  const [got, setGot] = useState<{ txnId: string; profile: AbhaProfile; linkedTo: { memberId: string; name: string } | null } | null>(null)
  const [match, setMatch] = useState<AbhaMatch | null>(null)
  const [mobile, setMobile] = useState('')
  const [confirmed, setConfirmed] = useState<Guardian | null>(null)
  const [asked, setAsked] = useState<Guardian | null>(null)   // who consented before the OTP, if asked then
  const [newForm, setNewForm] = useState(false)
  const [details, setDetails] = useState<AbhaDetailFields | null>(null)
  const [mrn, setMrn] = useState('')
  const [matchedMobile, setMatchedMobile] = useState('')
  const [creating, setCreating] = useState<{ aadhaar?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState<{ memberId: string; text: string } | null>(null)

  const verified = async (r: { txnId: string; profile: AbhaProfile; linkedTo: { memberId: string; name: string } | null; guardian?: Guardian | null }) => {
    setAsked(r.guardian ?? null); setConfirmed(null)
    setGot(r); setErr(''); setCreating(null); setDetails(detailsFrom(r.profile))
    const known = /^[6-9][0-9]{9}$/.test(r.profile.mobile) ? r.profile.mobile : ''
    setMobile(known); setMatchedMobile(known)
    try { setMatch(await abhaMatch(businessId, r.txnId, known)) } catch (e) { setErr((e as Error).message) }
  }
  const rematch = async () => {   // after the mobile is typed, candidates can be found by mobile too
    if (!got) return
    setBusy(true); setErr('')
    try { setMatch(await abhaMatch(businessId, got.txnId, mobile, mrn)); setMatchedMobile(mobile); setNewForm(false) } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const linkTo = async (memberId: string, name: string) => {
    if (!got) return
    setBusy(true); setErr('')
    try { await abhaSave(businessId, got.txnId, memberId, details ?? undefined, confirmed); setDone({ memberId, text: `ABHA linked to ${name} and verified by ABDM ✓` }) }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const registerNew = async () => {
    if (!got) return
    setBusy(true); setErr('')
    try {
      const p = got.profile
      // CRT_ABHA_116: match again with the mobile just typed, before any new record is made.
      if (matchedMobile !== mobile) {
        const again = await abhaMatch(businessId, got.txnId, mobile, mrn)
        setMatch(again); setMatchedMobile(mobile)
        if (again.exact || again.candidates.length) { setNewForm(false); return }
      }
      const id = await registerPatient(businessId, { phone: mobile, fullName: p.name, relation: 'self', gender: gender(p.gender) || undefined, dateOfBirth: isoDob(p.dob) })
      await abhaSave(businessId, got.txnId, id, details ?? undefined, confirmed)
      setDone({ memberId: id, text: `${p.name} registered, with the ABHA linked and verified by ABDM ✓` })
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  if (!got && creating) return <AbhaCreate businessId={businessId} memberId="" patientName="" patientPhone={null} initialAadhaar={creating.aadhaar}
    onDone={onCancel} onCancel={() => setCreating(null)} onVerified={verified} />
  if (!got) return <AbhaLink businessId={businessId} memberId="" patientName="" onDone={onCancel} onCancel={onCancel} onVerified={verified} onCreate={aadhaar => setCreating({ aadhaar })} />

  if (done) return (
    <div style={box}>
      <div style={{ fontSize: 14, color: '#1f6b2c', fontWeight: 700 }}>{done.text}</div>
      {got && <AbhaCardView businessId={businessId} txnId={got.txnId} />}
      <div style={{ display: 'flex', gap: 8 }}>
        <button style={primary(false)} onClick={() => onOpenPatient(done.memberId)}>Open the patient</button>
        <button style={ghost} onClick={onCancel}>Close</button>
      </div>
    </div>
  )

  const p = got.profile
  const header = (
    <>
      <div style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink }}>ABHA confirmed by ABDM</div>
      <div style={{ padding: 12, borderRadius: 8, background: '#fff', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 3, fontSize: 13.5 }}>
        <AbhaPhoto photo={p.photo} />
        <div><b>ABHA number</b> <span style={{ fontSize: 18, fontWeight: 800 }}>{p.abhaNumber}</span></div>
        <div><b>Name</b> {p.name} · <b>Date of birth</b> {p.dob} · <b>Gender</b> {p.gender}</div>
      </div>
    </>
  )
  // Under 18: nothing is registered or linked until a parent or guardian agrees.
  const needsGuardian = isUnder18(p.dob) && !confirmed
  const guardianBox = isUnder18(p.dob) && <GuardianConfirm patient={p.name} initial={asked} onChange={setConfirmed} />
  const mrnBox = (
    <label style={{ fontSize: 12.5, color: BIZ.muted }}>Been here before? File number (MRD / UHID):
      <input style={{ ...input, marginLeft: 8, width: 130 }} maxLength={30} value={mrn} onChange={e => setMrn(e.target.value)} aria-label="File number" />
      <button style={{ ...ghost, marginLeft: 6, padding: '5px 10px' }} disabled={busy || !mrn.trim()} onClick={rematch}>Find</button>
    </label>
  )
  const errBox = err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>

  // 1. Already a patient here with this ABHA.
  const existing = match?.exact ?? (got.linkedTo ? { member_id: got.linkedTo.memberId, name: got.linkedTo.name, verified: true } : null)
  if (existing) return (
    <div style={box}>
      {header}
      <AbhaCompare memberId={existing.member_id} profile={p} />
      <AbhaCardView businessId={businessId} txnId={got.txnId} />
      {!existing.verified && guardianBox}
      {errBox}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button style={primary(false)} onClick={() => onOpenPatient(existing.member_id)}>Open {existing.name}</button>
        {!existing.verified && <button style={ghost} disabled={busy || needsGuardian} onClick={() => linkTo(existing.member_id, existing.name)}>Mark their ABHA as verified</button>}
        <button style={ghost} onClick={onCancel}>Close</button>
      </div>
    </div>
  )

  if (!match) return <div style={box}>{header}{errBox || <div style={{ fontSize: 13, color: BIZ.muted }}>Looking for an existing record…</div>}</div>

  // 3. A new patient (also reached from the candidate list).
  if (newForm || match.candidates.length === 0) return (
    <div style={box}>
      {header}
      {match.candidates.length === 0 && <div style={{ fontSize: 13, color: BIZ.muted }}>No existing record matches. A new patient will be registered from the ABHA details above.</div>}
      <label style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>Patient's mobile number <span style={{ fontWeight: 400, color: BIZ.muted }}>(for visits and WhatsApp)</span>
        <input style={{ ...input, display: 'block', marginTop: 4, width: 220 }} inputMode="numeric" maxLength={10} value={mobile} autoFocus
          onChange={e => setMobile(e.target.value.replace(/\D/g, ''))} aria-label="Mobile number" />
      </label>
      {mrnBox}
      {details && <AbhaDetails value={details} onChange={setDetails} />}
      {guardianBox}
      {errBox}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button disabled={!/^[6-9][0-9]{9}$/.test(mobile) || busy || needsGuardian} style={primary(!/^[6-9][0-9]{9}$/.test(mobile) || busy || needsGuardian)} onClick={registerNew}>{busy ? 'Registering…' : 'Register patient and link ABHA'}</button>
        {match.candidates.length > 0 && <button style={ghost} onClick={() => setNewForm(false)}>Back to matches</button>}
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )

  // 2. Possibly the same person.
  return (
    <div style={box}>
      {header}
      <div style={{ fontSize: 13.5, color: BIZ.ink }}>This may be a patient already registered here. Choose the right one to link the ABHA to their record:</div>
      <div style={{ display: 'grid', gap: 8 }}>
        {match.candidates.map(c => (
          <div key={c.member_id} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 8 }}>
            <div style={{ flex: '1 1 220px', fontSize: 13.5 }}>
              <b>{c.name}</b>{c.phone ? ` · ${c.phone}` : ''}{c.age_years != null ? ` · ${c.age_years}y` : ''}{c.gender ? ` · ${c.gender}` : ''}
              <div style={{ fontSize: 12, color: BIZ.muted }}>{[c.same_mrn ? 'same file number' : null, c.same_mobile ? 'same mobile' : null, c.same_dob ? 'same date of birth' : null, c.same_age ? 'similar age' : null].filter(Boolean).join(' · ')}</div>
            </div>
            <button style={primary(busy || needsGuardian)} disabled={busy || needsGuardian} onClick={() => linkTo(c.member_id, c.name)}>Link to this patient</button>
          </div>
        ))}
      </div>
      {details && <AbhaDetails value={details} onChange={setDetails} />}
      {guardianBox}
      <div style={{ fontSize: 12.5, color: BIZ.muted }}>Linking sets the record's name, date of birth and gender to the ABHA's.</div>
      {mrnBox}
      <label style={{ fontSize: 12.5, color: BIZ.muted }}>Know their mobile? Type it to match by mobile too:
        <input style={{ ...input, marginLeft: 8, width: 150 }} inputMode="numeric" maxLength={10} value={mobile} onChange={e => setMobile(e.target.value.replace(/\D/g, ''))} aria-label="Mobile number" />
        <button style={{ ...ghost, marginLeft: 6, padding: '5px 10px' }} disabled={busy || mobile.length !== 10} onClick={rematch}>Match again</button>
      </label>
      {errBox}
      <div style={{ display: 'flex', gap: 8 }}>
        <button style={ghost} onClick={() => setNewForm(true)}>None of these: register a new patient</button>
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}
