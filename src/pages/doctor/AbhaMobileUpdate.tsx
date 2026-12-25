import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { BIZ } from '../business/shared'
import { abhaMobileOtp, abhaMobileVerify } from '../../lib/abdmApi'

// NHA VRFY_ABHA_101/201/102/202: when the mobile in our record differs from the one on the ABHA, ask
// Yes or No. Yes sends an OTP to the new mobile and, only when ABDM accepts it, says the ABHA's mobile
// was updated. Never shown as done otherwise.

const ghost: React.CSSProperties = { padding: '7px 13px', borderRadius: 8, border: `1px solid ${BIZ.border}`, background: '#fff', cursor: 'pointer', fontSize: 13 }
const primary = (off: boolean): React.CSSProperties => ({ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#0f6b4a', color: '#fff', fontWeight: 700, cursor: off ? 'default' : 'pointer', opacity: off ? .55 : 1, fontSize: 13 })
const last10 = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').slice(-10)

export default function AbhaMobileUpdate({ businessId, txnId, memberId, abhaMobile }: { businessId: string; txnId: string; memberId: string; abhaMobile: string }) {
  const [mine, setMine] = useState('')
  const [phase, setPhase] = useState<'ask' | 'otp' | 'done' | 'no'>('ask')
  const [mobileTxn, setMobileTxn] = useState('')
  const [otp, setOtp] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    supabase.from('patient_members').select('patients(phone)').eq('id', memberId).maybeSingle()
      .then(({ data }) => setMine(last10((data as unknown as { patients: { phone: string | null } | null } | null)?.patients?.phone)))
  }, [memberId])

  const masked = /[*xX]/.test(abhaMobile)
  if (!/^[6-9][0-9]{9}$/.test(mine) || masked || last10(abhaMobile) === mine || phase === 'no') return null

  const send = async () => {
    setBusy(true); setErr('')
    try { const r = await abhaMobileOtp(businessId, txnId, mine, memberId); setMobileTxn(r.mobileTxnId); setMsg(r.message); setOtp(''); setPhase('otp') }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const verify = async () => {
    setBusy(true); setErr('')
    try { await abhaMobileVerify(businessId, txnId, mobileTxn, otp); setPhase('done') }
    catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <div style={{ display: 'grid', gap: 8, padding: 10, borderRadius: 8, background: '#fff', border: `1px solid ${BIZ.border}` }}>
      {phase === 'ask' && (<>
        <div style={{ fontSize: 13.5, color: BIZ.ink }}>The mobile on the ABHA ({abhaMobile}) is different from the one in your record ({mine}). Update the mobile on the ABHA to {mine}?</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button style={primary(busy)} disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Yes, send an OTP to the new mobile'}</button>
          <button style={ghost} onClick={() => setPhase('no')}>No</button>
        </div>
      </>)}
      {phase === 'otp' && (<>
        <div style={{ fontSize: 13, color: BIZ.ink }}>{msg}</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input style={{ padding: '7px 10px', borderRadius: 8, border: `1px solid ${BIZ.border}`, width: 120, letterSpacing: 3 }} inputMode="numeric" maxLength={6} value={otp} autoComplete="one-time-code"
            onChange={e => setOtp(e.target.value.replace(/\D/g, ''))} aria-label="OTP for the new mobile" />
          <button style={primary(busy || otp.length !== 6)} disabled={busy || otp.length !== 6} onClick={verify}>{busy ? 'Checking…' : 'Verify'}</button>
        </div>
      </>)}
      {phase === 'done' && <div style={{ fontSize: 13.5, color: '#1f6b2c', fontWeight: 700 }}>The mobile on the ABHA is now {mine} ✓</div>}
      {err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>}
    </div>
  )
}
