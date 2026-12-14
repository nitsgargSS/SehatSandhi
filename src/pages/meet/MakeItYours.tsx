import { useState } from 'react'
import { activeConfig } from '../../lib/env'

// The rest of the questions, on the doctor's own demo page (0374). Short groups, saved one at a time. What
// they add changes the demo: their hours, fee and services appear on their page and in their billing.

export type Profile = {
  hours?: string; fee?: number; services?: { name: string; fee: number }[]
  doctors?: number; staff?: number; system?: string; system_name?: string; years?: number
  rate_ease?: number; rate_speed?: number; rate_support?: number; rate_price?: number
  marketing_channels?: string[]; marketing_tool?: string; marketing_wish?: string
  wishes?: string; interests?: string[]; question?: string
}

const CHANNELS: [string, string][] = [['website', 'Our own website'], ['google', 'Google Business Profile (Maps)'], ['social', 'Facebook / Instagram'], ['whatsapp', 'WhatsApp messages to patients'], ['listing', 'Listings (Practo, Justdial and similar)'], ['ads', 'Paid ads'], ['none', 'None of these']]
const INTERESTS: [string, string][] = [['demo', 'A short demo call'], ['free_month', 'Try it free for a month'], ['setup_for_me', 'Set up my clinic for me'], ['quote', 'Send me the price'], ['abha_updates', 'Keep me updated on ABHA']]
const label = 'block text-xs font-semibold text-gray-600 mb-1'

async function save(token: string, fields: Record<string, unknown>): Promise<string | null> {
  try {
    const { url, anon } = activeConfig()
    const res = await fetch(`${url}/functions/v1/event-profile`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` }, body: JSON.stringify({ token, ...fields }) })
    const body = await res.json().catch(() => ({}))
    return res.ok && body.ok ? null : (body.error || 'Could not save. Please try again.')
  } catch { return 'Could not save. Please check your connection.' }
}

function Group({ title, hint, done, children, onSave }: { title: string; hint: string; done: boolean; children: React.ReactNode; onSave: () => Promise<string | null> }) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | string>('idle')
  return (
    <div className="bg-white border border-gray-200 rounded-2xl">
      <button className="w-full text-left p-4 flex items-center gap-3" onClick={() => setOpen(o => !o)}>
        <span className={`w-6 h-6 rounded-full grid place-items-center text-xs font-bold ${done || state === 'saved' ? 'bg-teal-600 text-white' : 'bg-gray-100 text-gray-500'}`}>{done || state === 'saved' ? '✓' : ''}</span>
        <span className="flex-1"><b className="text-navy-700 block">{title}</b><span className="text-xs text-gray-500">{hint}</span></span>
        <span className="text-gray-400">{open ? '–' : '+'}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-3">
          {children}
          {state !== 'idle' && state !== 'busy' && state !== 'saved' && <p className="text-sm text-red-600">{state}</p>}
          <button className="btn-teal text-sm py-2 px-4 disabled:opacity-50" disabled={state === 'busy'} onClick={async () => { setState('busy'); const e = await save2(onSave); setState(e ?? 'saved') }}>{state === 'busy' ? 'Saving…' : state === 'saved' ? 'Saved ✓ Save again' : 'Save'}</button>
        </div>
      )}
    </div>
  )
}
const save2 = (f: () => Promise<string | null>) => f()

export default function MakeItYours({ token, profile, vertical, onSaved }: { token: string; profile: Profile; vertical: string; onSaved: () => void }) {
  const p = profile
  const [hours, setHours] = useState(p.hours ?? '')
  const [fee, setFee] = useState(p.fee != null ? String(p.fee) : '')
  const [services, setServices] = useState<{ name: string; fee: string }[]>(() => (p.services?.length ? p.services.map(s => ({ name: s.name, fee: String(s.fee) })) : [{ name: '', fee: '' }, { name: '', fee: '' }, { name: '', fee: '' }]))
  const [doctors, setDoctors] = useState(p.doctors != null ? String(p.doctors) : '')
  const [staff, setStaff] = useState(p.staff != null ? String(p.staff) : '')
  const [sysName, setSysName] = useState(p.system_name ?? '')
  const [years, setYears] = useState(p.years != null ? String(p.years) : '')
  const [rate, setRate] = useState<Record<string, number>>({ rate_ease: p.rate_ease ?? 0, rate_speed: p.rate_speed ?? 0, rate_support: p.rate_support ?? 0, rate_price: p.rate_price ?? 0 })
  const [channels, setChannels] = useState<string[]>(p.marketing_channels ?? [])
  const [tool, setTool] = useState(p.marketing_tool ?? '')
  const [mwish, setMwish] = useState(p.marketing_wish ?? '')
  const [wishes, setWishes] = useState(p.wishes ?? '')
  const [interests, setInterests] = useState<string[]>(p.interests ?? [])
  const [question, setQuestion] = useState(p.question ?? '')
  const [email, setEmail] = useState('')
  const onSoftware = p.system === 'software' || p.system === 'partial'
  const wrap = async (fields: Record<string, unknown>) => { const e = await save(token, fields); if (!e) onSaved(); return e }
  const tog = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter(x => x !== v) : [...list, v])

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-xl font-bold text-navy-700">Make this demo yours</h2>
        <p className="text-sm text-gray-500">Answer what you like, in any order. Your hours, fee and services will appear on your page and in your billing. Each part saves on its own.</p>
      </div>

      <Group title="Your clinic" hint="Hours, fee and the services you charge for" done={!!(p.hours || p.fee || p.services?.length)}
        onSave={() => wrap({ hours, fee, services: services.filter(s => s.name.trim()).map(s => ({ name: s.name, fee: Number(s.fee) || 0 })), doctors, staff })}>
        <label className="block"><span className={label}>Your working hours</span><input className="input-field" value={hours} onChange={e => setHours(e.target.value)} maxLength={120} placeholder="e.g. Mon–Sat, 10 am – 6 pm" /></label>
        <label className="block max-w-xs"><span className={label}>Consultation fee (₹)</span><input className="input-field" inputMode="numeric" value={fee} onChange={e => setFee(e.target.value)} maxLength={7} /></label>
        <div>
          <span className={label}>Other services and their fees (optional)</span>
          <div className="space-y-2">{services.map((s, i) => (
            <div key={i} className="flex gap-2"><input className="input-field" placeholder="Service" value={s.name} maxLength={40} onChange={e => setServices(x => x.map((y, j) => j === i ? { ...y, name: e.target.value } : y))} />
              <input className="input-field w-28" placeholder="₹" inputMode="numeric" value={s.fee} maxLength={7} onChange={e => setServices(x => x.map((y, j) => j === i ? { ...y, fee: e.target.value } : y))} /></div>))}</div>
        </div>
        <div className="grid grid-cols-2 gap-3 max-w-sm">
          <label className="block"><span className={label}>Doctors</span><input className="input-field" inputMode="numeric" value={doctors} onChange={e => setDoctors(e.target.value)} maxLength={3} /></label>
          <label className="block"><span className={label}>Staff</span><input className="input-field" inputMode="numeric" value={staff} onChange={e => setStaff(e.target.value)} maxLength={4} /></label>
        </div>
      </Group>

      <Group title="How you run today" hint="Your current software, and how well it works for you" done={!!(p.system_name || p.rate_ease)}
        onSave={() => wrap({ system_name: sysName, years_using: years, ...(onSoftware ? rate : {}) })}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block"><span className={label}>Software or tool you use</span><input className="input-field" value={sysName} onChange={e => setSysName(e.target.value)} maxLength={80} /></label>
          <label className="block"><span className={label}>For how many years?</span><input className="input-field" inputMode="numeric" value={years} onChange={e => setYears(e.target.value)} maxLength={2} /></label>
        </div>
        {onSoftware && (
          <div className="space-y-2">
            <p className="text-xs text-gray-500">Rate it from 1 (poor) to 5 (excellent)</p>
            {([['rate_ease', 'Easy to use'], ['rate_speed', 'Speed'], ['rate_support', 'Support'], ['rate_price', 'Value for money']] as const).map(([k, l]) => (
              <div key={k} className="flex items-center gap-3 flex-wrap"><span className="text-sm text-gray-700 w-40">{l}</span>
                <div className="flex gap-1">{[1, 2, 3, 4, 5].map(r => <button key={r} type="button" onClick={() => setRate(x => ({ ...x, [k]: x[k] === r ? 0 : r }))} className={`w-9 h-9 rounded-lg border text-sm font-semibold ${rate[k] === r ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-gray-600 border-gray-200'}`}>{r}</button>)}</div></div>
            ))}
          </div>
        )}
      </Group>

      <Group title="Reaching patients" hint="What you use today to get patients, and what you would improve" done={!!(p.marketing_channels?.length || p.marketing_wish)}
        onSave={() => wrap({ marketing_channels: channels, marketing_tool: tool, marketing_wish: mwish })}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">{CHANNELS.map(([k, l]) => <label key={k} className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1" checked={channels.includes(k)} onChange={() => tog(channels, setChannels, k)} />{l}</label>)}</div>
        <label className="block"><span className={label}>Any automated marketing tool you use? (optional)</span><input className="input-field" value={tool} onChange={e => setTool(e.target.value)} maxLength={120} /></label>
        <label className="block"><span className={label}>How would you like to improve your online marketing? A few words (optional)</span><textarea className="input-field" rows={2} value={mwish} onChange={e => setMwish(e.target.value)} maxLength={600} /></label>
      </Group>

      <Group title="What you want from us" hint={`What you would like to change${vertical === 'pharmacy' || vertical === 'lab' ? '' : ', and your next step'}`} done={!!(p.wishes || p.interests?.length || p.question)}
        onSave={() => wrap({ wishes, interests, question, ...(email.trim() ? { email } : {}) })}>
        <label className="block"><span className={label}>What would you most like to change or see?</span><textarea className="input-field" rows={3} value={wishes} onChange={e => setWishes(e.target.value)} maxLength={1500} /></label>
        <div className="space-y-2">{INTERESTS.map(([k, l]) => <label key={k} className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1" checked={interests.includes(k)} onChange={() => tog(interests, setInterests, k)} />{l}</label>)}</div>
        <label className="block"><span className={label}>One question for us</span><textarea className="input-field" rows={2} value={question} onChange={e => setQuestion(e.target.value)} maxLength={1500} /></label>
        <label className="block"><span className={label}>Email (optional)</span><input className="input-field" type="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={200} /></label>
      </Group>
    </div>
  )
}
