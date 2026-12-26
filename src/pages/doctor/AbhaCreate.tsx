import { aadhaarValid } from '../../lib/aadhaar'
import { useEffect, useRef, useState } from 'react'
import { BIZ } from '../business/shared'
import { ABHA_CONSENT } from '../../lib/abhaConsent'
import AbhaCardView from './AbhaCardView'
import AbhaCommMobile from './AbhaCommMobile'
import AbhaConsentPanel from './AbhaConsentPanel'
import { GuardianConfirm } from './Guardian'
import { isUnder18, type Guardian } from '../../../supabase/functions/_shared/abdm/guardian'
import AbhaDetails, { AbhaPhoto, detailsFrom } from './AbhaDetails'
import { abhaSendOtp, abhaEnrol, abhaSuggest, abhaClaim, abhaSave, type AbhaDetailFields, type AbhaProfile } from '../../lib/abdmApi'

// 0358: create an ABHA for a patient with their Aadhaar OTP (ABDM M1), step by step:
//   terms → Aadhaar number → OTP (+ mobile) → profile → ABHA address → linked and verified.
// The patient is the one who agrees and who receives the OTP; staff type for them.
// The Aadhaar number lives only in this component's memory until the OTP is accepted, and is
// cleared then. Nothing here stores it; the server encrypts it for ABDM and forgets it.

const box: React.CSSProperties = { marginTop: 8, padding: 14, borderRadius: 10, background: '#f6faf8', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 10, maxWidth: 620 }
const input: React.CSSProperties = { padding: '8px 11px', borderRadius: 8, border: `1px solid ${BIZ.border}`, fontSize: 14 }
const primary = (off: boolean): React.CSSProperties => ({ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#0f6b4a', color: '#fff', fontWeight: 700, cursor: off ? 'default' : 'pointer', opacity: off ? .55 : 1 })
const ghost: React.CSSProperties = { padding: '8px 14px', borderRadius: 8, border: `1px solid ${BIZ.border}`, background: '#fff', cursor: 'pointer' }
const MAX_RESENDS = 2, RESEND_WAIT = 60

type Step = 'terms' | 'aadhaar' | 'otp' | 'profile' | 'address' | 'done'

export default function AbhaCreate({ businessId, memberId, patientName, patientPhone, onDone, onCancel, initialAadhaar, onVerified, onLinked, patientMinor }: {
  /** The record already says under 18. */
  patientMinor?: boolean
  businessId: string; memberId: string; patientName: string; patientPhone?: string | null; onDone: () => void; onCancel: () => void
  /** Carried over from an Aadhaar login that found no ABHA: never asked for twice (NHA VRFY_ABHA_403). */
  initialAadhaar?: string
  /** Registration desk: there is no patient yet. The created ABHA goes back to be matched or registered. */
  onVerified?: (r: { txnId: string; profile: AbhaProfile; linkedTo: null; guardian?: Guardian | null }) => void
  /** Saved: the record behind can refresh without closing this panel. */
  onLinked?: () => void
}) {
  const [step, setStep] = useState<Step>('terms')
  const [agreed, setAgreed] = useState(false)
  const [guardian, setGuardian] = useState<Guardian | null>(null)     // gave consent before the OTP
  const [confirmed, setConfirmed] = useState<Guardian | null>(null)   // agreed to the linking, once ABDM's date of birth is known
  const [aadhaar, setAadhaar] = useState(initialAadhaar ?? '')
  const [txnId, setTxnId] = useState('')
  const [message, setMessage] = useState('')
  const [otp, setOtp] = useState('')
  // Prefilled with the patient's registered mobile, as ABDM's reference (CARE) does. If it is not the
  // Aadhaar-linked one, an extra OTP proves it (NHA CRT_ABHA_109); staff can clear it to use the Aadhaar one.
  const [mobile, setMobile] = useState(() => { const d = (patientPhone ?? '').replace(/\D/g, '').slice(-10); return /^[6-9][0-9]{9}$/.test(d) ? d : '' })
  const [resends, setResends] = useState(0)
  const [wait, setWait] = useState(0)
  const [profile, setProfile] = useState<AbhaProfile | null>(null)
  const [isNew, setIsNew] = useState(true)
  const [details, setDetails] = useState<AbhaDetailFields | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [address, setAddress] = useState('')
  const [claimed, setClaimed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [saved, setSaved] = useState<{ number: string; address: string | null } | null>(null)
  const timer = useRef<number | undefined>(undefined)

  // The resend button waits 60 seconds after each OTP (CRT_ABHA_106).
  useEffect(() => {
    if (wait <= 0) return
    timer.current = window.setTimeout(() => setWait(w => w - 1), 1000)
    return () => window.clearTimeout(timer.current)
  }, [wait])
  const fail = (e: unknown) => setErr((e as Error).message)
  const aadhaarOk = aadhaarValid(aadhaar)
  // Not said while the number is still being typed: once all 12 digits are in, or the box is left.
  const [left, setLeft] = useState(false)
  const mobileOk = /^[6-9][0-9]{9}$/.test(mobile)   // ABDM refuses to create without one

  const sendOtp = async (resend: boolean) => {
    setBusy(true); setErr('')
    try {
      const r = await abhaSendOtp(businessId, aadhaar, memberId, ABHA_CONSENT.version, guardian)
      setTxnId(r.txnId); setMessage(r.message); setOtp(''); setWait(RESEND_WAIT)
      if (resend) setResends(n => n + 1)
      setStep('otp')
    } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const verify = async () => {
    setBusy(true); setErr('')
    try {
      const r = await abhaEnrol(businessId, txnId, otp, mobile, memberId)
      setTxnId(r.txnId); setProfile(r.profile); setDetails(detailsFrom(r.profile)); setIsNew(r.isNew)
      setAadhaar(''); setOtp('')                         // the Aadhaar number is no longer needed anywhere
      setStep('profile')
    } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const toAddress = async () => {
    setErr('')
    if (!isNew && profile?.addresses.length) { await link(); return }     // an existing ABHA already has its address
    setBusy(true)
    try { setSuggestions((await abhaSuggest(businessId, txnId)).addresses); setStep('address') } catch (e) { fail(e) } finally { setBusy(false) }
  }
  const [taken, setTaken] = useState(false)
  const [mobileReady, setMobileReady] = useState(true)
  const claim = async (name: string) => {
    setBusy(true); setErr(''); setTaken(false)
    try { const r = await abhaClaim(businessId, txnId, name, memberId); setClaimed(r.address); await link(r.address) }
    catch (e) {
      // NHA CRT_ABHA_112: an address already in use is a choice, not a dead end.
      if (/exist|already|taken|in use/i.test((e as Error).message)) { setTaken(true); setBusy(false) } else { fail(e); setBusy(false) }
    }
  }
  const link = async (claimedNow?: string) => {
    if (!memberId && onVerified && profile) {
      // The mobile typed for ABHA messages (verified, or the Aadhaar one) goes along, so registration does not ask for it again.
      const known = /^[6-9][0-9]{9}$/.test(mobile) ? mobile : profile.mobile
      onVerified({ txnId, profile: { ...profile, mobile: known, addresses: claimedNow ? [claimedNow, ...profile.addresses] : profile.addresses }, linkedTo: null, guardian }); return
    }
    setBusy(true); setErr('')
    try { const r = await abhaSave(businessId, txnId, memberId, details ?? undefined, confirmed); setSaved({ number: r.abha_number, address: r.abha_address }); setStep('done'); onLinked?.() }
    catch (e) { fail(e) } finally { setBusy(false) }
  }

  const title = <div style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink }}>Create ABHA with Aadhaar OTP{patientName ? ` — ${patientName}` : ''}</div>
  const errBox = err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>

  if (step === 'terms') return (
    <div style={box}>
      {title}
      <div style={{ fontSize: 12.5, color: BIZ.muted }}>Ask the patient to read the terms. The patient must agree before an Aadhaar number is entered.</div>
      <AbhaConsentPanel businessId={businessId} beneficiaryName={patientName} minorOnRecord={patientMinor} onReady={setAgreed} onGuardian={setGuardian} />
      <div style={{ display: 'flex', gap: 8 }}>
        <button disabled={!agreed} style={primary(!agreed)} onClick={() => setStep('aadhaar')}>Continue</button>
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )

  if (step === 'aadhaar') return (
    <div style={box}>
      {title}
      <label style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>Aadhaar number (12 digits)
        <input style={{ ...input, display: 'block', marginTop: 4, width: 240, letterSpacing: 2 }} type="password" inputMode="numeric" autoComplete="off" autoFocus
          maxLength={12} value={aadhaar} onFocus={() => setLeft(false)} onBlur={() => setLeft(true)} onChange={e => setAadhaar(e.target.value.replace(/\D/g, ''))} aria-label="Aadhaar number" />
      </label>
      {aadhaar.length > 0 && (left || aadhaar.length === 12) && !aadhaarOk && <div style={{ fontSize: 13, color: '#b3261e' }}>Aadhaar Number is not valid</div>}
      <div style={{ fontSize: 12, color: BIZ.muted }}>An OTP is sent to the mobile linked with this Aadhaar. The number is not stored.</div>
      {errBox}
      <div style={{ display: 'flex', gap: 8 }}>
        <button disabled={!aadhaarOk || busy} style={primary(!aadhaarOk || busy)} onClick={() => sendOtp(false)}>{busy ? 'Sending…' : 'Send OTP'}</button>
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )

  if (step === 'otp') return (
    <div style={box}>
      {title}
      <div style={{ fontSize: 13, color: BIZ.ink }}>{message}</div>
      <label style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>OTP (6 digits)
        <input style={{ ...input, display: 'block', marginTop: 4, width: 160, letterSpacing: 3 }} inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6}
          value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, ''))} aria-label="OTP" />
      </label>
      <label style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>Mobile for ABHA messages <span style={{ fontWeight: 400, color: BIZ.muted }}>(required)</span>
        <input style={{ ...input, display: 'block', marginTop: 4, width: 200 }} inputMode="numeric" maxLength={10} placeholder={patientPhone ? `e.g. ${patientPhone}` : '10 digits'}
          value={mobile} onChange={e => setMobile(e.target.value.replace(/\D/g, ''))} aria-label="Mobile number" />
      </label>
      <div style={{ fontSize: 12, color: BIZ.muted }}>{patientPhone ? 'Filled in from the patient\'s record; change it if they want another. ' : ''}If it differs from the Aadhaar-linked mobile, one more OTP is needed.</div>
      {mobile.length === 10 && !mobileOk && <div style={{ fontSize: 13, color: '#b3261e' }}>Mobile number is not valid</div>}
      {errBox}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button disabled={otp.length !== 6 || !mobileOk || busy} style={primary(otp.length !== 6 || !mobileOk || busy)} onClick={verify}>{busy ? 'Checking…' : 'Verify OTP'}</button>
        {(resends < MAX_RESENDS || wait > 0) && <button disabled={wait > 0 || busy || !aadhaarOk} style={{ ...ghost, opacity: wait > 0 || busy ? .55 : 1 }} onClick={() => sendOtp(true)}>
              {wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP'}
            </button>}
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
      <div style={{ fontSize: 12, color: BIZ.muted }}>Resends used: {resends} of {MAX_RESENDS}</div>
      {resends >= MAX_RESENDS && wait === 0 && <div style={{ fontSize: 12.5, color: '#b3261e' }}>Maximum OTP resend attempts reached. Please try again after 30 mins</div>}
    </div>
  )

  // With no record yet, the desk registration screen asks instead.
  const needsGuardian = !!memberId && isUnder18(profile?.dob) && !confirmed

  if (step === 'profile' && profile) return (
    <div style={box}>
      {title}
      {isNew
        ? <div style={{ fontSize: 13.5, color: BIZ.ink }}>A new ABHA has been created.</div>
        : <div role="status" style={{ padding: '10px 12px', borderRadius: 8, background: '#f9eeda', color: '#6b4400', fontSize: 13.5, lineHeight: 1.5 }}>
            <b style={{ display: 'block' }}>No new ABHA was created.</b>This Aadhaar already has the ABHA below. It is the same number as before, and can be linked to the patient.
          </div>}
      <div style={{ padding: 12, borderRadius: 8, background: '#fff', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 3, fontSize: 13.5 }}>
        <AbhaPhoto photo={profile.photo} />
        <div><b>ABHA number</b> <span style={{ fontSize: 18, fontWeight: 800, letterSpacing: .5 }}>{profile.abhaNumber}</span></div>
        <div><b>Name</b> {profile.name}</div>
        <div><b>Date of birth</b> {profile.dob} · <b>Gender</b> {profile.gender}</div>
        {profile.addresses.length > 0 && <div><b>ABHA address</b> {profile.addresses.join(', ')}</div>}
      </div>
      {memberId && details && <AbhaDetails value={details} onChange={setDetails} />}
      {isNew && <AbhaCommMobile businessId={businessId} txnId={txnId} memberId={memberId} typedMobile={mobile} profileMobile={profile.mobile} aadhaarOtpMessage={message} onReady={setMobileReady} />}
      {memberId && isUnder18(profile.dob) && <GuardianConfirm patient={profile.name} initial={guardian} onChange={setConfirmed} />}
      {errBox}
      <div style={{ display: 'flex', gap: 8 }}>
        <button disabled={busy || (isNew && !mobileReady) || needsGuardian} style={primary(busy || (isNew && !mobileReady) || needsGuardian)} onClick={toAddress}>{busy ? 'Working…' : !isNew && profile.addresses.length ? (memberId ? 'Link to patient' : 'Continue') : 'Choose ABHA address'}</button>
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )

  if (step === 'address') return (
    <div style={box}>
      {title}
      <div style={{ fontSize: 13, color: BIZ.ink }}>Choose the patient's ABHA address (their health ID name):</div>
      <div style={{ display: 'grid', gap: 6 }}>
        {suggestions.map(a => (
          <label key={a} style={{ display: 'flex', gap: 8, fontSize: 14, cursor: 'pointer' }}>
            <input type="radio" name="abha-addr" checked={address === a} onChange={() => setAddress(a)} /> {a}
          </label>
        ))}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
          <input type="radio" name="abha-addr" checked={address !== '' && !suggestions.includes(address)} onChange={() => setAddress('')} />
          <input style={{ ...input, width: 230 }} placeholder="Or type your own (8–18 letters/digits)" value={suggestions.includes(address) ? '' : address}
            onChange={e => setAddress(e.target.value.replace(/\s/g, '').toLowerCase())} aria-label="Custom ABHA address" />
        </label>
      </div>
      {(() => {
        const n = address.replace(/@.*$/, '')
        const rules: [string, boolean][] = [
          ['8 to 18 characters', n.length >= 8 && n.length <= 18],
          ['letters and digits (one dot and one underscore allowed)', /^[a-z0-9._]*$/.test(n) && (n.match(/\./g) ?? []).length <= 1 && (n.match(/_/g) ?? []).length <= 1],
          ['not starting or ending with a dot or underscore', n.length > 0 && !/^[._]|[._]$/.test(n)],
        ]
        return suggestions.includes(address) ? null : (
          <div style={{ display: 'grid', gap: 2, fontSize: 12.5 }}>
            {rules.map(([t, okRule]) => <div key={t} style={{ color: n === '' ? BIZ.muted : okRule ? '#1f6b2c' : '#b3261e' }}>{n === '' ? '○' : okRule ? '✓' : '✗'} {t}</div>)}
          </div>
        )
      })()}
      {taken && (
        <div style={{ display: 'grid', gap: 6, padding: 10, borderRadius: 8, background: '#fff', border: `1px solid ${BIZ.border}` }}>
          <div style={{ fontSize: 13.5, color: '#b3261e', fontWeight: 700 }}>ABHA address already exists.</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button style={primary(busy)} disabled={busy} onClick={() => { setTaken(false); void link() }}>Go on with the existing address</button>
            <button style={ghost} onClick={() => { setTaken(false); setAddress('') }}>Create a new one</button>
          </div>
        </div>
      )}
      {claimed && <div style={{ fontSize: 13, color: '#1f6b2c' }}>Claimed: {claimed}</div>}
      {errBox}
      <div style={{ display: 'flex', gap: 8 }}>
        <button disabled={!address || busy} style={primary(!address || busy)} onClick={() => claim(address)}>{busy ? 'Saving…' : 'Use this address'}</button>
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )

  return (
    <div style={box}>
      {title}
      <div style={{ fontSize: 14, color: '#1f6b2c', fontWeight: 700 }}>ABHA linked to the patient and verified by ABDM ✓</div>
      <div style={{ fontSize: 13.5 }}><b>ABHA number</b> {saved?.number} {saved?.address && <> · <b>ABHA address</b> {saved.address}</>}</div>
      <AbhaCardView businessId={businessId} txnId={txnId} />
      <div><button style={primary(false)} onClick={onDone}>Done</button></div>
    </div>
  )
}
