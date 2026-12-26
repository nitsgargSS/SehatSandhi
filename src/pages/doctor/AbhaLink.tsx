import { aadhaarValid } from '../../lib/aadhaar'
import { useEffect, useRef, useState } from 'react'
import { BIZ } from '../business/shared'
import { ABHA_CONSENT } from '../../lib/abhaConsent'
import AbhaCardView from './AbhaCardView'
import AbhaConsentPanel from './AbhaConsentPanel'
import { GuardianConfirm } from './Guardian'
import { isUnder18, type Guardian } from '../../../supabase/functions/_shared/abdm/guardian'
import AbhaCompare from './AbhaCompare'
import AbhaDetails, { AbhaPhoto, detailsFrom } from './AbhaDetails'
import AbhaMobileUpdate from './AbhaMobileUpdate'
import { formatAbhaNumber, abhaAddrSearch, abhaLoginOtp, abhaLoginVerify, abhaFind, abhaFindOtp, abhaFindVerify, abhaSave, type AbhaDetailFields, type AbhaProfile, type FoundAbha, type VerifyMode } from '../../lib/abdmApi'

// 0358: link a patient's EXISTING ABHA by proving it with an OTP (ABDM M1 verification):
//   • by ABHA number — OTP to the ABHA-linked mobile, or to the Aadhaar-linked mobile
//   • by mobile number — ABDM lists every ABHA on it (masked); choose one; OTP goes to THAT profile's mobile
//   • by Aadhaar number — OTP to the Aadhaar-linked mobile
// The Aadhaar-based ways need the patient to accept NHA's terms first. A confirmed ABHA is saved as
// VERIFIED by ABDM. One already on another patient of this clinic is refused, not duplicated.

const box: React.CSSProperties = { marginTop: 8, padding: 14, borderRadius: 10, background: '#f6faf8', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 10, maxWidth: 620 }
const input: React.CSSProperties = { padding: '8px 11px', borderRadius: 8, border: `1px solid ${BIZ.border}`, fontSize: 14 }
const primary = (off: boolean): React.CSSProperties => ({ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#0f6b4a', color: '#fff', fontWeight: 700, cursor: off ? 'default' : 'pointer', opacity: off ? .55 : 1 })
const ghost: React.CSSProperties = { padding: '8px 14px', borderRadius: 8, border: `1px solid ${BIZ.border}`, background: '#fff', cursor: 'pointer' }
const MAX_RESENDS = 2, RESEND_WAIT = 60

type Way = 'abha-mobile' | 'abha-aadhaar' | 'find' | 'aadhaar' | 'address'
type Step = 'way' | 'terms' | 'input' | 'method' | 'pick' | 'otp' | 'profile' | 'done'
const WAYS: { id: Way; label: string; hint: string }[] = [
  { id: 'abha-mobile', label: 'ABHA number — OTP to the ABHA-linked mobile', hint: 'The patient has their ABHA number.' },
  { id: 'abha-aadhaar', label: 'ABHA number — OTP to the Aadhaar-linked mobile', hint: 'Use if the ABHA mobile is no longer with the patient.' },
  { id: 'find', label: 'Mobile number — find the patient\'s ABHA', hint: 'The patient does not know their ABHA number.' },
  { id: 'aadhaar', label: 'Aadhaar number — OTP to the Aadhaar-linked mobile', hint: 'Finds the ABHA that belongs to this Aadhaar.' },
  { id: 'address', label: 'ABHA address (name@abdm)', hint: 'ABDM tells us which ways in this address offers.' },
]
const modeOf = (w: Way): VerifyMode | null => w === 'abha-mobile' ? 'abha-number-mobile' : w === 'abha-aadhaar' ? 'abha-number-aadhaar' : w === 'aadhaar' ? 'aadhaar' : null

export default function AbhaLink({ businessId, memberId, patientName, initialNumber, onDone, onCancel, onVerified, onCreate, onLinked, patientMinor }: {
  /** The record already says under 18. */
  patientMinor?: boolean
  businessId: string; memberId: string; patientName: string; initialNumber?: string | null; onDone: () => void; onCancel: () => void
  /** Registration mode: there is no patient yet. Called with what ABDM confirmed, instead of linking it here. */
  /** Offered when ABDM finds no ABHA (by mobile or Aadhaar): create one instead. Aadhaar, if just typed, is carried over. */
  onCreate?: (aadhaar?: string) => void
  /** Saved: the record behind can refresh without closing this panel. */
  onLinked?: () => void
  onVerified?: (r: { txnId: string; profile: AbhaProfile; linkedTo: { memberId: string; name: string } | null; guardian?: Guardian | null }) => void
}) {
  const [step, setStep] = useState<Step>('way')
  const [way, setWay] = useState<Way>(initialNumber ? 'abha-mobile' : 'abha-mobile')
  const [addrWays, setAddrWays] = useState<('mobile' | 'aadhaar')[]>([])
  const [addrMode, setAddrMode] = useState<VerifyMode | null>(null)
  const [addr, setAddr] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [guardian, setGuardian] = useState<Guardian | null>(null)
  const [confirmed, setConfirmed] = useState<Guardian | null>(null)
  const [value, setValue] = useState(initialNumber ?? '')
  // A wrong entry is not called wrong while still being typed: only once it is full length, or the box is left.
  const [left, setLeft] = useState(false)
  const [foundBy, setFoundBy] = useState('')   // the mobile searched with, not to be asked for again
  const [txnId, setTxnId] = useState('')
  const [found, setFound] = useState<FoundAbha[]>([])
  const [pick, setPick] = useState<number | null>(null)
  const [message, setMessage] = useState('')
  const [otp, setOtp] = useState('')
  const [resends, setResends] = useState(0)
  const [wait, setWait] = useState(0)
  const [profile, setProfile] = useState<AbhaProfile | null>(null)
  const [details, setDetails] = useState<AbhaDetailFields | null>(null)
  const [linkedTo, setLinkedTo] = useState<{ memberId: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [saved, setSaved] = useState<{ number: string; address: string | null } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (wait <= 0) return
    timer.current = window.setTimeout(() => setWait(w => w - 1), 1000)
    return () => window.clearTimeout(timer.current)
  }, [wait])

  const needsTerms = way === 'abha-aadhaar' || way === 'aadhaar'
  const digits = value.replace(/\D/g, '')
  const valueOk = way === 'address' ? /^[a-z0-9][a-z0-9._]{2,31}(@(abdm|sbx))?$/i.test(value.trim()) : way === 'aadhaar' ? aadhaarValid(digits) : way === 'find' ? /^[6-9][0-9]{9}$/.test(digits) : digits.length === 14
  const label = way === 'address' ? 'ABHA address (for example name@abdm)' : way === 'aadhaar' ? 'Aadhaar number (12 digits)' : way === 'find' ? 'Patient\'s mobile number (10 digits)' : 'ABHA number (14 digits)'
  const bad = (e: unknown) => setErr((e as Error).message)
  const modeNow = (): VerifyMode => (way === 'address' ? addrMode! : modeOf(way)!)
  const searchAddr = async () => {
    setBusy(true); setErr('')
    try { const r = await abhaAddrSearch(businessId, value); setAddr(r.address); setAddrWays(r.ways); setAddrMode(r.ways.length === 1 ? (r.ways[0] === 'mobile' ? 'address-mobile' : 'address-aadhaar') : null); setAgreed(false); setStep('method') }
    catch (e) { bad(e) } finally { setBusy(false) }
  }

  const start = async (resend: boolean) => {
    setBusy(true); setErr('')
    try {
      if (way === 'find') {
        if (resend && pick !== null) {
          const r = await abhaFindOtp(businessId, txnId, pick, memberId); setTxnId(r.txnId); setMessage(r.message); setOtp(''); setWait(RESEND_WAIT); setResends(n => n + 1); setStep('otp')
        } else {
          const r = await abhaFind(businessId, digits); setFoundBy(digits); setTxnId(r.txnId); setFound(r.found); setPick(r.found.length === 1 ? r.found[0].index : null); setStep('pick')
        }
      } else {
        const aadhaarWay = way === 'address' ? addrMode === 'address-aadhaar' : needsTerms
        const r = await abhaLoginOtp(businessId, modeNow(), way === 'address' ? addr : way === 'aadhaar' ? digits : formatAbhaNumber(digits), memberId, aadhaarWay ? ABHA_CONSENT.version : undefined)
        setTxnId(r.txnId); setMessage(r.message); setOtp(''); setWait(RESEND_WAIT); if (resend) setResends(n => n + 1); setStep('otp')
      }
    } catch (e) { bad(e) } finally { setBusy(false) }
  }
  const sendForPick = async () => {
    if (pick === null) return
    setBusy(true); setErr('')
    try { const r = await abhaFindOtp(businessId, txnId, pick, memberId); setTxnId(r.txnId); setMessage(r.message); setOtp(''); setWait(RESEND_WAIT); setStep('otp') }
    catch (e) { bad(e) } finally { setBusy(false) }
  }
  const verify = async () => {
    setBusy(true); setErr('')
    try {
      const r = way === 'find' ? await abhaFindVerify(businessId, txnId, otp, memberId) : await abhaLoginVerify(businessId, modeNow(), txnId, otp, memberId)
      setTxnId(r.txnId); setProfile(r.profile); setDetails(detailsFrom(r.profile)); setLinkedTo(r.linkedTo); setValue(''); setOtp('')
      if (onVerified) {
        const profile = way === 'find' && !/^[6-9][0-9]{9}$/.test(r.profile.mobile) ? { ...r.profile, mobile: foundBy } : r.profile
        onVerified({ txnId: r.txnId, profile, linkedTo: r.linkedTo }); return
      }
      setStep('profile')
    } catch (e) { bad(e) } finally { setBusy(false) }
  }
  const link = async () => {
    setBusy(true); setErr('')
    try { const r = await abhaSave(businessId, txnId, memberId, details ?? undefined, confirmed); setSaved({ number: r.abha_number, address: r.abha_address }); setStep('done'); onLinked?.() }
    catch (e) { bad(e) } finally { setBusy(false) }
  }
  const title = <div style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink }}>{patientName ? `Verify the ABHA of ${patientName} with an OTP` : 'Verify the patient\'s ABHA with an OTP'}</div>
  const noAbha = /not found|no abha|did not find|not registered/i.test(err)
  const errBox = err && (
    <div style={{ display: 'grid', gap: 6 }}>
      <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>
      {/* VRFY_ABHA_303 offers creation to a patient with no ABHA. One who has a number is never offered a second. */}
      {noAbha && initialNumber && <div style={{ fontSize: 13, color: BIZ.ink }}>{patientName} already has ABHA {initialNumber}. Go back and verify with the ABHA number.</div>}
      {noAbha && !initialNumber && onCreate && (way === 'find' || way === 'aadhaar') && <div><button style={primary(false)} onClick={() => onCreate(way === 'aadhaar' ? digits : undefined)}>Create an ABHA instead</button></div>}
    </div>
  )

  if (step === 'way') return (
    <div style={box}>
      {title}
      <div style={{ display: 'grid', gap: 8 }}>
        {WAYS.map(w => (
          <label key={w.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14, cursor: 'pointer' }}>
            <input type="radio" name="abha-way" checked={way === w.id} onChange={() => { setWay(w.id); setValue(w.id === 'abha-mobile' || w.id === 'abha-aadhaar' ? initialNumber ?? '' : '') }} style={{ marginTop: 3 }} />
            <span><b>{w.label}</b><span style={{ display: 'block', fontSize: 12, color: BIZ.muted }}>{w.hint}</span></span>
          </label>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button style={primary(false)} onClick={() => setStep(needsTerms ? 'terms' : 'input')}>Continue</button>
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
      {/* At the desk, with no record yet: offered only before a search, never beside an ABHA that was found. */}
      {!memberId && onCreate && <div><button style={{ ...ghost, border: `2px solid ${BIZ.green}`, color: BIZ.green, fontWeight: 700 }} onClick={() => onCreate()}>+ Create a new ABHA with Aadhaar</button></div>}
    </div>
  )

  if (step === 'terms') return (
    <div style={box}>
      {title}
      <div style={{ fontSize: 12.5, color: BIZ.muted }}>An OTP will go to the mobile linked with the patient's Aadhaar. The patient must read and agree to these terms first.</div>
      <AbhaConsentPanel businessId={businessId} beneficiaryName={patientName} minorOnRecord={patientMinor} onReady={setAgreed} onGuardian={setGuardian} />
      <div style={{ display: 'flex', gap: 8 }}>
        <button disabled={!agreed} style={primary(!agreed)} onClick={() => setStep('input')}>Continue</button>
        <button style={ghost} onClick={() => setStep('way')}>Back</button>
      </div>
    </div>
  )

  if (step === 'input') return (
    <div style={box}>
      {title}
      <label style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>{label}
        <input style={{ ...input, display: 'block', marginTop: 4, width: 260, letterSpacing: way === 'address' ? 0 : 1 }} inputMode={way === 'address' ? 'text' : 'numeric'} autoFocus autoComplete="off"
          type={way === 'aadhaar' ? 'password' : 'text'} value={way === 'abha-mobile' || way === 'abha-aadhaar' ? formatAbhaNumber(value) : value}
          onChange={e => setValue(way === 'address' ? e.target.value.replace(/[^a-zA-Z0-9._@]/g, '').slice(0, 40) : e.target.value.replace(/[^\d-]/g, '').slice(0, way === 'aadhaar' ? 12 : way === 'find' ? 10 : 17))} aria-label={label} onFocus={() => setLeft(false)} onBlur={() => setLeft(true)} />
      </label>
      {value && !valueOk && (left || digits.length >= (way === 'aadhaar' ? 12 : way === 'find' ? 10 : way === 'address' ? 99 : 14)) && <div style={{ fontSize: 13, color: '#b3261e' }}>{way === 'address' ? 'An ABHA address looks like name@abdm' : way === 'aadhaar' ? 'Aadhaar Number is not valid' : way === 'find' ? 'Please enter a valid mobile number.' : 'ABHA number must have 14 digits'}</div>}
      <div style={{ fontSize: 12, color: BIZ.muted }}>{way === 'find' ? 'ABDM lists the ABHAs on this mobile, masked. No OTP is sent until you choose one.' : way === 'address' ? 'The address is sent to ABDM to see how this patient can be verified.' : 'The number is sent to ABDM to send the OTP. It is not stored.'}</div>
      {errBox}
      <div style={{ display: 'flex', gap: 8 }}>
        <button disabled={!valueOk || busy} style={primary(!valueOk || busy)} onClick={() => (way === 'address' ? searchAddr() : start(false))}>{busy ? 'Working…' : way === 'find' ? 'Find ABHA' : way === 'address' ? 'Check address' : 'Send OTP'}</button>
        <button style={ghost} onClick={() => setStep(needsTerms ? 'terms' : 'way')}>Back</button>
      </div>
    </div>
  )

  if (step === 'method') {
    const chosen = addrMode
    const needTerms = chosen === 'address-aadhaar'
    return (
      <div style={box}>
        {title}
        <div style={{ fontSize: 13, color: BIZ.ink }}>ABDM offers these ways in for <b>{addr}</b>:</div>
        <div style={{ display: 'grid', gap: 6 }}>
          {addrWays.map(w => {
            const m: VerifyMode = w === 'mobile' ? 'address-mobile' : 'address-aadhaar'
            return (
              <label key={w} style={{ display: 'flex', gap: 8, fontSize: 14, cursor: 'pointer' }}>
                <input type="radio" name="abha-addr-way" checked={chosen === m} onChange={() => { setAddrMode(m); setAgreed(false) }} />
                <span>{w === 'mobile' ? 'OTP to the mobile linked with the ABHA address' : 'OTP to the Aadhaar-linked mobile'}</span>
              </label>
            )
          })}
        </div>
        {needTerms && (<>
          <AbhaConsentPanel businessId={businessId} beneficiaryName={patientName} minorOnRecord={patientMinor} onReady={setAgreed} onGuardian={setGuardian} />
        </>)}
        {errBox}
        <div style={{ display: 'flex', gap: 8 }}>
          <button disabled={!chosen || (needTerms && !agreed) || busy} style={primary(!chosen || (needTerms && !agreed) || busy)} onClick={() => start(false)}>{busy ? 'Sending…' : 'Send OTP'}</button>
          <button style={ghost} onClick={() => setStep('input')}>Back</button>
        </div>
      </div>
    )
  }

  if (step === 'pick') return (
    <div style={box}>
      {title}
      <div style={{ fontSize: 13, color: BIZ.ink }}>Choose the patient's ABHA:</div>
      <div style={{ display: 'grid', gap: 6 }}>
        {found.map(f => (
          <label key={f.index} style={{ display: 'flex', gap: 8, fontSize: 14, cursor: 'pointer' }}>
            <input type="radio" name="abha-pick" checked={pick === f.index} onChange={() => setPick(f.index)} />
            <span><b>{f.name || 'ABHA'}</b> · {f.abhaNumber} · {f.gender}{f.kycVerified ? '' : ' · KYC not done'}</span>
          </label>
        ))}
      </div>
      <div style={{ fontSize: 12, color: BIZ.muted }}>The OTP goes to the mobile linked with the ABHA you choose.</div>
      {errBox}
      <div style={{ display: 'flex', gap: 8 }}>
        <button disabled={pick === null || busy} style={primary(pick === null || busy)} onClick={sendForPick}>{busy ? 'Sending…' : 'Send OTP'}</button>
        <button style={ghost} onClick={() => setStep('input')}>Back</button>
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
      {errBox}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button disabled={otp.length !== 6 || busy} style={primary(otp.length !== 6 || busy)} onClick={verify}>{busy ? 'Checking…' : 'Verify OTP'}</button>
        {(resends < MAX_RESENDS || wait > 0) && <button disabled={wait > 0 || busy} style={{ ...ghost, opacity: wait > 0 || busy ? .55 : 1 }} onClick={() => start(true)}>{wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP'}</button>}
        <button style={ghost} onClick={onCancel}>Cancel</button>
      </div>
      <div style={{ fontSize: 12, color: BIZ.muted }}>Resends used: {resends} of {MAX_RESENDS}</div>
      {resends >= MAX_RESENDS && wait === 0 && <div style={{ fontSize: 12.5, color: '#b3261e' }}>Maximum OTP resend attempts reached. Please try again after 30 mins</div>}
    </div>
  )

  if (step === 'profile' && profile) return (
    <div style={box}>
      {title}
      <div style={{ padding: 12, borderRadius: 8, background: '#fff', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 3, fontSize: 13.5 }}>
        <AbhaPhoto photo={profile.photo} />
        <div><b>ABHA number</b> <span style={{ fontSize: 18, fontWeight: 800 }}>{profile.abhaNumber}</span></div>
        <div><b>Name</b> {profile.name}</div>
        <div><b>Date of birth</b> {profile.dob} · <b>Gender</b> {profile.gender}</div>
        {profile.addresses.length > 0 && <div><b>ABHA address</b> {profile.addresses.join(', ')}</div>}
      </div>
      {linkedTo
        ? <AbhaCompare memberId={linkedTo.memberId} profile={profile} />
        : <div style={{ fontSize: 13, color: BIZ.muted }}>Linking sets {patientName}'s name, date of birth and gender to the ones above, from ABDM. They cannot be edited afterwards. Check this is the same person.</div>}
      {!linkedTo && details && <AbhaDetails value={details} onChange={setDetails} />}
      {errBox}
      {!linkedTo && isUnder18(profile.dob) && <GuardianConfirm patient={profile.name} initial={guardian} onChange={setConfirmed} />}
      {!linkedTo && profile && <AbhaMobileUpdate businessId={businessId} txnId={txnId} memberId={memberId} abhaMobile={profile.mobile} />}
      <div style={{ display: 'flex', gap: 8 }}>
        {!linkedTo && <button disabled={busy || (isUnder18(profile.dob) && !confirmed)} style={primary(busy || (isUnder18(profile.dob) && !confirmed))} onClick={link}>{busy ? 'Linking…' : `Link to ${patientName}`}</button>}
        <button style={ghost} onClick={onCancel}>{linkedTo ? 'Close' : 'Cancel'}</button>
      </div>
    </div>
  )

  return (
    <div style={box}>
      {title}
      <div style={{ fontSize: 14, color: '#1f6b2c', fontWeight: 700 }}>ABHA linked to the patient and verified by ABDM ✓</div>
      <div style={{ fontSize: 13.5 }}><b>ABHA number</b> {saved?.number}{saved?.address && <> · <b>ABHA address</b> {saved.address}</>}</div>
      <AbhaCardView businessId={businessId} txnId={txnId} />
      <div><button style={primary(false)} onClick={onDone}>Done</button></div>
    </div>
  )
}
