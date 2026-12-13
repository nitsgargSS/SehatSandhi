import { useEffect, useState } from 'react'
import { CheckCircle2, MessageCircle, Send } from 'lucide-react'
import { activeConfig } from '../lib/env'
import SiteHeader, { PageShell } from '../components/SiteHeader'
import SiteFooter from '../components/SiteFooter'
import { phoneProblem } from '../lib/credentials'
import PhoneError from '../components/PhoneError'
import { CALL_NUMBER } from '../types'

// The doctors' meet: registration plus a three-minute survey, in Hindi and English together.
// Posts to the event-register edge function (0367). Not for search engines: it is shared by QR and
// message with the doctors invited. The same mobile filling it twice updates the same entry.

const GAPS: [string, string][] = [
  ['queue', 'Waiting room and queue · प्रतीक्षालय और कतार'],
  ['billing', 'Billing and collections · बिलिंग और भुगतान'],
  ['records', 'Patient records and history · मरीज़ का रिकॉर्ड'],
  ['followup', 'Follow-ups and reminders · फ़ॉलो-अप और रिमाइंडर'],
  ['pharmacy', 'Pharmacy · फ़ार्मेसी'],
  ['lab', 'Lab and reports · लैब और रिपोर्ट'],
  ['reach', 'Reaching new patients · नए मरीज़ों तक पहुँच'],
  ['abha', 'ABHA / ABDM · आभा / एबीडीएम'],
  ['reports', 'Reports and numbers · रिपोर्ट और आँकड़े'],
  ['staff', 'Staff and their work · स्टाफ़ और काम का बँटवारा'],
]
const INTERESTS: [string, string][] = [
  ['demo', 'See a short demo · छोटा डेमो देखना'],
  ['free_month', 'Try it free for a month · एक महीना मुफ़्त आज़माना'],
  ['setup_for_me', 'Set up my clinic for me · मेरा क्लिनिक आप सेट कर दें'],
  ['quote', 'Send me the price · क़ीमत बताइए'],
  ['abha_updates', 'Keep me updated on ABHA · आभा की जानकारी दें'],
]
const RATE = ['1', '2', '3', '4', '5']

type F = {
  name: string; phone: string; email: string; speciality: string; clinic_name: string; city: string
  doctors: string; staff: string; beds: string
  current_system: '' | 'none' | 'paper' | 'software'; system_name: string; years_using: string
  rate_ease: string; rate_speed: string; rate_support: string; rate_price: string
  gaps: string[]; gaps_other: string; wishes: string; interests: string[]; question: string
  consent: boolean; website: string
}
const empty: F = {
  name: '', phone: '', email: '', speciality: '', clinic_name: '', city: '', doctors: '', staff: '', beds: '',
  current_system: '', system_name: '', years_using: '', rate_ease: '', rate_speed: '', rate_support: '', rate_price: '',
  gaps: [], gaps_other: '', wishes: '', interests: [], question: '', consent: false, website: '',
}

export default function DoctorsMeet() {
  const [f, setF] = useState<F>(empty)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)

  useEffect(() => {
    document.title = 'Doctors’ meet · Sehatsandhi'
    const m = document.createElement('meta'); m.name = 'robots'; m.content = 'noindex, nofollow'; document.head.appendChild(m)
    return () => { m.remove() }
  }, [])

  const set = <K extends keyof F>(k: K, v: F[K]) => setF(x => ({ ...x, [k]: v }))
  const toggle = (k: 'gaps' | 'interests', v: string) => setF(x => ({ ...x, [k]: x[k].includes(v) ? x[k].filter(y => y !== v) : [...x[k], v] }))
  const text = (k: keyof F) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set(k, e.target.value as never)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('')
    { const bad = phoneProblem(f.phone, true); if (bad) { setErr(bad); return } }
    if (f.name.trim().length < 2) { setErr('Please tell us your name. · कृपया अपना नाम लिखें।'); return }
    if (!f.consent) { setErr('Please tick the box so we can contact you. · कृपया बॉक्स पर टिक करें।'); return }
    setBusy(true)
    try {
      const { url, anon } = activeConfig()
      const res = await fetch(`${url}/functions/v1/event-register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: anon, Authorization: `Bearer ${anon}` },
        body: JSON.stringify({ ...f, event: 'doctors-meet', lang: 'hi-en' }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.ok) throw new Error(body.error || 'Could not send. Please try again.')
      setDone(true); window.scrollTo({ top: 0 })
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
            <h1 className="text-2xl font-bold text-navy-700">Thank you, {f.name.split(' ')[0]} · धन्यवाद</h1>
            <p className="text-gray-600 mt-2">We have your details. We will set up your clinic page and get in touch.<br />आपकी जानकारी हमें मिल गई है। हम आपका क्लिनिक सेटअप तैयार करके आपसे संपर्क करेंगे।</p>
            <p className="text-gray-600 mt-4 text-sm">Any question, any time, on WhatsApp · कोई भी सवाल, कभी भी, व्हाट्सऐप पर:</p>
            <a href={wa} target="_blank" rel="noreferrer" className="btn-teal mt-3 inline-flex"><MessageCircle className="w-4 h-4" /> Ask us on WhatsApp</a>
            <p className="text-xs text-gray-400 mt-4">You can fill this form again with the same mobile number to change an answer. · बदलाव के लिए वही मोबाइल नंबर डालकर फ़ॉर्म फिर भरें।</p>
          </div>
        </PageShell>
        <SiteFooter />
      </div>
    )
  }

  const stars = (k: 'rate_ease' | 'rate_speed' | 'rate_support' | 'rate_price', en: string, hi: string) => (
    <div className="flex items-center gap-3 flex-wrap">
      <span className="text-sm text-gray-700 w-48">{en} · {hi}</span>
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
        <form onSubmit={submit} className="max-w-2xl space-y-5" noValidate>
          <div>
            <h1 className="text-3xl font-bold text-navy-700">Doctors’ meet · डॉक्टर्स मीट</h1>
            <p className="text-gray-500 mt-1">Register in two minutes and tell us how your clinic runs today. We will prepare your own clinic page and QR poster before you leave.<br />दो मिनट में रजिस्टर करें और बताइए आपका क्लिनिक आज कैसे चलता है। हम आपका अपना क्लिनिक पेज और QR पोस्टर तैयार करेंगे।</p>
          </div>

          <section className="card space-y-3">
            <h2 className="font-bold text-navy-700">1. About you · आपके बारे में</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block"><span className={label}>Name · नाम *</span>
                <input className="input-field" value={f.name} onChange={text('name')} maxLength={100} autoComplete="name" required /></label>
              <label className="block"><span className={label}>Mobile · मोबाइल *</span>
                <input className="input-field" value={f.phone} onChange={text('phone')} inputMode="tel" maxLength={15} autoComplete="tel" placeholder="98765 43210" required />
                <PhoneError value={f.phone} /></label>
              <label className="block"><span className={label}>Speciality · विशेषज्ञता</span>
                <input className="input-field" value={f.speciality} onChange={text('speciality')} maxLength={80} placeholder="e.g. Eye, Dental, General" /></label>
              <label className="block"><span className={label}>Clinic or hospital name · क्लिनिक / अस्पताल का नाम</span>
                <input className="input-field" value={f.clinic_name} onChange={text('clinic_name')} maxLength={120} /></label>
              <label className="block"><span className={label}>City · शहर</span>
                <input className="input-field" value={f.city} onChange={text('city')} maxLength={80} /></label>
              <label className="block"><span className={label}>Email (optional) · ईमेल</span>
                <input className="input-field" type="email" value={f.email} onChange={text('email')} maxLength={200} autoComplete="email" /></label>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <label className="block"><span className={label}>Doctors · डॉक्टर</span><input className="input-field" inputMode="numeric" value={f.doctors} onChange={text('doctors')} maxLength={3} /></label>
              <label className="block"><span className={label}>Staff · स्टाफ़</span><input className="input-field" inputMode="numeric" value={f.staff} onChange={text('staff')} maxLength={4} /></label>
              <label className="block"><span className={label}>Beds · बिस्तर</span><input className="input-field" inputMode="numeric" value={f.beds} onChange={text('beds')} maxLength={4} /></label>
            </div>
          </section>

          <section className="card space-y-3">
            <h2 className="font-bold text-navy-700">2. How you run today · आज आप कैसे चलाते हैं</h2>
            <label className="block"><span className={label}>What do you use now? · अभी क्या इस्तेमाल करते हैं?</span>
              <select className="input-field" value={f.current_system} onChange={text('current_system')}>
                <option value="">—</option>
                <option value="none">Nothing yet · कुछ नहीं</option>
                <option value="paper">Paper registers · काग़ज़ के रजिस्टर</option>
                <option value="software">Software · सॉफ़्टवेयर</option>
              </select></label>
            {f.current_system === 'software' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block"><span className={label}>Which one? · कौन सा?</span><input className="input-field" value={f.system_name} onChange={text('system_name')} maxLength={80} /></label>
                <label className="block"><span className={label}>For how many years? · कितने साल से?</span><input className="input-field" inputMode="numeric" value={f.years_using} onChange={text('years_using')} maxLength={2} /></label>
              </div>
            )}
            {f.current_system === 'software' && (
              <div className="space-y-2">
                <p className="text-xs text-gray-500">Rate it from 1 (poor) to 5 (excellent) · 1 (कमज़ोर) से 5 (बहुत अच्छा)</p>
                {stars('rate_ease', 'Easy to use', 'इस्तेमाल में आसान')}
                {stars('rate_speed', 'Speed', 'तेज़ी')}
                {stars('rate_support', 'Support', 'सहायता')}
                {stars('rate_price', 'Value for money', 'क़ीमत के हिसाब से')}
              </div>
            )}
            <div>
              <span className={label}>Where do you lose time or money? Tick all · कहाँ समय या पैसा जाता है? सब चुनें</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {GAPS.map(([k, l]) => (
                  <label key={k} className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1" checked={f.gaps.includes(k)} onChange={() => toggle('gaps', k)} />{l}</label>
                ))}
              </div>
              <input className="input-field mt-2" value={f.gaps_other} onChange={text('gaps_other')} maxLength={200} placeholder="Something else · कुछ और" />
            </div>
            <label className="block"><span className={label}>What would you most like to change or see? · आप सबसे ज़्यादा क्या बदलना या देखना चाहेंगे?</span>
              <textarea className="input-field" rows={3} value={f.wishes} onChange={text('wishes')} maxLength={1500} /></label>
          </section>

          <section className="card space-y-3">
            <h2 className="font-bold text-navy-700">3. Next step · अगला कदम</h2>
            <div className="space-y-2">
              {INTERESTS.map(([k, l]) => (
                <label key={k} className="flex items-start gap-2 text-sm text-gray-700"><input type="checkbox" className="mt-1" checked={f.interests.includes(k)} onChange={() => toggle('interests', k)} />{l}</label>
              ))}
            </div>
            <label className="block"><span className={label}>One question for us · हमसे एक सवाल</span>
              <textarea className="input-field" rows={3} value={f.question} onChange={text('question')} maxLength={1500} /></label>
          </section>

          <input type="text" name="website" value={f.website} onChange={text('website')} tabIndex={-1} autoComplete="off" aria-hidden="true"
            style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, opacity: 0 }} />
          <label className="flex items-start gap-2 text-sm text-gray-700">
            <input type="checkbox" className="mt-1" checked={f.consent} onChange={e => set('consent', e.target.checked)} />
            <span>I agree that Sehatsandhi may contact me about this and keep these details to set up my clinic page. See the <a className="text-teal-700 underline" href="/privacy" target="_blank" rel="noreferrer">privacy policy</a>. · मैं सहमत हूँ कि सेहतसंधि इस बारे में मुझसे संपर्क करे और मेरी जानकारी क्लिनिक पेज बनाने के लिए रखे।</span>
          </label>
          {err && <p className="text-sm text-red-600">{err}</p>}
          <button type="submit" disabled={busy} className="btn-teal disabled:opacity-50"><Send className="w-4 h-4" /> {busy ? 'Sending… · भेज रहे हैं…' : 'Register · रजिस्टर करें'}</button>
        </form>
      </PageShell>
      <SiteFooter />
    </div>
  )
}
