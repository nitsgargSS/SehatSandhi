import { useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'

// 0370: the door. Search a name or mobile, tick the doctor in. A walk-in who is not on the list is added on
// the spot (tick that they agree to be contacted). Built for a phone or tablet at the desk.

export type CheckinRow = { id: string; name: string; phone: string; clinic_name: string | null; speciality: string | null; attending: string | null; guests: number | null; checked_in_at: string | null }

export default function EventCheckin({ rows, reload }: { rows: CheckinRow[]; reload: () => Promise<void> }) {
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')
  const [walk, setWalk] = useState({ name: '', phone: '', speciality: '', clinic: '', guests: '0', agree: false })
  const [busy, setBusy] = useState(false)

  const arrived = rows.filter(r => r.checked_in_at)
  const people = arrived.reduce((n, r) => n + 1 + (r.guests ?? 0), 0)
  const expected = rows.filter(r => r.attending === 'yes' || r.attending === 'maybe').length
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    const list = t ? rows.filter(r => [r.name, r.phone, r.clinic_name].some(x => (x ?? '').toLowerCase().includes(t))) : rows.filter(r => r.attending === 'yes' || r.attending === 'maybe' || r.checked_in_at)
    return list.slice().sort((a, b) => Number(!!a.checked_in_at) - Number(!!b.checked_in_at) || a.name.localeCompare(b.name)).slice(0, 60)
  }, [rows, q])

  const tick = async (id: string, on: boolean) => {
    setErr('')
    const { error } = await supabase.rpc('sehat_admin_event_checkin', { p_id: id, p_in: on })
    if (error) { setErr(error.message); return }
    await reload()
  }
  const addWalkin = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('')
    if (!walk.agree) { setErr('Please tick that they agree to be contacted.'); return }
    setBusy(true)
    const { error } = await supabase.rpc('sehat_admin_event_walkin', { p_name: walk.name, p_phone: walk.phone, p_speciality: walk.speciality, p_clinic: walk.clinic, p_guests: Number(walk.guests) || 0 })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setWalk({ name: '', phone: '', speciality: '', clinic: '', guests: '0', agree: false }); setQ(''); await reload()
  }

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <span className="text-3xl font-bold text-teal-700">{arrived.length}</span>
        <span className="text-gray-600">arrived · {people} people with guests · {expected} expected</span>
      </div>
      <input className="input-field text-lg" placeholder="Search name, mobile or clinic" value={q} onChange={e => setQ(e.target.value)} autoFocus />
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="space-y-2">
        {shown.map(r => (
          <div key={r.id} className={`card !p-3 flex items-center gap-3 ${r.checked_in_at ? 'bg-green-50' : ''}`}>
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-navy-700 truncate">{r.name}{r.guests ? <span className="text-gray-500 font-normal"> +{r.guests}</span> : null}</div>
              <div className="text-xs text-gray-500 truncate">{[r.speciality, r.clinic_name].filter(Boolean).join(' · ')} · …{r.phone.slice(-4)}{r.attending === 'maybe' ? ' · maybe' : ''}</div>
            </div>
            {r.checked_in_at
              ? <button className="text-sm text-green-700 font-semibold" onClick={() => tick(r.id, false)}>✓ In (undo)</button>
              : <button className="btn-teal text-sm py-2 px-4" onClick={() => tick(r.id, true)}>Check in</button>}
          </div>
        ))}
        {!shown.length && <p className="text-sm text-gray-500">{q ? 'Nobody matches. Add them as a walk-in below.' : 'No registrations yet.'}</p>}
      </div>

      <form onSubmit={addWalkin} className="card space-y-2">
        <h3 className="font-bold text-navy-700">Add a walk-in</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input className="input-field" placeholder="Name *" value={walk.name} onChange={e => setWalk({ ...walk, name: e.target.value })} maxLength={100} />
          <input className="input-field" placeholder="Mobile *" inputMode="tel" value={walk.phone} onChange={e => setWalk({ ...walk, phone: e.target.value })} maxLength={15} />
          <input className="input-field" placeholder="Speciality" value={walk.speciality} onChange={e => setWalk({ ...walk, speciality: e.target.value })} maxLength={80} />
          <input className="input-field" placeholder="Clinic or hospital" value={walk.clinic} onChange={e => setWalk({ ...walk, clinic: e.target.value })} maxLength={120} />
        </div>
        <label className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1" checked={walk.agree} onChange={e => setWalk({ ...walk, agree: e.target.checked })} />They agree that Sehatsandhi may contact them.</label>
        <button className="btn-teal text-sm py-2 px-4 disabled:opacity-50" disabled={busy}>{busy ? 'Adding…' : 'Add and check in'}</button>
      </form>
    </div>
  )
}
