import { useEffect, useState } from 'react'
import { AdminTrial, adminTrialDaysSet, adminTrialDecide, adminTrials } from '../../lib/trialApi'
import { supabase } from '../../lib/supabase'

// Admin → Free trials (0345): switch the offer on or off, approve or refuse
// requests, and see the months that are running. The month starts on approval.

const day = (d: string | null) => d
  ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  : ''
const ADDON_NAME: Record<string, string> = { opd: 'OPD', ipd: 'IPD', pathology: 'Pathology', diagnostics: 'Diagnostics', pharmacy: 'Pharmacy' }
const daysLeft = (d: string | null) => d ? Math.max(0, Math.ceil((new Date(`${d}T00:00:00+05:30`).getTime() - Date.now()) / 86_400_000)) : 0

export default function FreeTrialsPanel({ canChange, onChanged }: { canChange: boolean; onChanged: () => void }) {
  const [rows, setRows] = useState<AdminTrial[] | null>(null)
  const [days, setDays] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async () => {
    try {
      const [list, { data }] = await Promise.all([adminTrials(), supabase.rpc('sehat_trial_days')])
      setRows(list); setDays(Number(data) || 0); setError('')
    } catch (e) { setError((e as Error).message) }
  }
  useEffect(() => { load() }, [])

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await fn(); await load(); onChanged() } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  // A database without 0345 yet: nothing to show.
  if (rows === null) return null
  const waiting = rows.filter(r => r.status === 'requested')
  const rest = rows.filter(r => r.status !== 'requested')

  const line = (r: AdminTrial) => (
    <div>
      <div className="font-semibold text-navy-700">{r.name}</div>
      <div className="text-xs text-gray-500 capitalize">
        {r.vertical} · {r.phone}{r.addons.length ? <span className="normal-case"> · {r.addons.map(a => ADDON_NAME[a] ?? a).join(', ')}</span> : ''}
      </div>
    </div>
  )

  return (
    <div className="card shadow-sm mb-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="font-bold text-navy-700">Free first month {waiting.length > 0 && <span className="text-amber-700">· {waiting.length} waiting</span>}</h2>
        <label className="text-sm text-gray-600 flex items-center gap-2">
          <input type="checkbox" checked={days > 0} disabled={!canChange || busy}
            onChange={e => act(() => adminTrialDaysSet(e.target.checked ? 30 : 0))} />
          {days > 0 ? `Offered to new businesses (${days} days)` : 'Not offered'}
        </label>
      </div>
      {error && <p className="text-sm text-red-600 mt-2">{error}</p>}
      {waiting.map(r => (
        <div key={r.business_id} className="flex items-center justify-between gap-3 flex-wrap border-t border-gray-100 pt-3 mt-3 text-sm">
          {line(r)}
          {canChange && (
            <div className="flex gap-2">
              <button disabled={busy} className="btn-teal text-xs disabled:opacity-50"
                onClick={() => { if (window.confirm(`Start the free month for ${r.name} today?`)) act(() => adminTrialDecide(r.business_id, true)) }}>
                Approve — start today
              </button>
              <button disabled={busy} className="btn-outline text-xs disabled:opacity-50"
                onClick={() => { const note = window.prompt(`Why is ${r.name} refused the free month?`); if (note !== null) act(() => adminTrialDecide(r.business_id, false, note)) }}>
                Refuse
              </button>
            </div>
          )}
        </div>
      ))}
      {rest.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-gray-600">Earlier ({rest.length})</summary>
          {rest.map(r => (
            <div key={r.business_id} className="flex items-center justify-between gap-3 flex-wrap border-t border-gray-100 pt-3 mt-3">
              {line(r)}
              <div className="text-xs text-gray-600">
                {r.status === 'approved' ? `Running — ${daysLeft(r.ends_on)} days left, ends ${day(r.ends_on)}`
                  : r.status === 'ended' ? `Ended ${day(r.ends_on)}, not paid`
                  : r.status === 'paid' ? 'Paid' : `Refused${r.note ? ` — ${r.note}` : ''}`}
              </div>
            </div>
          ))}
        </details>
      )}
    </div>
  )
}
