import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import QRCode from 'qrcode'
import { setHfrId, setHprId } from '../../lib/abdmApi'

// 0287: the clinic's ABDM IDs, under Clinic. ABDM needs both before a clinic
// can share records: the facility's Health Facility Registry ID, and each
// doctor's Healthcare Professionals Registry ID. The owner or a manager sets
// them; the database also lets a doctor set their own.

type Doc = { id: string; full_name: string; hpr_id: string | null }

export default function AbdmSettings({ businessId, canEdit }: { businessId: string; canEdit: boolean }) {
  const [hfr, setHfr] = useState<string | null | undefined>(undefined)
  const [hfrDraft, setHfrDraft] = useState('')
  const [docs, setDocs] = useState<Doc[]>([])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [saved, setSaved] = useState('')

  const load = useCallback(() => {
    supabase.from('businesses').select('hfr_id').eq('id', businessId).maybeSingle()
      .then(({ data }) => { const v = (data as { hfr_id?: string | null } | null)?.hfr_id ?? null; setHfr(v); setHfrDraft(v ?? '') })
    supabase.from('business_practitioners').select('role, practitioners(id, full_name, hpr_id)')
      .eq('business_id', businessId).in('role', ['doctor', 'owner'])
      .then(({ data }) => {
        const list = ((data ?? []) as unknown as { practitioners: Doc | null }[]).map(r => r.practitioners).filter((p): p is Doc => !!p)
        setDocs(list); setDrafts(Object.fromEntries(list.map(d => [d.id, d.hpr_id ?? ''])))
      })
  }, [businessId])
  useEffect(load, [load])

  const run = async (key: string, f: () => Promise<unknown>) => {
    setBusy(key); setErr(''); setSaved('')
    try { await f(); setSaved(key); load() } catch (e) { setErr((e as Error).message) } finally { setBusy('') }
  }

  if (hfr === undefined) return null
  return (
    <div className="space-y-4 text-sm">
      <p className="text-gray-600">
        To share records with a patient's ABHA app, ABDM needs this facility's ID and each doctor's ID. Register at
        {' '}<a className="text-teal-700 underline" href="https://facility.abdm.gov.in" target="_blank" rel="noreferrer">facility.abdm.gov.in</a> and
        {' '}<a className="text-teal-700 underline" href="https://hpr.abdm.gov.in" target="_blank" rel="noreferrer">hpr.abdm.gov.in</a> if you have not, then enter them here.
      </p>

      <div>
        <label className="font-semibold text-navy-700 block mb-1">Health Facility Registry (HFR) ID</label>
        <div className="flex gap-2 flex-wrap items-center">
          <input className="input-field max-w-xs" placeholder="e.g. IN2710000123" value={hfrDraft} disabled={!canEdit}
            onChange={e => setHfrDraft(e.target.value.toUpperCase().replace(/\s/g, ''))} aria-label="HFR ID" />
          {canEdit && hfrDraft !== (hfr ?? '') && (
            <button className="btn-teal text-sm py-2 px-4" disabled={busy === 'hfr'} onClick={() => run('hfr', () => setHfrId(businessId, hfrDraft))}>
              {busy === 'hfr' ? 'Saving…' : 'Save'}
            </button>
          )}
          {saved === 'hfr' && <span className="text-teal-700">Saved</span>}
        </div>
      </div>

      <div>
        <label className="font-semibold text-navy-700 block mb-1">Doctors' Healthcare Professionals Registry (HPR) IDs</label>
        {docs.length === 0 && <p className="text-gray-500">No doctors on the team yet.</p>}
        <div className="space-y-2">
          {docs.map(d => (
            <div key={d.id} className="flex gap-2 flex-wrap items-center">
              <span className="w-44 truncate">{d.full_name}</span>
              <input className="input-field max-w-xs" placeholder="14 digits, or name@hpr.abdm" value={drafts[d.id] ?? ''} disabled={!canEdit}
                onChange={e => setDrafts({ ...drafts, [d.id]: e.target.value })} aria-label={`HPR ID for ${d.full_name}`} />
              {canEdit && (drafts[d.id] ?? '') !== (d.hpr_id ?? '') && (
                <button className="btn-teal text-sm py-2 px-4" disabled={busy === d.id} onClick={() => run(d.id, () => setHprId(businessId, d.id, drafts[d.id] ?? ''))}>
                  {busy === d.id ? 'Saving…' : 'Save'}
                </button>
              )}
              {saved === d.id && <span className="text-teal-700">Saved</span>}
            </div>
          ))}
        </div>
      </div>
      {hfr && <CounterQr hfr={hfr} />}
      {err && <p className="text-red-600">{err}</p>}
    </div>
  )
}

// 0360: the counter QR for Scan & Share. One per counter; keep the counter name the same once printed.
function CounterQr({ hfr }: { hfr: string }) {
  const [counter, setCounter] = useState('OPD1')
  const [img, setImg] = useState('')
  const valid = /^[A-Za-z0-9]{1,20}$/.test(counter)
  useEffect(() => {
    if (!valid) { setImg(''); return }
    const url = `https://phrsbx.abdm.gov.in/share-profile?hip-id=${encodeURIComponent(hfr)}&counter-id=${encodeURIComponent(counter)}`
    QRCode.toDataURL(url, { width: 280, margin: 1 }).then(setImg, () => setImg(''))
  }, [hfr, counter, valid])
  return (
    <div>
      <label className="font-semibold text-navy-700 block mb-1">Counter QR for Scan &amp; Share</label>
      <p className="text-gray-600 mb-2">Patients scan this with their ABHA app, share their profile and get a queue token. Print one per counter and keep its name the same, because a new name starts a new queue.</p>
      <input className="input-field max-w-xs" value={counter} maxLength={20} onChange={e => setCounter(e.target.value.replace(/[^A-Za-z0-9]/g, ''))} aria-label="Counter name" />
      {!valid && <p className="text-red-600">Use 1 to 20 letters or numbers, for example OPD1.</p>}
      {img && (
        <div className="mt-2">
          <img src={img} alt={`Scan and Share QR for counter ${counter}`} width={200} height={200} />
          <button className="btn-teal text-sm py-2 px-4 mt-2" onClick={() => { const w = window.open('', '_blank'); if (w) { w.document.write(`<img src="${img}" width="320"><p style="font:18px sans-serif">Scan with your ABHA app: counter ${counter}</p>`); w.document.close(); w.print() } }}>Print</button>
          <p className="text-xs text-gray-500 mt-1">This is the sandbox QR. The production address is confirmed with NHA when we go live.</p>
        </div>
      )}
    </div>
  )
}
