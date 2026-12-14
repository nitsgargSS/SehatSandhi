import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'

// 0370: the questions sent from attendees' phones. Choose which go on the big screen (/meet/wall).

type Q = { id: string; created_at: string; name: string | null; question: string; status: 'new' | 'shown' | 'answered' | 'hidden' }
const TONE: Record<string, string> = { new: 'bg-amber-100 text-amber-700', shown: 'bg-teal-100 text-teal-700', answered: 'bg-green-100 text-green-700', hidden: 'bg-gray-100 text-gray-500' }

export default function EventQuestions() {
  const [rows, setRows] = useState<Q[]>([])
  const [err, setErr] = useState('')
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('sehat_admin_event_questions', { p_event: 'doctors-meet' })
    if (error) { setErr(error.message); return }
    setErr(''); setRows((data ?? []) as Q[])
  }, [])
  useEffect(() => { void load(); const t = window.setInterval(load, 8000); return () => window.clearInterval(t) }, [load])
  const set = async (id: string, status: Q['status']) => {
    const { error } = await supabase.rpc('sehat_admin_event_question_set', { p_id: id, p_status: status })
    if (error) { setErr(error.message); return }
    await load()
  }
  const list = rows.filter(r => filter === 'all' || r.status === 'new' || r.status === 'shown')
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <b>{rows.filter(r => r.status === 'new').length} new</b>
        <span className="text-gray-500">· {rows.filter(r => r.status === 'shown').length} on the screen · {rows.filter(r => r.status === 'answered').length} answered</span>
        <span className="flex-1" />
        <a className="text-teal-700 underline" href="/meet/wall" target="_blank" rel="noreferrer">Open the big screen</a>
        <select className="input-field w-auto" value={filter} onChange={e => setFilter(e.target.value as 'open' | 'all')}><option value="open">New and on screen</option><option value="all">All</option></select>
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      {list.map(r => (
        <div key={r.id} className="card !p-3">
          <div className="flex items-start gap-3">
            <div className="flex-1"><div>{r.question}</div><div className="text-xs text-gray-500 mt-1">{r.name || 'Anonymous'} · {new Date(r.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div></div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${TONE[r.status]}`}>{r.status}</span>
          </div>
          <div className="flex flex-wrap gap-2 mt-2 text-sm">
            {r.status !== 'shown' && <button className="btn-teal text-xs py-1 px-3" onClick={() => set(r.id, 'shown')}>Show on screen</button>}
            {r.status !== 'answered' && <button className="px-3 py-1 rounded-lg border text-xs" onClick={() => set(r.id, 'answered')}>Mark answered</button>}
            {r.status !== 'hidden' && <button className="px-3 py-1 rounded-lg border text-xs text-gray-600" onClick={() => set(r.id, 'hidden')}>Hide</button>}
            {(r.status === 'hidden' || r.status === 'answered') && <button className="px-3 py-1 rounded-lg border text-xs" onClick={() => set(r.id, 'new')}>Back to new</button>}
          </div>
        </div>
      ))}
      {!list.length && <p className="text-sm text-gray-500">No questions yet.</p>}
    </div>
  )
}
