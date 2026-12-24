import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { BIZ } from '../business/shared'
import { shareLink, type AbhaShare } from '../../lib/abdmApi'
import { registerPatient } from '../../lib/patientsApi'

// 0360: patients who scanned the counter QR. ABDM has already given each a queue token; reception
// registers them (no typing but the mobile) or links the share to a record that already exists.

const box: React.CSSProperties = { marginTop: 8, padding: 14, borderRadius: 10, background: '#f6faf8', border: `1px solid ${BIZ.border}`, display: 'grid', gap: 10, maxWidth: 720 }
const input: React.CSSProperties = { padding: '7px 10px', borderRadius: 8, border: `1px solid ${BIZ.border}`, fontSize: 14, width: 150 }
const btn = (primary: boolean): React.CSSProperties => ({ padding: '7px 13px', borderRadius: 8, border: primary ? 'none' : `1px solid ${BIZ.border}`, background: primary ? '#0f6b4a' : '#fff', color: primary ? '#fff' : BIZ.ink, fontWeight: primary ? 700 : 500, cursor: 'pointer', fontSize: 13 })
const gender = (g: string | null) => ({ M: 'male', F: 'female', O: 'other' } as Record<string, string>)[(g ?? '').toUpperCase()] ?? ''
const dobOf = (s: AbhaShare) => s.birth_year && s.birth_month && s.birth_day ? `${s.birth_year}-${s.birth_month.padStart(2, '0')}-${s.birth_day.padStart(2, '0')}` : null

type Cand = { member_id: string; name: string; phone: string | null; age_years: number | null }

export default function AbhaShareInbox({ businessId, onOpenPatient }: { businessId: string; onOpenPatient: (memberId: string) => void }) {
  const [rows, setRows] = useState<AbhaShare[]>([])
  const [matched, setMatched] = useState<(AbhaShare & { patient_member_id: string })[]>([])
  const [cands, setCands] = useState<Record<string, Cand[]>>({})
  const [mobile, setMobile] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    const { data } = await supabase.from('abdm_shares').select('*').eq('business_id', businessId).eq('status', 'new').order('created_at', { ascending: false }).limit(20)
    const list = (data ?? []) as AbhaShare[]
    setRows(list)
    // Today's scans that found their record by themselves: nothing to do, but reception needs the token.
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const { data: done } = await supabase.from('abdm_shares').select('*').eq('business_id', businessId).eq('status', 'linked').gte('created_at', today.toISOString()).order('created_at', { ascending: false }).limit(20)
    setMatched((done ?? []) as (AbhaShare & { patient_member_id: string })[])
    for (const s of list) {
      const { data: m } = await supabase.rpc('sehat_abdm_match_patient', { p_business: businessId, p_abha: s.abha_number ?? '', p_name: s.name ?? '', p_gender: s.gender, p_dob: dobOf(s), p_mobile: (s.phone ?? '').replace(/\D/g, '').slice(-10) || null })
      setCands(c => ({ ...c, [s.id]: ((m as { candidates?: Cand[] } | null)?.candidates ?? []) }))
    }
  }, [businessId])
  useEffect(() => { void load(); const t = setInterval(load, 20000); return () => clearInterval(t) }, [load])

  const act = async (id: string, fn: () => Promise<void>) => {
    setBusy(id); setErr('')
    try { await fn(); await load() } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }
  const register = (s: AbhaShare) => act(s.id, async () => {
    const m = mobile[s.id] ?? ''
    const memberId = await registerPatient(businessId, { phone: m, fullName: s.name ?? 'Unnamed', relation: 'self', gender: gender(s.gender) || undefined, dateOfBirth: dobOf(s) })
    await shareLink(businessId, s.id, memberId)
    onOpenPatient(memberId)
  })

  if (rows.length === 0 && matched.length === 0) return null
  return (
    <div style={box}>
      <div style={{ fontSize: 14, fontWeight: 800, color: BIZ.ink }}>Scanned at the counter ({rows.length + matched.length})</div>
      {rows.map(s => (
        <div key={s.id} style={{ padding: 10, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 8, display: 'grid', gap: 6 }}>
          <div style={{ fontSize: 13.5 }}>
            <b>Token {s.token_number}</b> · counter {s.counter_id} · <b>{s.name || 'Name not shared'}</b>{s.gender ? ` · ${s.gender}` : ''}{s.birth_year ? ` · born ${s.birth_year}` : ''}
            <div style={{ fontSize: 12, color: BIZ.muted }}>{s.abha_address}{s.abha_number ? ` · ${s.abha_number}` : ''}</div>
          </div>
          {(cands[s.id] ?? []).map(c => (
            <div key={c.member_id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <span>May be <b>{c.name}</b>{c.phone ? ` · ${c.phone}` : ''}{c.age_years != null ? ` · ${c.age_years}y` : ''}</span>
              <button style={btn(true)} disabled={busy === s.id} onClick={() => act(s.id, async () => { await shareLink(businessId, s.id, c.member_id); onOpenPatient(c.member_id) })}>Link to this patient</button>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input style={input} inputMode="numeric" maxLength={10} placeholder="Mobile (10 digits)" aria-label="Mobile number" value={mobile[s.id] ?? ''}
              onChange={e => setMobile({ ...mobile, [s.id]: e.target.value.replace(/\D/g, '') })} />
            <button style={btn(true)} disabled={busy === s.id || !/^[6-9][0-9]{9}$/.test(mobile[s.id] ?? '')} onClick={() => register(s)}>Register as a new patient</button>
            <button style={btn(false)} disabled={busy === s.id} onClick={() => act(s.id, async () => { const { error } = await supabase.rpc('sehat_abdm_dismiss_share', { p_share: s.id }); if (error) throw new Error(error.message) })}>Dismiss</button>
          </div>
        </div>
      ))}
      {matched.map(s => (
        <div key={s.id} style={{ padding: 10, background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 8, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 13.5 }}>
            <b>Token {s.token_number}</b> · counter {s.counter_id} · <b>{s.name || 'Name not shared'}</b> · <span style={{ color: '#1f6b2c' }}>on their record ✓</span>
            <div style={{ fontSize: 12, color: BIZ.muted }}>{s.abha_address}</div>
          </div>
          <button style={btn(false)} onClick={() => onOpenPatient(s.patient_member_id)}>Open record</button>
        </div>
      ))}
      {err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>}
    </div>
  )
}
