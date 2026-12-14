import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { MessageCircle } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { qrDataUrl } from '../lib/qr'
import { CALL_NUMBER } from '../types'
import SolutionsView from './meet/SolutionsView'
import MakeItYours, { type Profile } from './meet/MakeItYours'

// A doctor's own demo (0372): their name and clinic, sample patients, nothing saved, no login. Opened from
// the link they get after registering for the doctors' meet. Their real account is created only when they
// decide to start registration. Not for search engines.

type Info = { doctor: string; clinic: string; speciality: string | null; city: string | null; beds: number | null; vertical: 'clinic' | 'hospital' | 'pharmacy' | 'lab'; gaps: string[] | null; profile: Profile | null }

const PEOPLE: { name: string; age: number; last: string; phone: string }[] = [
  { name: 'Asha Rani', age: 34, last: '3 Dec · Fever', phone: '98••• •1234' },
  { name: 'Mohan Lal', age: 61, last: '28 Nov · Check-up', phone: '97••• •5521' },
  { name: 'Priya Sharma', age: 27, last: '10 Dec · Follow-up', phone: '99••• •8890' },
  { name: 'Rajesh Kumar', age: 45, last: '1 Dec · Review', phone: '98••• •4417' },
  { name: 'Sunita Devi', age: 52, last: '5 Dec · Test results', phone: '96••• •3308' },
  { name: 'Vikram Singh', age: 39, last: '12 Dec · New patient', phone: '94••• •7765' },
  { name: 'Kavita Jain', age: 29, last: '8 Dec · Dressing', phone: '90••• •2216' },
  { name: 'Harish Gupta', age: 68, last: '30 Nov · BP check', phone: '88••• •6043' },
]
const rs = (n: number) => `₹${n.toLocaleString('en-IN')}`

type Q = { id: number; name: string; status: 'waiting' | 'in' | 'done'; via: string }
const initialQueue = (): Q[] => [
  { id: 1, name: PEOPLE[0].name, status: 'done', via: 'WhatsApp' },
  { id: 2, name: PEOPLE[1].name, status: 'in', via: 'Walk-in' },
  { id: 3, name: PEOPLE[2].name, status: 'waiting', via: 'WhatsApp' },
  { id: 4, name: PEOPLE[3].name, status: 'waiting', via: 'QR check-in' },
  { id: 5, name: PEOPLE[4].name, status: 'waiting', via: 'WhatsApp' },
]
const SERVICES: Record<Info['vertical'], [string, number][]> = {
  clinic: [['Consultation', 500], ['Follow-up visit', 300], ['Dressing', 200], ['Test or procedure', 400]],
  hospital: [['Consultation', 800], ['Bed charge, per day', 1500], ['Procedure', 12000], ['Lab bundle', 1200]],
  pharmacy: [['Medicines (3 items)', 275], ['Medicines (6 items)', 640]],
  lab: [['CBC', 350], ['Thyroid profile', 450], ['Lipid profile', 700]],
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`bg-white border border-gray-200 rounded-2xl p-4 ${className}`}>{children}</div>
}

export default function DemoClinic() {
  const { token } = useParams()
  const [info, setInfo] = useState<Info | null | undefined>(undefined)
  const [tab, setTab] = useState('')
  const [queue, setQueue] = useState<Q[]>(initialQueue)
  const [walkName, setWalkName] = useState('')
  const [search, setSearch] = useState('')
  const [pick, setPick] = useState<string | null>(null)
  const [bills, setBills] = useState<{ name: string; total: number; mode: string }[]>([])
  const [billFor, setBillFor] = useState(PEOPLE[2].name)
  const [chosen, setChosen] = useState<string[]>([])
  const [mode, setMode] = useState('UPI')
  const [beds, setBeds] = useState<(string | null)[]>(['Ramesh K.', null, 'Sunita D.', null, null, 'Anil P.', null, null, 'Geeta M.', null, null, null])
  const [bedName, setBedName] = useState('')
  const [stock, setStock] = useState<[string, number][]>([['Lubricant drops', 42], ['Antibiotic eye drops', 6], ['Tablet X 10s', 120], ['Cough syrup', 9], ['ORS sachet', 55], ['Vitamin D3', 31]])
  const [orders, setOrders] = useState<[string, string, 'sample' | 'result' | 'signed'][]>([['CBC', 'Priya S.', 'sample'], ['Thyroid profile', 'Asha R.', 'result'], ['Lipid profile', 'Mohan L.', 'signed']])
  const [qr, setQr] = useState('')

  useEffect(() => {
    document.title = 'Your clinic demo · Sehatsandhi'
    const m = document.createElement('meta'); m.name = 'robots'; m.content = 'noindex, nofollow'; document.head.appendChild(m)
    return () => { m.remove() }
  }, [])
  const reload = () => supabase.rpc('sehat_event_demo', { p_token: token ?? '' }).then(({ data }) => { const r = (data as Info[] | null)?.[0]; setInfo(r ?? null); return r })
  useEffect(() => { void reload().then(r => { if (r) setTab('solutions') }) }, [token]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { qrDataUrl(window.location.href, 300).then(setQr).catch(() => undefined) }, [])

  const tabs = useMemo(() => {
    if (!info) return []
    const v = info.vertical
    return [
      ['solutions', 'Solutions'], ['yours', 'Make it yours'],
      ...(v === 'pharmacy' ? [['stock', 'Stock']] : v === 'lab' ? [['orders', 'Orders']] : [['queue', 'Queue'], ['patients', 'Patients']]),
      ['billing', 'Billing'],
      ...(v === 'hospital' ? [['beds', 'Beds']] : []),
      ['page', 'Your page'], ['poster', 'QR poster'],
    ] as [string, string][]
  }, [info])

  if (info === undefined) return <div className="min-h-screen grid place-items-center text-gray-500">Loading your demo…</div>
  if (info === null) return <div className="min-h-screen grid place-items-center p-6 text-center"><div><h1 className="text-xl font-bold text-navy-700">This demo link is not valid</h1><p className="text-gray-500 mt-2">Please use the link from your registration, or message us on WhatsApp.</p></div></div>

  const wa = `https://wa.me/${CALL_NUMBER}?text=${encodeURIComponent(`Hello, I am ${info.doctor}. I saw my demo and would like to start.`)}`
  const today = bills.reduce((n, b) => n + b.total, 0)
  const callNext = () => setQueue(q => {
    const next = q.find(x => x.status === 'waiting')
    return q.map(x => (x.status === 'in' ? { ...x, status: 'done' as const } : x === next ? { ...x, status: 'in' as const } : x))
  })
  const addWalk = () => { const n = walkName.trim(); if (!n) return; setQueue(q => [...q, { id: q.length + 1, name: n.slice(0, 40), status: 'waiting', via: 'Walk-in' }]); setWalkName('') }
  const mine = info.profile?.services?.length ? info.profile.services.map(x => [x.name, x.fee] as [string, number]) : null
  const services: [string, number][] = mine ?? (info.profile?.fee ? SERVICES[info.vertical].map(([n, f], i) => (i === 0 ? [n, info.profile!.fee as number] as [string, number] : [n, f] as [string, number])) : SERVICES[info.vertical])
  const total = services.filter(([n]) => chosen.includes(n)).reduce((s, [, f]) => s + f, 0)
  const collect = () => { if (!total) return; setBills(b => [{ name: billFor, total, mode }, ...b]); setChosen([]) }
  const tag = { waiting: 'bg-amber-100 text-amber-700', in: 'bg-green-100 text-green-700', done: 'bg-gray-100 text-gray-500' }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-amber-50 border-b border-amber-200 text-amber-900 text-sm px-4 py-2 text-center">
        This is a demo with sample patients. Nothing here is saved or sent. Your real account is created only when you decide to start.
      </div>
      <header className="bg-teal-700 text-white px-4 py-4">
        <div className="max-w-3xl mx-auto">
          <div className="text-lg font-bold">{info.clinic}</div>
          <div className="text-teal-100 text-sm">{[info.doctor, info.speciality, info.city].filter(Boolean).join(' · ')}</div>
        </div>
      </header>
      <nav className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="max-w-3xl mx-auto flex gap-1 overflow-x-auto px-2">
          {tabs.map(([id, label]) => (
            <button key={id} onClick={() => setTab(id)} className={`px-4 py-3 text-sm font-semibold whitespace-nowrap border-b-2 ${tab === id ? 'border-teal-600 text-teal-700' : 'border-transparent text-gray-500'}`}>{label}</button>
          ))}
        </div>
      </nav>

      <main className="max-w-3xl mx-auto p-4 space-y-4">
        {tab === 'solutions' && (
          <SolutionsView profile={{ doctor: info.doctor, clinic: info.clinic, where: [info.speciality, info.city].filter(Boolean).join(' · ') || 'Your speciality · your city' }} gaps={info.gaps ?? []} onOpenTab={t => { setTab(t); window.scrollTo({ top: 0 }) }} hasTab={t => tabs.some(([id]) => id === t)} />
        )}

        {tab === 'yours' && <MakeItYours token={token ?? ''} profile={info.profile ?? {}} vertical={info.vertical} onSaved={() => void reload()} />}

        {tab === 'queue' && (
          <>
            <Card>
              <div className="flex items-center gap-3 flex-wrap">
                <b className="text-navy-700">Today’s queue</b>
                <span className="text-sm text-gray-500">{queue.filter(q => q.status === 'waiting').length} waiting · {queue.filter(q => q.status === 'done').length} seen</span>
                <span className="flex-1" />
                <button className="btn-teal text-sm py-2 px-4" onClick={callNext}>Call next patient</button>
              </div>
              <ul className="mt-3 divide-y divide-gray-100">
                {queue.map(q => (
                  <li key={q.id} className="py-2.5 flex items-center gap-3 text-sm">
                    <span className="w-10 text-gray-400">T-{String(q.id).padStart(2, '0')}</span>
                    <span className="flex-1 font-medium">{q.name}</span>
                    <span className="text-xs text-gray-400">{q.via}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full ${tag[q.status]}`}>{q.status === 'in' ? 'In room' : q.status === 'done' ? 'Seen' : 'Waiting'}</span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <b className="text-navy-700 text-sm">Add a walk-in</b>
              <div className="flex gap-2 mt-2"><input className="input-field" placeholder="Patient name" value={walkName} onChange={e => setWalkName(e.target.value)} maxLength={40} /><button className="px-4 rounded-lg border text-sm font-semibold" onClick={addWalk}>Add</button></div>
            </Card>
          </>
        )}

        {tab === 'patients' && (
          <Card>
            <input className="input-field" placeholder="Search patients" value={search} onChange={e => setSearch(e.target.value)} />
            <ul className="mt-3 divide-y divide-gray-100">
              {PEOPLE.filter(p => p.name.toLowerCase().includes(search.toLowerCase())).map(p => (
                <li key={p.name}>
                  <button className="w-full text-left py-2.5 text-sm" onClick={() => setPick(pick === p.name ? null : p.name)}>
                    <div className="flex gap-3"><span className="flex-1 font-medium">{p.name}</span><span className="text-gray-400">{p.age} yrs</span></div>
                    {pick === p.name && <div className="mt-2 rounded-lg bg-gray-50 p-3 text-gray-600">Mobile {p.phone}<br />Last visit: {p.last}<br />Prescriptions, bills and reports sit here, in one record.</div>}
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {tab === 'billing' && (
          <>
            <Card>
              <b className="text-navy-700">New bill</b>
              <select className="input-field mt-2" value={billFor} onChange={e => setBillFor(e.target.value)}>{PEOPLE.map(p => <option key={p.name}>{p.name}</option>)}</select>
              <div className="mt-3 space-y-2">
                {services.map(([n, f]) => (
                  <label key={n} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={chosen.includes(n)} onChange={() => setChosen(c => c.includes(n) ? c.filter(x => x !== n) : [...c, n])} /><span className="flex-1">{n}</span><span className="text-gray-500">{rs(f)}</span></label>
                ))}
              </div>
              <div className="flex items-center gap-2 mt-3">
                {['UPI', 'Cash', 'Card'].map(m => <button key={m} onClick={() => setMode(m)} className={`px-3 py-1.5 rounded-full border text-xs font-semibold ${mode === m ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-gray-600'}`}>{m}</button>)}
                <span className="flex-1" /><b>{rs(total)}</b>
              </div>
              <button className="btn-teal mt-3 disabled:opacity-40" disabled={!total} onClick={collect}>Collect and send receipt</button>
            </Card>
            <Card>
              <div className="flex"><b className="text-navy-700 flex-1">Today’s collection</b><b className="text-teal-700">{rs(today)}</b></div>
              {bills.length === 0 ? <p className="text-sm text-gray-500 mt-2">Collect a bill above and it appears here.</p> : <ul className="mt-2 text-sm divide-y divide-gray-100">{bills.map((b, i) => <li key={i} className="py-2 flex"><span className="flex-1">{b.name}</span><span className="text-gray-400 mr-3">{b.mode}</span><span>{rs(b.total)}</span></li>)}</ul>}
            </Card>
          </>
        )}

        {tab === 'beds' && (
          <Card>
            <b className="text-navy-700">Beds · {beds.filter(Boolean).length} occupied, {beds.filter(b => !b).length} free</b>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mt-3">
              {beds.map((b, i) => (
                <button key={i} onClick={() => b && setBeds(x => x.map((y, j) => (j === i ? null : y)))} className={`rounded-xl p-3 text-center text-xs ${b ? 'bg-red-50 text-red-800' : 'bg-green-50 text-green-800'}`}>
                  <div className="font-bold text-sm">B{i + 1}</div>{b ?? 'Free'}{b && <div className="underline mt-1">Discharge</div>}
                </button>
              ))}
            </div>
            <div className="flex gap-2 mt-3"><input className="input-field" placeholder="Patient to admit" value={bedName} onChange={e => setBedName(e.target.value)} maxLength={40} />
              <button className="px-4 rounded-lg border text-sm font-semibold" onClick={() => { const n = bedName.trim(); const i = beds.findIndex(x => !x); if (n && i >= 0) { setBeds(x => x.map((y, j) => (j === i ? n : y))); setBedName('') } }}>Admit</button></div>
          </Card>
        )}

        {tab === 'stock' && (
          <Card>
            <b className="text-navy-700">Stock</b>
            <ul className="mt-2 divide-y divide-gray-100">
              {stock.map(([n, q], i) => (
                <li key={n} className="py-2.5 flex items-center gap-3 text-sm"><span className="flex-1 font-medium">{n}</span>
                  {q < 10 && <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">Low</span>}
                  <span className="text-gray-500 w-14 text-right">{q} left</span>
                  <button className="px-3 py-1 rounded-lg border text-xs font-semibold" onClick={() => setStock(s => s.map((x, j) => (j === i && x[1] > 0 ? [x[0], x[1] - 1] : x)))}>Sell 1</button></li>
              ))}
            </ul>
          </Card>
        )}

        {tab === 'orders' && (
          <Card>
            <b className="text-navy-700">Lab orders</b>
            <ul className="mt-2 divide-y divide-gray-100">
              {orders.map(([t, p, s], i) => (
                <li key={t} className="py-2.5 flex items-center gap-3 text-sm"><span className="flex-1"><b>{t}</b> · {p}</span>
                  <span className="text-xs text-gray-500">{s === 'sample' ? 'Sample taken' : s === 'result' ? 'Result entered' : 'Signed and sent'}</span>
                  {s !== 'signed' && <button className="px-3 py-1 rounded-lg border text-xs font-semibold" onClick={() => setOrders(o => o.map((x, j) => (j === i ? [x[0], x[1], x[2] === 'sample' ? 'result' : 'signed'] : x)))}>{s === 'sample' ? 'Enter result' : 'Sign and send'}</button>}</li>
              ))}
            </ul>
          </Card>
        )}

        {tab === 'page' && (
          <Card>
            <div className="text-xs uppercase tracking-wide text-gray-400">How patients see you</div>
            <h2 className="text-2xl font-bold text-navy-700 mt-1">{info.clinic}</h2>
            <p className="text-gray-600">{[info.speciality, info.city].filter(Boolean).join(' · ') || 'Your speciality and city'}</p>
            <p className="text-gray-600 mt-3">{info.doctor} sees patients {info.profile?.hours ? info.profile.hours : 'Monday to Saturday'}. Book a visit on WhatsApp, or scan the QR code at the clinic.</p>
            {(info.profile?.fee || info.profile?.services?.length) ? (
              <div className="mt-3 text-sm text-gray-700">{info.profile?.fee ? <div>Consultation: <b>{rs(info.profile.fee)}</b></div> : null}{info.profile?.services?.map(x => <div key={x.name}>{x.name}: <b>{rs(x.fee)}</b></div>)}</div>
            ) : null}
            <div className="mt-3 inline-flex items-center gap-2 bg-green-600 text-white rounded-lg px-4 py-2 text-sm font-semibold"><MessageCircle className="w-4 h-4" /> Book on WhatsApp</div>
            <p className="text-xs text-gray-400 mt-3">A page like this, with your own photo, hours and services, goes live when you start.</p>
          </Card>
        )}

        {tab === 'poster' && (
          <Card className="text-center">
            <div className="text-xs uppercase tracking-wide text-gray-400">Sample poster</div>
            <h2 className="text-2xl font-bold text-navy-700 mt-1">{info.clinic}</h2>
            <p className="text-gray-600">Scan to book or check in</p>
            {qr && <img src={qr} alt="Sample QR code" className="mx-auto my-3 w-48 h-48" />}
            <p className="text-xs text-gray-400">Your own QR code, for booking and check-in, is made when your account goes live. This one only opens this demo.</p>
          </Card>
        )}

        <Card className="bg-teal-50 border-teal-200 text-center">
          <b className="text-navy-700">Like what you see?</b>
          <p className="text-sm text-gray-600 mt-1">Start your registration and we will put your real clinic in place. Your first month is free.</p>
          <div className="flex flex-wrap gap-2 justify-center mt-3">
            <a href="/business/register" className="btn-teal">Start my registration</a>
            <a href={wa} target="_blank" rel="noreferrer" className="px-4 py-2 rounded-lg border bg-white text-sm font-semibold">Ask us on WhatsApp</a>
          </div>
        </Card>
      </main>
    </div>
  )
}
