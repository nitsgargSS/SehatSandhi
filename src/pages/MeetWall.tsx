import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { qrDataUrl } from '../lib/qr'

// The big screen for the doctors' meet. Shows the questions the team chose, newest first, and a QR code
// to send one. Refreshes every few seconds. Not for search engines.
type Row = { id: string; first_name: string | null; question: string; status: string }
export default function MeetWall() {
  const [rows, setRows] = useState<Row[]>([])
  const [qr, setQr] = useState('')
  useEffect(() => {
    document.title = 'Questions · Sehatsandhi'
    const m = document.createElement('meta'); m.name = 'robots'; m.content = 'noindex, nofollow'; document.head.appendChild(m)
    qrDataUrl(`${window.location.origin}/meet/ask`, 400).then(setQr).catch(() => undefined)
    return () => { m.remove() }
  }, [])
  useEffect(() => {
    let live = true
    const load = async () => { const { data } = await supabase.rpc('sehat_event_wall', { p_event: 'doctors-meet' }); if (live && data) setRows(data as Row[]) }
    void load(); const t = window.setInterval(load, 4000)
    return () => { live = false; window.clearInterval(t) }
  }, [])
  return (
    <div className="wall" style={{ minHeight: '100vh', background: '#0f172a', color: '#fff', padding: '3vw', display: 'flex', gap: '3vw' }}>
      {/* A phone stacks it: the questions first, the QR code centred under them. A big screen keeps them side by side. */}
      <style>{`@media (max-width: 760px) { .wall { flex-direction: column !important; padding: 20px !important; gap: 24px !important; } .wall-qr { width: 100% !important; max-width: 280px; margin: 0 auto; } }`}</style>
      <div style={{ flex: 1 }}>
        <h1 style={{ fontSize: 'clamp(26px, 3.4vw, 52px)', fontWeight: 800, marginBottom: 16 }}>Your questions</h1>
        {rows.length === 0 && <p style={{ fontSize: 'clamp(18px, 2vw, 30px)', opacity: .7 }}>Scan the code and ask us anything. The questions we pick appear here.</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {rows.map((r, n) => (
            <div key={r.id} style={{ background: r.status === 'answered' ? '#14532d' : '#134e4a', borderRadius: 18, padding: '1.4vw 2vw', opacity: r.status === 'answered' ? .75 : 1, fontSize: n === 0 ? 'clamp(24px, 2.8vw, 44px)' : 'clamp(18px, 2vw, 30px)' }}>
              {r.question}
              <div style={{ fontSize: '0.5em', opacity: .7, marginTop: 6 }}>{r.first_name || 'A doctor'}{r.status === 'answered' ? ' · answered ✓' : ''}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="wall-qr" style={{ width: '24vw', minWidth: 220, textAlign: 'center' }}>
        {qr && <img src={qr} alt="Scan to ask a question" style={{ width: '100%', background: '#fff', borderRadius: 16, padding: 12 }} />}
        <p style={{ fontSize: 'clamp(16px, 1.6vw, 24px)', marginTop: 12 }}>Scan to ask a question</p>
      </div>
    </div>
  )
}
