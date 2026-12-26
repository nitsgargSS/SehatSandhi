import { useEffect, useRef, useState } from 'react'
import { BIZ } from '../business/shared'
import { abhaCMobileOtp, abhaCMobileVerify } from '../../lib/abdmApi'

// NHA CRT_ABHA_108/109: the mobile typed for ABHA messages. The same as the Aadhaar-linked one (nothing to
// prove, "108") goes straight on; a different one gets its own OTP, with the usual 60-second wait and at most
// two resends ("109"). The parent keeps "Choose ABHA address" disabled until onReady(true).

const primary = (off: boolean): React.CSSProperties => ({ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#0f6b4a', color: '#fff', fontWeight: 700, cursor: off ? 'default' : 'pointer', opacity: off ? .55 : 1, fontSize: 13 })
const last = (s: string, n: number) => s.replace(/\D/g, '').slice(-n)

export default function AbhaCommMobile({ businessId, txnId, memberId, typedMobile, profileMobile, aadhaarOtpMessage, onReady }: {
  businessId: string; txnId: string; memberId: string; typedMobile: string; profileMobile: string; aadhaarOtpMessage: string; onReady: (ready: boolean) => void
}) {
  const typed = /^[6-9][0-9]{9}$/.test(typedMobile)
  const masked = /[*xX]/.test(profileMobile)
  // ABDM can answer a creation with a blank mobile even when the Aadhaar one was typed. Its Aadhaar OTP message
  // ends with that mobile's last four digits ("******1234"), the only other thing known about it.
  const tail = aadhaarOtpMessage.match(/[*xX]{2,}(\d{4})/)?.[1]
  const same = !typed || (!profileMobile ? tail === last(typedMobile, 4)
    : masked ? last(profileMobile, 4) === last(typedMobile, 4) : last(profileMobile, 10) === typedMobile)
  const [phase, setPhase] = useState<'ask' | 'otp' | 'done'>('ask')
  const [mobileTxn, setMobileTxn] = useState('')
  const [msg, setMsg] = useState('')
  const [otp, setOtp] = useState('')
  const [resends, setResends] = useState(0)
  const [wait, setWait] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => { onReady(same || phase === 'done') }, [same, phase, onReady])
  useEffect(() => {
    if (wait <= 0) return
    timer.current = window.setTimeout(() => setWait(w => w - 1), 1000)
    return () => window.clearTimeout(timer.current)
  }, [wait])
  if (same) return typed ? <div style={{ fontSize: 12.5, color: BIZ.muted }}>The mobile for ABHA messages is the Aadhaar-linked one: nothing more to verify.</div> : null

  const send = async (resend: boolean) => {
    if (resend && resends >= 2) { setErr('Maximum OTP resend attempts reached. Please try again after 30 mins'); return }
    setBusy(true); setErr('')
    try {
      const r = await abhaCMobileOtp(businessId, txnId, typedMobile, memberId)
      setMobileTxn(r.txnId); setMsg(r.message); setOtp(''); setWait(60); if (resend) setResends(n => n + 1); setPhase('otp')
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const verify = async () => {
    setBusy(true); setErr('')
    try { await abhaCMobileVerify(businessId, txnId, mobileTxn, otp, memberId); setPhase('done') }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <div style={{ display: 'grid', gap: 8, padding: 10, borderRadius: 8, background: '#fff', border: `1px solid ${BIZ.border}` }}>
      {phase === 'ask' && (<>
        <div style={{ fontSize: 13.5, color: BIZ.ink }}>The mobile for ABHA messages (<b>{typedMobile}</b>) is not the Aadhaar-linked one. It must be verified with an OTP before you go on.</div>
        <div><button style={primary(busy)} disabled={busy} onClick={() => send(false)}>{busy ? 'Sending…' : 'Send OTP to this mobile'}</button></div>
      </>)}
      {phase === 'otp' && (<>
        <div style={{ fontSize: 13, color: BIZ.ink }}>{msg}</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input style={{ padding: '7px 10px', borderRadius: 8, border: `1px solid ${BIZ.border}`, width: 120, letterSpacing: 3 }} inputMode="numeric" maxLength={6} value={otp} autoComplete="one-time-code"
            onChange={e => setOtp(e.target.value.replace(/\D/g, ''))} aria-label="OTP for the communication mobile" />
          <button style={primary(busy || otp.length !== 6)} disabled={busy || otp.length !== 6} onClick={verify}>{busy ? 'Checking…' : 'Verify'}</button>
          <button style={{ ...primary(busy || wait > 0), background: '#fff', color: BIZ.ink, border: `1px solid ${BIZ.border}` }} disabled={busy || wait > 0} onClick={() => send(true)}>
            {wait > 0 ? `Resend OTP in ${wait}s` : 'Resend OTP'}</button>
        </div>
      </>)}
      {phase === 'done' && <div style={{ fontSize: 13.5, color: '#1f6b2c', fontWeight: 700 }}>Mobile {typedMobile} verified ✓</div>}
      {err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>}
    </div>
  )
}
