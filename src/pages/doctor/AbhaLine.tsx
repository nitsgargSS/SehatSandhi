import { useEffect, useState } from 'react'
import { BIZ } from '../business/shared'
import { abdmEnabled, setAbha, formatAbhaNumber, abhaPatientProfile, abhaUpdateContact, type AbhaDetailFields } from '../../lib/abdmApi'
import AbhaCreate from './AbhaCreate'
import { isUnder18 } from '../../../supabase/functions/_shared/abdm/guardian'
import AbhaLink from './AbhaLink'
import AbhaDetails, { AbhaPhoto, addressLine } from './AbhaDetails'
import { useAbhaConfirmed } from './useAbhaConfirmed'
import type { PatientSummary } from '../../lib/patientsApi'

// 0287: the patient's ABHA in their header, for a clinic with ABDM switched on.
// Any staff member links one by typing it from the patient's card or app; that
// is "not verified" until ABDM itself confirms it (OTP or scan, when the
// gateway is connected). Every change is kept with who made it (0193).

const input: React.CSSProperties = { padding: '7px 10px', borderRadius: 8, border: `1px solid ${BIZ.border}`, fontSize: 13.5 }
const link: React.CSSProperties = { color: '#0f6b4a', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline', padding: 0, fontSize: 12.5 }

export default function AbhaLine({ businessId, memberId, summary, onSaved, address }: {
  businessId: string; memberId: string; summary: PatientSummary; onSaved: () => void
  /** The record's own address line: shown until details from an ABHA take its place. */
  address: React.ReactNode
}) {
  const [contact, setContact] = useState<AbhaDetailFields | null>(null)
  const [on, setOn] = useState(false)
  const [edit, setEdit] = useState<{ number: string; address: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [creating, setCreating] = useState(false)
  const [newAadhaar, setNewAadhaar] = useState('')
  const [linking, setLinking] = useState(false)
  useEffect(() => { abdmEnabled(businessId).then(setOn).catch(() => setOn(false)) }, [businessId])
  const [kept, setKept] = useState<Awaited<ReturnType<typeof abhaPatientProfile>>>(null)
  useEffect(() => {
    setKept(null)
    if (on) abhaPatientProfile(businessId, memberId).then(setKept).catch(() => setKept(null))
  }, [on, businessId, memberId, summary.abha_verified_at, creating, linking])
  const confirmed = useAbhaConfirmed(memberId, summary.abha_verified_at)
  if (!on) return <>{address}</>

  const has = !!(summary.abha_number || summary.abha_address)
  const save = async (number: string, address: string) => {
    setBusy(true); setErr('')
    try { await setAbha(businessId, memberId, number, address); setEdit(null); onSaved() }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const digits = edit ? edit.number.replace(/\D/g, '').length : 0
  const saveContact = async () => {
    if (!contact) return
    setBusy(true); setErr('')
    try {
      await abhaUpdateContact(businessId, memberId, { mobile: contact.mobile, email: contact.email, current: contact.current ?? null })
      setKept(await abhaPatientProfile(businessId, memberId))
      setContact(null); onSaved()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  // 0358: the patient's own ABHA, created with their Aadhaar OTP.
  const minor = summary.date_of_birth ? isUnder18(summary.date_of_birth) : summary.age_years != null && summary.age_years < 18
  if (linking) return <AbhaLink patientMinor={minor} businessId={businessId} memberId={memberId} patientName={summary.full_name} initialNumber={summary.abha_number} onLinked={onSaved}
    onDone={() => { setLinking(false); onSaved() }} onCancel={() => setLinking(false)}
    onCreate={(a) => { setNewAadhaar(a ?? ''); setLinking(false); setCreating(true) }} />
  if (creating) return <AbhaCreate patientMinor={minor} onLinked={onSaved} initialAadhaar={newAadhaar} businessId={businessId} memberId={memberId} patientName={summary.full_name} patientPhone={(summary as { phone?: string | null }).phone ?? null}
    onDone={() => { setCreating(false); onSaved() }} onCancel={() => setCreating(false)} />

  // VRFY_ABHA_306 / 0386: current address, mobile and email are edited here. What ABDM sent is shown as it is.
  const contactBlock = !kept ? address : contact ? (
    <div style={{ marginTop: 8, padding: 12, borderRadius: 10, background: '#f6faf8', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 8, maxWidth: 620 }}>
      <AbhaDetails value={contact} onChange={setContact} />
      {err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button disabled={busy} onClick={saveContact} style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#0f6b4a', color: '#fff', fontWeight: 700, cursor: 'pointer', opacity: busy ? .6 : 1 }}>{busy ? 'Saving…' : 'Save'}</button>
        <button onClick={() => { setContact(null); setErr('') }} style={{ padding: '7px 14px', borderRadius: 8, border: `1px solid ${BIZ.border}`, background: '#fff', cursor: 'pointer' }}>Cancel</button>
      </div>
    </div>
  ) : (
    <div style={{ fontSize: 13, color: BIZ.muted, marginTop: 3 }}>
      <span style={{ display: 'block' }}>
        <b style={{ color: BIZ.ink }}>Current address:</b>{' '}
        {addressLine(kept.current ?? { ...kept, pinCode: kept.pin_code }) || <span style={{ color: BIZ.mutedWarm }}>No address</span>}
        {!kept.current && kept.address && ' (same as ABHA)'}
      </span>
      {kept.current && <span style={{ display: 'block' }}><b>Address from ABHA:</b> {addressLine({ ...kept, pinCode: kept.pin_code }) || 'none'}</span>}
      {(kept.mobile || kept.email) && <span style={{ display: 'block' }}>{[kept.mobile, kept.email].filter(Boolean).join(' · ')}</span>}
      <button style={link} onClick={() => { setErr(''); setContact({ address: kept.address ?? '', city: kept.city ?? '', district: kept.district ?? '',
        state: kept.state ?? '', pinCode: kept.pin_code ?? '', mobile: kept.mobile ?? '', email: kept.email ?? '', current: kept.current ?? null }) }}>
        Edit current address, mobile and email
      </button>
    </div>
  )

  if (!edit) return (
    <>
    {contactBlock}
    <div style={{ fontSize: 12.5, color: BIZ.muted, marginTop: 3, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      {has ? (
        <>
          <span style={{ fontWeight: 700, color: BIZ.ink }}>ABHA</span>
          {summary.abha_number && <span>{summary.abha_number}</span>}
          {summary.abha_address && <span>{summary.abha_address}</span>}
          <span style={{ fontSize: 11.5, fontWeight: 700, padding: '1px 7px', borderRadius: 99,
            background: summary.abha_verified_at ? '#e5f4e4' : '#f9eeda', color: summary.abha_verified_at ? '#1f6b2c' : '#8a5a00' }}>
            {summary.abha_verified_at ? 'Verified by ABDM' : 'Not verified'}
          </span>
          {!summary.abha_verified_at && <button style={link} onClick={() => setLinking(true)}>Verify with ABDM</button>}
          <button style={link} onClick={() => setEdit({ number: summary.abha_number ?? '', address: summary.abha_address ?? '' })}>Change</button>
        </>
      ) : (
        <>
          <button style={link} onClick={() => setCreating(true)}>Create ABHA with Aadhaar OTP</button>
          <span>·</span>
          <button style={link} onClick={() => setLinking(true)}>Verify an existing ABHA with OTP</button>
          <span>·</span>
          <button style={link} onClick={() => setEdit({ number: '', address: '' })}>Add an existing ABHA</button>
        </>
      )}
      {kept?.photo && <span style={{ flexBasis: '100%' }}><AbhaPhoto photo={kept.photo} /></span>}
      {err && !contact && <span style={{ color: '#b3261e' }}>{err}</span>}
    </div>
    </>
  )

  return (
    <div style={{ marginTop: 8, padding: 12, borderRadius: 10, background: '#f6faf8', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 8, maxWidth: 520 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>ABHA — from the patient's ABHA card or app</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {!confirmed && <input style={{ ...input, flex: '1 1 190px' }} placeholder="ABHA number, 14 digits" inputMode="numeric" autoFocus
          value={edit.number} onChange={e => setEdit({ ...edit, number: formatAbhaNumber(e.target.value) })} aria-label="ABHA number" />}
        <input style={{ ...input, flex: '1 1 190px' }} placeholder="ABHA address, e.g. ravi.kumar@abdm"
          value={edit.address} onChange={e => setEdit({ ...edit, address: e.target.value.replace(/\s/g, '').toLowerCase() })} aria-label="ABHA address" />
      </div>
      <div style={{ fontSize: 12, color: BIZ.muted }}>
        {confirmed ? `ABHA number ${edit.number} is confirmed by ABDM. Only the address can be changed; it then shows as not verified until confirmed again.`
          : 'Either one is enough. Typed in, it shows as not verified until the patient confirms it with ABDM.'}
      </div>
      {err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button disabled={busy || (digits > 0 && digits !== 14) || (!edit.number && !edit.address)} onClick={() => save(edit.number, edit.address)}
          style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#0f6b4a', color: '#fff', fontWeight: 700, cursor: 'pointer', opacity: busy ? .6 : 1 }}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button onClick={() => { setEdit(null); setErr('') }} style={{ padding: '7px 14px', borderRadius: 8, border: `1px solid ${BIZ.border}`, background: '#fff', cursor: 'pointer' }}>Cancel</button>
        {has && !confirmed && (
          <button disabled={busy} onClick={() => save('', '')} style={{ ...link, color: '#b3261e', marginLeft: 'auto' }}>Remove ABHA</button>
        )}
      </div>
    </div>
  )
}
