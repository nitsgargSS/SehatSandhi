import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, MessageCircle, Send } from 'lucide-react'
import { activeConfig } from '../lib/env'
import SiteHeader, { PageShell } from '../components/SiteHeader'
import SiteFooter from '../components/SiteFooter'
import { phoneProblem } from '../lib/credentials'
import PhoneError from '../components/PhoneError'
import { CALL_NUMBER } from '../types'
import MeetStory from './meet/MeetStory'
import { SOLUTIONS } from './meet/solutions'
import { DEFAULT_PROFILE, type MockProfile } from './meet/Mocks'

// The doctors' meet: registration plus a three-minute survey, in English.
// Posts to the event-register edge function (0367). Not for search engines: it is shared by QR and
// message with the doctors invited. The same mobile filling it twice updates the same entry.

const INTERESTS: [string, string][] = [
  ['demo', 'See a short demo'],
  ['free_month', 'Try it free for a month'],
  ['setup_for_me', 'Set up my clinic for me'],
  ['quote', 'Send me the price'],
  ['abha_updates', 'Keep me updated on ABHA'],
]
const CHANNELS: [string, string][] = [
  ['website', 'Our own website'],
  ['google', 'Google Business Profile (Maps)'],
  ['social', 'Facebook / Instagram'],
  ['whatsapp', 'WhatsApp messages to patients'],
  ['listing', 'Listings (Practo, Justdial and similar)'],
  ['ads', 'Paid ads'],
  ['none', 'None of these'],
]
const RATE = ['1', '2', '3', '4', '5']

type F = {
  name: string; phone: string; email: string; speciality: string; clinic_name: string; city: string
  doctors: string; staff: string; beds: string
  current_system: '' | 'none' | 'paper' | 'software' | 'partial' | 'other'; system_name: string; years_using: string
  marketing_channels: string[]; marketing_tool: string; marketing_wish: string
  attending: '' | 'yes' | 'maybe' | 'no'; guests: string
  rate_ease: string; rate_speed: string; rate_support: string; rate_price: string
  gaps: string[]; gaps_other: string; wishes: string; interests: string[]; question: string
  consent: boolean; website: string
}
const empty: F = {
  name: '', phone: '', email: '', speciality: '', clinic_name: '', city: '', doctors: '', staff: '', beds: '',
  current_system: '', system_name: '', years_using: '', rate_ease: '', rate_speed: '', rate_support: '', rate_price: '',
  gaps: [], gaps_other: '', wishes: '', interests: [], question: '', consent: false, website: '',
  marketing_channels: [], marketing_tool: '', marketing_wish: '', attending: '', guests: '',
}

export default function DoctorsMeet() {
  // A personal link can carry ?name= and ?phone= (prefilled) and ?ref= (which circle it came from).
  const q = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search)
  const [f, setF] = useState<F>({ ...empty, name: (q.get('name') ?? '').slice(0, 100), phone: (q.get('phone') ?? '').slice(0, 15) })
  const source = (q.get('ref') ?? '').slice(0, 40)
  // The walkthrough is drawn with the doctor's own name and clinic once they have typed them, and opens on the
  // path that fits what they run.
  const profile: MockProfile = useMemo(() => {
    const n = f.name.trim().replace(/^dr\.?\s+/i, '')
    if (n.length < 2) return DEFAULT_PROFILE
    const doctor = `Dr. ${n}`
    return { doctor, clinic: f.clinic_name.trim() || `${doctor}’s Clinic`, where: [f.speciality.trim(), f.city.trim()].filter(Boolean).join(' · ') || DEFAULT_PROFILE.where }
  }, [f.name, f.clinic_name, f.speciality, f.city])
  const startPath = useMemo(() => {
    const t = `${f.clinic_name} ${f.speciality}`.toLowerCase()
    if (/pharm|medical store|chemist/.test(t)) return 'pharmacy'
    if (/lab|patholog|diagnos|scan|imaging/.test(t)) return 'lab'
    if ((Number(f.beds) || 0) > 0 || /hospital/.test(t)) return 'hospital'
    return 'clinic'
  }, [f.clinic_name, f.speciality, f.beds])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)
  const [demo, setDemo] = useState('')

  useEffect(() => {
    document.title = 'Doctors’ meet · Sehatsandhi'
    const m = document.createElement('meta'); m.name = 'robots'; m.content = 'noindex, nofollow'; document.head.appendChild(m)
    return () => { m.remove() }
  }, [])

  const set = <K extends keyof F>(k: K, v: F[K]) => setF(x => ({ ...x, [k]: v }))
  const toggle = (k: 'gaps' | 'interests' | 'marketing_channels', v: string) => setF(x => ({ ...x, [k]: x[k].includes(v) ? x[k].filter(y => y !== v) : [...x[k], v] }))
  const text = (k: keyof F) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set(k, e.target.value as never)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('')
    { const bad = phoneProblem(f.phone, true); if (bad) { setErr(bad); return } }
    if (f.name.trim().length < 2) { setErr('Please tell us your name.'); return }
    if (!f.attending) { setErr('Please tell us if you will attend.'); return }
    if (!f.consent) { setErr('Please tick the box so we can contact you.'); return }
    setBusy(true)
    try {
      const { url, anon } = activeConfig()
      const res = await fetch(`${url}/functions/v1/event-register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` },
        body: JSON.stringify({ ...f, event: 'doctors-meet', lang: 'en', source }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.ok) throw new Error(body.error || 'Could not send. Please try again.')
      setDemo(typeof body.demo === 'string' ? body.demo : ''); setDone(true); window.scrollTo({ top: 0 })
    } catch (e2) { setErr((e2 as Error).message) } finally { setBusy(false) }
  }

  const label = 'block text-xs font-semibold text-gray-600 mb-1'
  const wa = `https://wa.me/${CALL_NUMBER}?text=${encodeURIComponent('Hello, I have a question about Sehatsandhi')}`

  if (done) {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col">
        <SiteHeader />
        <PageShell style={{ paddingTop: 40, paddingBottom: 40, width: '100%' }}>
          <div className="max-w-xl card text-center">
            <CheckCircle2 className="w-10 h-10 text-teal-500 mx-auto mb-3" />
            <h1 className="text-2xl font-bold text-navy-700">Thank you, {f.name.split(' ')[0]}</h1>
            <p className="text-gray-600 mt-2">{f.attending === 'no' ? 'Thank you for letting us know. We will keep you updated.' : 'You are registered. We are preparing your clinic setup for the day. The date, venue and time will be shared with you on WhatsApp.'}</p>
            <p className="text-gray-600 mt-4 text-sm">Any question, any time, on WhatsApp</p>
            {demo && f.attending !== 'no' && (
              <div className="mt-5 rounded-xl bg-teal-50 border border-teal-200 p-4">
                <b className="text-navy-700">Your clinic demo is ready</b>
                <p className="text-sm text-gray-600 mt-1">See {f.clinic_name.trim() || 'your clinic'} in Sehatsandhi with sample patients. No sign-in needed. Save this link.</p>
                <a href={`/demo/${demo}`} className="btn-teal mt-3 inline-flex">Open my clinic demo</a>
              </div>
            )}
            <a href={wa} target="_blank" rel="noreferrer" className="btn-teal mt-4 inline-flex"><MessageCircle className="w-4 h-4" /> Ask us on WhatsApp</a>
            <p className="mt-3 text-sm"><a className="text-teal-700 underline" href="/meet/ask">Or send us a question for the event</a></p>
            <p className="text-xs text-gray-400 mt-4">You can fill this form again with the same mobile number to change an answer.</p>
          </div>
          <div className="max-w-4xl mt-10">
            <h2 className="text-xl font-bold text-navy-700 mb-3">While you wait: see how it works</h2>
            <MeetStory start={startPath} profile={profile} />
          </div>
        </PageShell>
        <SiteFooter />
      </div>
    )
  }

  const stars = (k: 'rate_ease' | 'rate_speed' | 'rate_support' | 'rate_price', en: string) => (
    <div className="flex items-center gap-3 flex-wrap">
      <span className="text-sm text-gray-700 w-48">{en}</span>
      <div className="flex gap-1">
        {RATE.map(r => (
          <button key={r} type="button" onClick={() => set(k, f[k] === r ? '' : r)} aria-label={`${en} ${r} of 5`}
            className={`w-9 h-9 rounded-lg border text-sm font-semibold ${f[k] === r ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-gray-600 border-gray-200'}`}>{r}</button>
        ))}
      </div>
    </div>
  )

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <SiteHeader />
      <PageShell style={{ paddingTop: 32, paddingBottom: 40, width: '100%' }}>
        <div className="max-w-4xl">
          <section className="mb-10">
            <h1 className="text-3xl sm:text-4xl font-bold text-navy-700">Your clinic, set up and ready to try, before you leave</h1>
            <p className="text-gray-600 mt-3 text-lg">Sehatsandhi is one simple system for the clinic, the small hospital, the pharmacy and the lab: patients, queue, billing, records, reminders and referrals, in English and on your phone.</p>
            <p className="text-gray-500 mt-2">Date, venue and time will be shared with you on WhatsApp.</p>
            <a href="#register" className="btn-teal mt-4 inline-flex">Register for the meet</a>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold text-navy-700 mb-1">See how it works</h2>
            <p className="text-gray-500 mb-4">Pick what you run. It plays through a day, step by step.</p>
            <MeetStory start={startPath} profile={profile} />
          </section>

          <section className="mb-10 card">
            <h2 className="text-2xl font-bold text-navy-700 mb-1">Ready for digital health (ABHA / ABDM)</h2>
            <p className="text-gray-600">ABHA creation, linking and sharing are built and in testing on the government’s sandbox. Your patients will be able to create or link their ABHA at your desk with their own OTP, and share their details to register by scanning your QR.</p>
            <p className="text-xs text-gray-400 mt-2">Testing is in progress. We will tell you here and at the meet when it moves forward.</p>
          </section>

          <section className="mb-10">
            <h2 className="text-2xl font-bold text-navy-700 mb-3">What you get</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              {[
                ['Fill my clinic', 'A page and QR poster of your own, WhatsApp booking, and reminders that bring patients back.'],
                ['Run it without paperwork', 'Queue, prescriptions, bills and day-end collection in one place.'],
                ['Run my small hospital', 'Beds, ward medicines, pharmacy, lab and discharge, joined up.'],
                ['Practise at several places', 'Sit at more than one hospital or clinic? Set your days, hours and fee for each place. Patients book the right place and time, and you are never double-booked across places.'],
                ['Speak your patients’ language', 'The WhatsApp assistant works in Hindi, with English alongside, for patients who prefer Hindi.'],
                ['Work with other labs and hospitals', 'Send tests to a partner lab and keep a clear ledger between you.'],
              ].map(([t, d]) => (
                <div key={t} className="card"><b className="text-navy-700">{t}</b><p className="text-gray-600 mt-1">{d}</p></div>
              ))}
            </div>
          </section>
        </div>

        <form id="register" onSubmit={submit} className="max-w-2xl space-y-5 scroll-mt-4" noValidate>
          <div>
            <h2 className="text-3xl font-bold text-navy-700">Register for the meet</h2>
            <p className="text-gray-500 mt-1">Register in two minutes and tell us how your clinic runs today. We will prepare your own clinic page and QR poster before you leave.</p>
          </div>

          <section className="card space-y-3">
            <h2 className="font-bold text-navy-700">Will you attend?</h2>
            <p className="text-xs text-gray-500">The date, venue and time will be shared with you on WhatsApp.</p>
            <div className="flex flex-wrap gap-2">
              {([['yes', 'Yes, I will attend'], ['maybe', 'Maybe'], ['no', 'Cannot make it']] as const).map(([v, l]) => (
                <button key={v} type="button" onClick={() => set('attending', v)}
                  className={`px-4 py-2 rounded-lg border text-sm font-semibold ${f.attending === v ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-gray-700 border-gray-200'}`}>{l}</button>
              ))}
            </div>
            {f.attending !== '' && f.attending !== 'no' && (
              <label className="block max-w-xs"><span className={label}>Anyone coming with you? (assistant, colleague)</span>
                <input className="input-field" inputMode="numeric" value={f.guests} onChange={text('guests')} maxLength={2} placeholder="0" /></label>
            )}
          </section>

          <section className="card space-y-3">
            <h2 className="font-bold text-navy-700">1. About you</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block"><span className={label}>Name *</span>
                <input className="input-field" value={f.name} onChange={text('name')} maxLength={100} autoComplete="name" required /></label>
              <label className="block"><span className={label}>Mobile *</span>
                <input className="input-field" value={f.phone} onChange={text('phone')} inputMode="tel" maxLength={15} autoComplete="tel" placeholder="98765 43210" required />
                <PhoneError value={f.phone} /></label>
              <label className="block"><span className={label}>Speciality</span>
                <input className="input-field" value={f.speciality} onChange={text('speciality')} maxLength={80} placeholder="e.g. Eye, Dental, General" /></label>
              <label className="block"><span className={label}>Clinic or hospital name</span>
                <input className="input-field" value={f.clinic_name} onChange={text('clinic_name')} maxLength={120} /></label>
              <label className="block"><span className={label}>City</span>
                <input className="input-field" value={f.city} onChange={text('city')} maxLength={80} /></label>
              <label className="block"><span className={label}>Email (optional)</span>
                <input className="input-field" type="email" value={f.email} onChange={text('email')} maxLength={200} autoComplete="email" /></label>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <label className="block"><span className={label}>Doctors</span><input className="input-field" inputMode="numeric" value={f.doctors} onChange={text('doctors')} maxLength={3} /></label>
              <label className="block"><span className={label}>Staff</span><input className="input-field" inputMode="numeric" value={f.staff} onChange={text('staff')} maxLength={4} /></label>
              <label className="block"><span className={label}>Beds</span><input className="input-field" inputMode="numeric" value={f.beds} onChange={text('beds')} maxLength={4} /></label>
            </div>
          </section>

          <section className="card space-y-3">
            <h2 className="font-bold text-navy-700">2. How you run today</h2>
            <label className="block"><span className={label}>What do you use now?</span>
              <select className="input-field" value={f.current_system} onChange={text('current_system')}>
                <option value="">—</option>
                <option value="none">Nothing yet</option>
                <option value="paper">Paper registers</option>
                <option value="software">Software for everything</option>
                <option value="partial">Software for some work, paper for the rest</option>
                <option value="other">Something else</option>
              </select></label>
            {['software', 'partial', 'other'].includes(f.current_system) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block"><span className={label}>{f.current_system === 'other' ? 'What do you use?' : 'Which software?'}</span><input className="input-field" value={f.system_name} onChange={text('system_name')} maxLength={80} /></label>
                <label className="block"><span className={label}>For how many years? (optional)</span><input className="input-field" inputMode="numeric" value={f.years_using} onChange={text('years_using')} maxLength={2} /></label>
              </div>
            )}
            {['software', 'partial'].includes(f.current_system) && (
              <div className="space-y-2">
                <p className="text-xs text-gray-500">Rate it from 1 (poor) to 5 (excellent)</p>
                {stars('rate_ease', 'Easy to use')}
                {stars('rate_speed', 'Speed')}
                {stars('rate_support', 'Support')}
                {stars('rate_price', 'Value for money')}
              </div>
            )}
            <div>
              <span className={label}>What would you like to fix? Tick all that matter to you</span>
              <div className="grid grid-cols-1 gap-2">
                {SOLUTIONS.map(sol => (
                  <label key={sol.id} className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer ${f.gaps.includes(sol.id) ? 'border-teal-600 bg-teal-50' : 'border-gray-200 bg-white'}`}>
                    <input type="checkbox" className="mt-1" checked={f.gaps.includes(sol.id)} onChange={() => toggle('gaps', sol.id)} />
                    <span><b className="text-navy-700 text-sm">{sol.title}</b><span className="block text-xs text-gray-500 italic mt-0.5">{sol.problem}</span></span>
                  </label>
                ))}
              </div>
              <input className="input-field mt-2" value={f.gaps_other} onChange={text('gaps_other')} maxLength={200} placeholder="Something else you want to fix? Tell us in your own words" />
            </div>
            <label className="block"><span className={label}>What would you most like to change or see?</span>
              <textarea className="input-field" rows={3} value={f.wishes} onChange={text('wishes')} maxLength={1500} /></label>
          </section>

          <section className="card space-y-3">
            <h2 className="font-bold text-navy-700">3. Online marketing</h2>
            <div>
              <span className={label}>Which of these do you use today to reach patients? Tick all</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {CHANNELS.map(([k, l]) => (
                  <label key={k} className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1" checked={f.marketing_channels.includes(k)} onChange={() => toggle('marketing_channels', k)} />{l}</label>
                ))}
              </div>
            </div>
            <label className="block"><span className={label}>Any automated marketing tool you use? Name it (optional)</span>
              <input className="input-field" value={f.marketing_tool} onChange={text('marketing_tool')} maxLength={120} placeholder="e.g. a posting tool, a messaging tool, an agency" /></label>
            <label className="block"><span className={label}>How would you like to improve your online marketing? A few words (optional)</span>
              <textarea className="input-field" rows={2} value={f.marketing_wish} onChange={text('marketing_wish')} maxLength={600} /></label>
          </section>

          <section className="card space-y-3">
            <h2 className="font-bold text-navy-700">4. Next step</h2>
            <div className="space-y-2">
              {INTERESTS.map(([k, l]) => (
                <label key={k} className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1" checked={f.interests.includes(k)} onChange={() => toggle('interests', k)} />{l}</label>
              ))}
            </div>
            <label className="block"><span className={label}>One question for us</span>
              <textarea className="input-field" rows={3} value={f.question} onChange={text('question')} maxLength={1500} /></label>
          </section>

          <input type="text" name="website" value={f.website} onChange={text('website')} tabIndex={-1} autoComplete="off" aria-hidden="true"
            style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, opacity: 0 }} />
          <label className="flex items-start gap-2 text-sm text-gray-700">
            <input type="checkbox" className="mt-1" checked={f.consent} onChange={e => set('consent', e.target.checked)} />
            <span>I agree that Sehatsandhi may contact me about this and keep these details to set up my clinic page. See the <a className="text-teal-700 underline" href="/privacy" target="_blank" rel="noreferrer">privacy policy</a>.</span>
          </label>
          {err && <p className="text-sm text-red-600">{err}</p>}
          <button type="submit" disabled={busy} className="btn-teal disabled:opacity-50"><Send className="w-4 h-4" /> {busy ? 'Sending…' : 'Register'}</button>
        </form>
      </PageShell>
      {/* On a phone the register button stays in reach while they read. */}
      <a href="#register" className="btn-teal sm:hidden fixed bottom-4 right-4 shadow-lg z-30">Register</a>
      <SiteFooter />
    </div>
  )
}
