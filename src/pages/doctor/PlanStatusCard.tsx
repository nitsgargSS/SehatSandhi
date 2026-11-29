import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { WaAccess, getWaAccess } from '../../lib/marketingApi'
import { MyTrial } from '../../lib/trialApi'
import { Business } from '../../types'

// The owner's home page: is the plan paid, until when, and is WhatsApp on.

const dmy = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
const ist = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00+05:30`)
/** term_end is the first day not covered. */
const lastDay = (s: string) => dmy(new Date(ist(s).getTime() - 86_400_000))

export default function PlanStatusCard({ business, trial, onOpen }: {
  business: Business
  trial: MyTrial | null
  onOpen: (tab: 'plan' | 'whatsapp') => void
}) {
  const b = business as Business & { term_start?: string | null; term_end?: string | null }
  const [wa, setWa] = useState<WaAccess | null>(null)
  const [waPlan, setWaPlan] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    getWaAccess(b.id).then(a => { if (live) setWa(a) }, () => { if (live) setWa(null) })
    supabase.from('business_wa_accounts').select('plan').eq('business_id', b.id).maybeSingle()
      .then(({ data }) => { if (live) setWaPlan((data as { plan?: string } | null)?.plan ?? null) })
    return () => { live = false }
  }, [b.id])

  const now = Date.now()
  const running = b.status === 'active' && (!b.term_end || ist(b.term_end).getTime() > now)
  const upcoming = !!b.term_start && ist(b.term_start).getTime() > now

  let plan: { text: string; good: boolean }
  if (running && trial?.status === 'approved' && b.term_end) plan = { text: `Free month until ${lastDay(b.term_end)} · not paid yet`, good: false }
  else if (running && trial?.status === 'paid' && upcoming && b.term_start && b.term_end)
    plan = { text: `Paid ✓ — free until ${lastDay(b.term_start)}, then paid plan until ${lastDay(b.term_end)}`, good: true }
  else if (running) plan = { text: b.term_end ? `Active ✓ until ${lastDay(b.term_end)}` : 'Active ✓', good: true }
  else if (b.term_end) plan = { text: `Ended on ${lastDay(b.term_end)}`, good: false }
  else plan = { text: 'Not paid yet', good: false }

  const name = waPlan === 'pro' ? 'Pro' : 'Basic'
  const until = wa?.expires_on ? ` until ${dmy(ist(wa.expires_on))}` : ''
  const whatsapp = !wa ? null
    : wa.state === 'active' ? { text: `${name} — active ✓${until}`, good: true, action: 'Open' }
    : wa.state === 'grace' ? { text: `${name} — ended, pay to keep it`, good: false, action: 'Renew' }
    : wa.state === 'locked' ? { text: 'Paused — not renewed', good: false, action: 'Renew' }
    : trial?.status === 'approved' ? { text: 'Locked in the free month — pay your full plan to use it', good: false, action: 'Activate' }
    : { text: 'Not added', good: false, action: 'Add' }

  const row = (label: string, value: { text: string; good: boolean }, action: string, tab: 'plan' | 'whatsapp') => (
    <div className="flex items-center justify-between gap-3 flex-wrap text-sm">
      <span><span className="text-gray-500">{label}:</span> <b className={value.good ? 'text-teal-700' : 'text-amber-700'}>{value.text}</b></span>
      <button onClick={() => onOpen(tab)} className="text-teal-700 font-semibold hover:underline">{action}</button>
    </div>
  )

  return (
    <div className="card shadow-sm space-y-2">
      {row('Plan', plan, 'See plan', 'plan')}
      {whatsapp && row('WhatsApp', whatsapp, whatsapp.action, 'whatsapp')}
    </div>
  )
}
