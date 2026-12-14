import { useEffect, useState } from 'react'
import { Send } from 'lucide-react'
import { activeConfig } from '../lib/env'
import SiteHeader, { PageShell } from '../components/SiteHeader'

// The question page, opened from the QR code on the big screen. Questions go to the team; the ones chosen
// appear on the screen with the asker's first name. Not for search engines.
export default function MeetAsk() {
  const [question, setQuestion] = useState('')
  const [name, setName] = useState('')
  const [website, setWebsite] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [sent, setSent] = useState(false)
  useEffect(() => {
    document.title = 'Ask a question · Sehatsandhi'
    const m = document.createElement('meta'); m.name = 'robots'; m.content = 'noindex, nofollow'; document.head.appendChild(m)
    return () => { m.remove() }
  }, [])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('')
    if (question.trim().length < 3) { setErr('Please type your question.'); return }
    setBusy(true)
    try {
      const { url, anon } = activeConfig()
      const res = await fetch(`${url}/functions/v1/event-question`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` }, body: JSON.stringify({ question, name, website }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.ok) throw new Error(body.error || 'Could not send. Please try again.')
      setSent(true); setQuestion('')
    } catch (e2) { setErr((e2 as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <SiteHeader />
      <PageShell style={{ paddingTop: 32, paddingBottom: 40, width: '100%' }}>
        <form onSubmit={submit} className="max-w-xl card space-y-3" noValidate>
          <h1 className="text-2xl font-bold text-navy-700">Ask us anything</h1>
          <p className="text-gray-500 text-sm">Your question goes to the team. Some appear on the screen, with your first name.</p>
          {sent && <p className="text-green-700 text-sm font-semibold">✓ Thank you. We have your question. You can ask another.</p>}
          <textarea className="input-field" rows={4} maxLength={400} placeholder="Your question" value={question} onChange={e => setQuestion(e.target.value)} />
          <input className="input-field" maxLength={60} placeholder="Your name (optional)" value={name} onChange={e => setName(e.target.value)} />
          <input type="text" value={website} onChange={e => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, opacity: 0 }} />
          {err && <p className="text-sm text-red-600">{err}</p>}
          <button className="btn-teal disabled:opacity-50" disabled={busy}><Send className="w-4 h-4" /> {busy ? 'Sending…' : 'Send'}</button>
        </form>
      </PageShell>
    </div>
  )
}
