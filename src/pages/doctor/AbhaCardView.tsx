import { useState } from 'react'
import { BIZ } from '../business/shared'
import { abhaCard } from '../../lib/abdmApi'

// 0359: view and download the patient's ABHA card (NHA CRT_ABHA_114). Shown right after an ABHA is
// created or verified, while ABDM's session for it is open (30 minutes). The card is whatever ABDM
// returns — an image or a PDF — and is not stored here.

const ghost: React.CSSProperties = { padding: '7px 13px', borderRadius: 8, border: `1px solid ${BIZ.border}`, background: '#fff', cursor: 'pointer', fontSize: 13 }
const toBlob = (b64: string, type: string) => new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type })

export default function AbhaCardView({ businessId, txnId }: { businessId: string; txnId: string }) {
  const [card, setCard] = useState<{ type: string; data: string } | null>(null)
  const [busy, setBusy] = useState<'view' | 'download' | null>(null)
  const [err, setErr] = useState('')

  const view = async () => {
    setBusy('view'); setErr('')
    try { const r = await abhaCard(businessId, txnId, false); setCard({ type: r.contentType, data: r.data }) }
    catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }
  const download = async () => {
    setBusy('download'); setErr('')
    try {
      // ABDM's download address can fail while the view one works (sandbox, 23 Dec 2026):
      // the card is the same, so save that one instead.
      const r = await abhaCard(businessId, txnId, true).catch(() => abhaCard(businessId, txnId, false))
      const ext = r.contentType.includes('pdf') ? 'pdf' : r.contentType.includes('png') ? 'png' : r.contentType.includes('jpeg') ? 'jpg' : 'bin'
      const url = URL.createObjectURL(toBlob(r.data, r.contentType))
      const a = document.createElement('a'); a.href = url; a.download = `abha-card.${ext}`; a.click(); URL.revokeObjectURL(url)
    } catch (e) { setErr((e as Error).message) } finally { setBusy(null) }
  }

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button style={ghost} disabled={busy !== null} onClick={view}>{busy === 'view' ? 'Loading…' : 'View ABHA card'}</button>
        <button style={ghost} disabled={busy !== null} onClick={download}>{busy === 'download' ? 'Preparing…' : 'Download ABHA card'}</button>
      </div>
      {err && <div style={{ fontSize: 13, color: '#b3261e' }}>{err}</div>}
      {card && card.type.startsWith('image/') && <img alt="ABHA card" src={`data:${card.type};base64,${card.data}`} style={{ maxWidth: '100%', width: 420, borderRadius: 8, border: `1px solid ${BIZ.border}` }} />}
      {card && card.type.includes('pdf') && (
        <a href={URL.createObjectURL(toBlob(card.data, card.type))} target="_blank" rel="noreferrer" style={{ fontSize: 13, color: '#0f6b4a' }}>Open the card (PDF)</a>
      )}
    </div>
  )
}
