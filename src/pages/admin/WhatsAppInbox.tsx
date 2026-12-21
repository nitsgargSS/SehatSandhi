import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'

// 0379: conversations people have with the Sehatsandhi WhatsApp number that we keep — the doctors' meet, and
// anyone who asked to speak to a person. Read here; "Resolved" hands them back to the bot. Replying from
// this screen comes next (it needs the 24-hour window check), so for now call the number shown.

type Thread = { phone: string; name: string | null; topic: string; needs_human: boolean; resolved_at: string | null; last_in_at: string | null; last_text: string | null; updated_at: string }
type Msg = { id: number; direction: 'in' | 'out'; body: string; created_at: string; by_admin: boolean }
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''

export default function WhatsAppInbox() {
  const [threads, setThreads] = useState<Thread[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [picked, setPicked] = useState<'human' | 'all' | null>(null)
  const [err, setErr] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('sehat_admin_wa_threads')
    if (error) { setErr(error.message); return }
    setErr(''); setThreads((data ?? []) as Thread[])
  }, [])
  useEffect(() => { void load(); const t = window.setInterval(load, 10000); return () => window.clearInterval(t) }, [load])
  useEffect(() => {
    if (!open) { setMsgs([]); return }
    const get = async () => { const { data } = await supabase.rpc('sehat_admin_wa_thread', { p_phone: open }); setMsgs((data ?? []) as Msg[]) }
    void get(); const t = window.setInterval(get, 8000); return () => window.clearInterval(t)
  }, [open])

  const waiting = (t: Thread) => t.needs_human && !t.resolved_at
  // Until a choice is made: people waiting for a person if there are any, otherwise everyone.
  const filter = picked ?? (threads.some(waiting) ? 'human' : 'all')
  const list = threads.filter(t => filter === 'all' || waiting(t))
  const resolve = async (phone: string, reopen: boolean) => {
    const { error } = await supabase.rpc('sehat_admin_wa_resolve', { p_phone: phone, p_open: reopen })
    if (error) { setErr(error.message); return }
    await load()
  }
  const cur = threads.find(t => t.phone === open)
  const canReply = !!cur?.last_in_at && Date.now() - Date.parse(cur.last_in_at) < 24 * 3600e3
  const reply = async () => {
    if (!cur || !draft.trim()) return
    setSending(true); setErr('')
    const { data, error } = await supabase.functions.invoke('wa-inbox-reply', { body: { phone: cur.phone, text: draft.trim() } })
    setSending(false)
    if (error || !data?.ok) {
      // A refusal comes back as a response body; read the reason out of it.
      let why = data?.error as string | undefined
      if (!why && error && 'context' in error) { try { why = (await (error as { context: Response }).context.json())?.error } catch { /* fall through */ } }
      setErr(why || 'Could not send. Please try again.'); return
    }
    setDraft('')
    const { data: m } = await supabase.rpc('sehat_admin_wa_thread', { p_phone: cur.phone }); setMsgs((m ?? []) as Msg[])
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <b>{threads.filter(waiting).length} waiting for a person</b>
        <span className="text-gray-500">· {threads.length} conversations kept</span>
        <span className="flex-1" />
        <select className="input-field w-auto" value={filter} onChange={e => setPicked(e.target.value as 'human' | 'all')}>
          <option value="human">Waiting for a person</option><option value="all">All conversations</option>
        </select>
      </div>
      <p className="text-xs text-gray-500">Only the doctors' meet and anyone who asked for a person are kept here. Ordinary patient chats are not stored.</p>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="grid md:grid-cols-[320px_1fr] gap-3">
        <div className="space-y-2">
          {list.map(t => (
            <button key={t.phone} onClick={() => setOpen(t.phone)} className={`card !p-3 w-full text-left ${open === t.phone ? 'ring-2 ring-teal-500' : ''}`}>
              <div className="flex items-center gap-2">
                <b className="flex-1 truncate">{t.name || `+${t.phone}`}</b>
                {waiting(t) && <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700">Needs a person</span>}
              </div>
              <div className="text-xs text-gray-500 truncate">{t.last_text}</div>
              <div className="text-xs text-gray-400">{when(t.last_in_at ?? t.updated_at)}</div>
            </button>
          ))}
          {!list.length && <p className="text-sm text-gray-500">{filter === 'human' ? 'Nobody is waiting.' : 'No conversations yet.'}</p>}
        </div>
        <div className="card !p-3 min-h-[200px]">
          {!cur ? <p className="text-sm text-gray-500">Choose a conversation.</p> : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <b>{cur.name || 'Unknown'}</b>
                <a className="text-teal-700 underline text-sm" href={`tel:+${cur.phone}`}>+{cur.phone}</a>
                <a className="text-teal-700 underline text-sm" href={`https://wa.me/${cur.phone}`} target="_blank" rel="noreferrer">Open in WhatsApp</a>
                <span className="flex-1" />
                {waiting(cur)
                  ? <button className="btn-teal text-xs py-1 px-3" onClick={() => resolve(cur.phone, false)}>Resolved</button>
                  : <button className="px-3 py-1 rounded-lg border text-xs" onClick={() => resolve(cur.phone, true)}>Needs a person again</button>}
              </div>
              <div className="space-y-2 max-h-[60vh] overflow-y-auto">
                {msgs.map(m => (
                  <div key={m.id} className={`flex ${m.direction === 'in' ? 'justify-start' : 'justify-end'}`}>
                    <div className={`max-w-[85%] rounded-xl px-3 py-2 text-sm whitespace-pre-wrap ${m.direction === 'in' ? 'bg-gray-100' : 'bg-teal-50'}`}>
                      {m.body}<div className="text-[10px] text-gray-400 mt-1">{m.direction === 'in' ? 'Doctor' : m.by_admin ? 'Us' : 'Bot'} · {when(m.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
              {canReply ? (
                <div className="flex gap-2 items-end">
                  <textarea className="input-field flex-1" rows={2} maxLength={1000} placeholder="Reply on WhatsApp…" value={draft} onChange={e => setDraft(e.target.value)} />
                  <button className="btn-teal py-2 px-4" disabled={sending || !draft.trim()} onClick={reply}>{sending ? 'Sending…' : 'Send'}</button>
                </div>
              ) : (
                <p className="text-xs text-gray-500">More than 24 hours since they last wrote, so WhatsApp will not deliver a free message. Call them, or wait until they write again.</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
