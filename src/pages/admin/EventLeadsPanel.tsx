import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import EventCheckin from './EventCheckin'
import EventQuestions from './EventQuestions'

// 0367: the doctors' meet registrations and survey answers. Admin only (the table is not readable
// any other way). Set a status as you work through them; notes are for the team.

type Lead = {
  id: string; created_at: string; name: string; phone: string; email: string | null; speciality: string | null
  clinic_name: string | null; city: string | null; doctors: number | null; staff: number | null; beds: number | null
  current_system: string | null; system_name: string | null; years_using: number | null
  rate_ease: number | null; rate_speed: number | null; rate_support: number | null; rate_price: number | null
  gaps: string[]; gaps_other: string | null; wishes: string | null; interests: string[]; question: string | null
  marketing_channels: string[]; marketing_tool: string | null; marketing_wish: string | null
  attending: string | null; guests: number | null; source: string | null; checked_in_at: string | null; business_id: string | null; demo_token: string; profile: { hours?: string; fee?: number; services?: { name: string; fee: number }[] } | null
  status: string; notes: string | null
}
const STATUSES: [string, string][] = [
  ['new', 'New'], ['contacted', 'Contacted'], ['demo_booked', 'Demo booked'], ['setup_ready', 'Setup ready'], ['trial_started', 'Trial started'], ['not_interested', 'Not interested'],
]
const GAP_LABEL: Record<string, string> = { found: 'Be found', referral: 'Labs and hospitals', places: 'Several places', sections: 'Reports between sections', international: 'International patients', whatsapp: 'WhatsApp to patients', queue: 'Queue', billing: 'Billing', records: 'Records', followup: 'Follow-ups', pharmacy: 'Pharmacy', lab: 'Lab', reach: 'Reaching patients', abha: 'ABHA', reports: 'Reports', staff: 'Staff' }
const CH_LABEL: Record<string, string> = { website: 'Own website', google: 'Google profile', social: 'Facebook/Instagram', whatsapp: 'WhatsApp', listing: 'Listings', ads: 'Paid ads', none: 'None' }
const ATT_LABEL: Record<string, string> = { yes: 'Attending', maybe: 'Maybe', no: 'Cannot make it' }
const INT_LABEL: Record<string, string> = { demo: 'Demo', free_month: 'Free month', setup_for_me: 'Set up for me', quote: 'Price', abha_updates: 'ABHA updates' }

// A cell starting = + - @ would run as a formula in a spreadsheet: mark it as text.
const csvCell = (v: unknown) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"` }

export default function EventLeadsPanel() {
  const [rows, setRows] = useState<Lead[]>([])
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [att, setAtt] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [view, setView] = useState<'list' | 'checkin' | 'questions'>('list')

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('sehat_admin_event_leads', { p_event: 'doctors-meet' })
    if (error) { setErr(error.message); return }
    setErr(''); setRows((data ?? []) as Lead[])
  }, [])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => rows.filter(r =>
    (!status || r.status === status) && (!att || (r.attending ?? 'none') === att) &&
    (!q.trim() || [r.name, r.phone, r.clinic_name, r.city, r.speciality].some(x => (x ?? '').toLowerCase().includes(q.trim().toLowerCase())))), [rows, q, status])

  const update = async (id: string, st: string, notes?: string) => {
    const { error } = await supabase.rpc('sehat_admin_event_lead_update', { p_id: id, p_status: st, p_notes: notes ?? null })
    if (error) { setErr(error.message); return }
    await load()
  }
  const [prepBusy, setPrepBusy] = useState('')
  const prepare = async (id: string) => {
    setPrepBusy(id); setErr('')
    const { error } = await supabase.rpc('sehat_admin_event_prepare_setup', { p_id: id })
    setPrepBusy('')
    if (error) { setErr(error.message); return false }
    await load(); return true
  }
  const inviteText = (r: Lead) => `Hello ${r.name.replace(/^dr\.?\s+/i, 'Dr. ')}, your Sehatsandhi clinic demo${r.clinic_name ? ` for ${r.clinic_name}` : ''} is ready. No sign-in needed: ${window.location.origin}/demo/${r.demo_token} . See you at the meet.`
  const exportCsv = () => {
    const head = ['Registered', 'Attending', 'Arrived', 'Guests', 'Source', 'Name', 'Mobile', 'Email', 'Speciality', 'Clinic', 'City', 'Doctors', 'Staff', 'Beds', 'Uses', 'Software', 'Years', 'Ease', 'Speed', 'Support', 'Price', 'Gaps', 'Other gap', 'Wishes', 'Hours', 'Consultation fee', 'Services', 'Marketing channels', 'Marketing tool', 'Marketing wish', 'Wants', 'Question', 'Status', 'Notes']
    const lines = [head.map(csvCell).join(',')].concat(shown.map(r => [r.created_at.slice(0, 16).replace('T', ' '), r.attending, r.checked_in_at ? 'yes' : '', r.guests, r.source, r.name, `+${r.phone}`, r.email, r.speciality, r.clinic_name, r.city, r.doctors, r.staff, r.beds,
      r.current_system, r.system_name, r.years_using, r.rate_ease, r.rate_speed, r.rate_support, r.rate_price, r.gaps.join('; '), r.gaps_other, r.wishes, r.profile?.hours, r.profile?.fee, (r.profile?.services ?? []).map(x => `${x.name} ${x.fee}`).join('; '), r.marketing_channels.join('; '), r.marketing_tool, r.marketing_wish, r.interests.join('; '), r.question, r.status, r.notes].map(csvCell).join(',')))
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }))
    const a = document.createElement('a'); a.href = url; a.download = 'doctors-meet-registrations.csv'; a.click(); URL.revokeObjectURL(url)
  }

  const count = (s: string) => rows.filter(r => r.status === s).length
  const nav = (
    <div className="flex gap-2 mb-1">
      {([['list', 'Registrations'], ['checkin', 'Check-in'], ['questions', 'Questions']] as const).map(([v, l]) => (
        <button key={v} onClick={() => setView(v)} className={`px-4 py-2 rounded-lg border text-sm font-semibold ${view === v ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-gray-700 border-gray-200'}`}>{l}</button>
      ))}
    </div>
  )
  if (view === 'checkin') return <div className="space-y-3">{nav}<EventCheckin rows={rows} reload={load} /></div>
  if (view === 'questions') return <div className="space-y-3">{nav}<EventQuestions /></div>
  return (
    <div className="space-y-3">
      {nav}
      <div className="flex flex-wrap gap-2 items-center text-sm">
        <b>{rows.length} registered</b>
        <span className="text-green-700">· {rows.filter(r => r.attending === 'yes').length} attending ({rows.filter(r => r.attending === 'yes').reduce((n, r) => n + 1 + (r.guests ?? 0), 0)} people with guests) · {rows.filter(r => r.attending === 'maybe').length} maybe · {rows.filter(r => r.attending === 'no').length} no</span>
        <span className="text-gray-500">· {count('new')} new · {rows.filter(r => r.interests.includes('demo')).length} want a demo · {rows.filter(r => r.interests.includes('setup_for_me')).length} want a setup · {rows.filter(r => r.question).length} asked a question</span>
        <span className="flex-1" />
        <input className="input-field max-w-xs" placeholder="Search name, mobile, clinic, city" value={q} onChange={e => setQ(e.target.value)} />
        <select className="input-field w-auto" value={att} onChange={e => setAtt(e.target.value)}>
          <option value="">Any attendance</option><option value="yes">Attending</option><option value="maybe">Maybe</option><option value="no">Cannot make it</option><option value="none">Not answered</option>
        </select>
        <select className="input-field w-auto" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">All</option>{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button className="btn-teal text-sm py-2 px-3" onClick={exportCsv} disabled={!shown.length}>Download CSV</button>
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="space-y-2">
        {shown.map(r => (
          <div key={r.id} className="card !p-3">
            <div className="flex flex-wrap gap-x-4 gap-y-1 items-center text-sm cursor-pointer" onClick={() => setOpen(open === r.id ? null : r.id)}>
              <b>{r.name}</b><span>+{r.phone}</span>
              {r.attending && <span className={`text-xs px-2 py-0.5 rounded-full ${r.attending === 'yes' ? 'bg-green-100 text-green-700' : r.attending === 'maybe' ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-600'}`}>{ATT_LABEL[r.attending]}{r.guests ? ` +${r.guests}` : ''}</span>}
              {r.source && <span className="text-xs text-gray-400">via {r.source}</span>}
              <span className="text-gray-500">{[r.speciality, r.clinic_name, r.city].filter(Boolean).join(' · ')}</span>
              <span className="flex-1" />
              {r.question && <span title="Asked a question">❓</span>}
              <select className="input-field w-auto py-1" value={r.status} onClick={e => e.stopPropagation()} onChange={e => update(r.id, e.target.value)}>
                {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            {open === r.id && (
              <div className="mt-3 text-sm space-y-1 text-gray-700">
                {(r.profile?.hours || r.profile?.fee || r.profile?.services?.length) ? <div>Clinic: {r.profile?.hours ?? '—'}{r.profile?.fee ? ` · consultation ₹${r.profile.fee}` : ''}{r.profile?.services?.length ? ` · ${r.profile.services.map(x => `${x.name} ₹${x.fee}`).join(', ')}` : ''}</div> : null}
                <div>Doctors {r.doctors ?? '—'} · Staff {r.staff ?? '—'} · Beds {r.beds ?? '—'}{r.email ? ` · ${r.email}` : ''}</div>
                <div>Uses: <b>{r.current_system ?? '—'}</b>{r.system_name ? ` (${r.system_name}${r.years_using != null ? `, ${r.years_using}y` : ''})` : ''}
                  {r.rate_ease != null || r.rate_speed != null || r.rate_support != null || r.rate_price != null ? ` · ease ${r.rate_ease ?? '–'}, speed ${r.rate_speed ?? '–'}, support ${r.rate_support ?? '–'}, price ${r.rate_price ?? '–'}` : ''}</div>
                <div>Gaps: {r.gaps.map(g => GAP_LABEL[g] ?? g).join(', ') || '—'}{r.gaps_other ? `, ${r.gaps_other}` : ''}</div>
                {r.wishes && <div>Wants to change: {r.wishes}</div>}
                <div>Marketing today: {r.marketing_channels.map(c => CH_LABEL[c] ?? c).join(', ') || '—'}{r.marketing_tool ? ` · tool: ${r.marketing_tool}` : ''}</div>
                {r.marketing_wish && <div>Wants to improve marketing: {r.marketing_wish}</div>}
                <div>Interested in: {r.interests.map(i => INT_LABEL[i] ?? i).join(', ') || '—'}</div>
                {r.question && <div className="bg-amber-50 rounded p-2">Question: {r.question}</div>}
                <div className="rounded-lg border border-gray-200 p-2 flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-navy-700">Demo</span>
                  <a className="text-teal-700 underline" href={`/demo/${r.demo_token}`} target="_blank" rel="noreferrer">Open their demo</a>
                  <a className="text-teal-700 underline" href={`https://wa.me/${r.phone}?text=${encodeURIComponent(inviteText(r))}`} target="_blank" rel="noreferrer">Message them on WhatsApp</a>
                  <button className="text-teal-700 underline" onClick={() => navigator.clipboard?.writeText(inviteText(r))}>Copy message</button>
                  <span className="text-gray-300">|</span>
                  {r.business_id ? (
                    <><span className="text-green-700 font-semibold">✓ Account created (pending)</span><a className="text-teal-700 underline" href={`/business/print/qr/${r.business_id}`} target="_blank" rel="noreferrer">QR poster</a></>
                  ) : (
                    <button className="px-3 py-1 rounded-lg border text-xs font-semibold disabled:opacity-50" disabled={prepBusy === r.id} onClick={() => { if (window.confirm('Create their real account (pending)? Do this only after they have agreed to start.')) void prepare(r.id) }}>{prepBusy === r.id ? 'Creating…' : 'Make it live: create account'}</button>
                  )}
                  <span className="text-xs text-gray-500">{r.business_id ? 'They claim it by signing in with their mobile. Approve it in Pending to put the page and QR live.' : 'The demo is open to them now. Create the real account only once they start.'}</span>
                </div>
                <textarea className="input-field" rows={2} placeholder="Team notes" defaultValue={r.notes ?? ''} onBlur={e => { if ((e.target.value || '') !== (r.notes ?? '')) void update(r.id, r.status, e.target.value) }} />
              </div>
            )}
          </div>
        ))}
        {!shown.length && <p className="text-sm text-gray-500">No registrations yet.</p>}
      </div>
    </div>
  )
}
