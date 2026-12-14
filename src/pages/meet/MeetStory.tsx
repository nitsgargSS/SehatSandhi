import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { Mock, ProfileCtx, DEFAULT_PROFILE, type MockKind, type MockProfile } from './Mocks'

// The guided walkthrough: pick a path, then it plays through the steps on its own (or tap a step).
// Every step is a real thing the app does; screens are illustrations with made-up names.

type Step = { title: string; text: string; kind: MockKind }
type Path = { id: string; label: string; hint: string; soon?: boolean; steps: Step[] }

export const PATHS: Path[] = [
  { id: 'clinic', label: 'Clinic', hint: 'Fill my clinic. Run it without paperwork.', steps: [
    { title: 'Patients find you', text: 'Your own QR poster and page. A patient scans it, books or checks in.', kind: 'qr' },
    { title: 'They book on WhatsApp', text: 'Hindi-speaking patients are welcome: the menu is in Hindi with English alongside. It walks them through finding a doctor, picking a time, and giving name and age, any time of day.', kind: 'chat' },
    { title: 'Your desk sees the queue', text: 'Booked and walk-in patients in one live list. No shouting, no paper slips.', kind: 'queue' },
    { title: 'Consult and prescribe', text: 'History in front of you. Prescription printed or sent in one tap.', kind: 'visit' },
    { title: 'Bill and collect', text: 'Fees, UPI or cash, receipt to the patient. The day’s collection is ready.', kind: 'bill' },
    { title: 'They come back', text: 'A follow-up reminder on WhatsApp, when you advise a review visit (with the WhatsApp add-on).', kind: 'remind' },
  ] },
  { id: 'places', label: 'Several places', hint: 'One doctor, many places. Patients book the right place and time.', steps: [
    { title: 'Set hours place by place', text: 'For each hospital or clinic you sit at: your days, hours, patients per window, and your fee there.', kind: 'places' },
    { title: 'Patients book by place and time', text: 'At each place they are offered only the days and hours you set for it, and are told which building to go to.', kind: 'placebook' },
    { title: 'Never in two places at once', text: 'When a patient books you at one place, that time is withdrawn at your other places, so a clash cannot happen.', kind: 'queue' },
  ] },
  { id: 'network', label: 'Grow your network', soon: true, hint: 'Coming soon. Invite the labs, pharmacies, hospitals and doctors you work with.', steps: [
    { title: 'Invite a business', text: 'Enter its name and mobile, or share a link on WhatsApp.', kind: 'invite' },
    { title: 'They join with your name on it', text: 'Their first month is free, and they arrive already connected to you.', kind: 'invited' },
    { title: 'See your network grow', text: 'Who you invited, who joined and who is connected: labs, pharmacies, hospitals and doctors.', kind: 'network' },
  ] },
  { id: 'hospital', label: 'Small hospital', hint: 'Beds, ward medicines, pharmacy, lab, discharge.', steps: [
    { title: 'Beds at a glance', text: 'Which beds are free, who is admitted where.', kind: 'beds' },
    { title: 'Charges build as they stay', text: 'Room, medicines and procedures add up to one running bill.', kind: 'ward' },
    { title: 'Ward orders reach the pharmacy', text: 'The pharmacy sees what each bed needs and issues it.', kind: 'wardrx' },
    { title: 'Tests go to your lab', text: 'Orders reach the lab; signed reports come back to the doctor.', kind: 'laborder' },
    { title: 'Discharge with a summary', text: 'Treatment, advice and final bill, printed or sent.', kind: 'discharge' },
  ] },
  { id: 'pharmacy', label: 'Pharmacy', hint: 'Prescriptions in, bills out, stock under control.', steps: [
    { title: 'Prescriptions arrive', text: 'Prescriptions from your clinic or hospital wait at the pharmacy.', kind: 'rxwait' },
    { title: 'Bill in seconds', text: 'Pick the items, print the bill, and the stock reduces.', kind: 'pharmbill' },
    { title: 'Stock you can trust', text: 'Low stock and batches nearing expiry are flagged.', kind: 'stock' },
  ] },
  { id: 'lab', label: 'Lab', hint: 'Orders, results, signed reports.', steps: [
    { title: 'Orders from doctors and walk-ins', text: 'Everything in one list with its status.', kind: 'laborder' },
    { title: 'Enter, sign, send', text: 'Results with normal ranges; the signed report goes to the patient and the doctor.', kind: 'labreport' },
  ] },
  { id: 'referral', label: 'Referrals and ledger', hint: 'Send tests to another lab. Keep a clear account.', steps: [
    { title: 'Send tests to another lab', text: 'Choose a partner lab, its tests at its prices, and who pays.', kind: 'refer' },
    { title: 'The report comes back', text: 'The lab does it and signs it; it returns to the ordering doctor.', kind: 'labreport' },
    { title: 'A clear ledger between you', text: 'Agreed terms between hospital and lab; both see the same lines and a monthly statement.', kind: 'ledger' },
  ] },
  { id: 'abha', label: 'ABHA', hint: 'Be ready for digital health.', steps: [
    { title: 'Create or link ABHA', text: 'With the patient’s own OTP, right at the desk.', kind: 'abha' },
    { title: 'Patient shares by QR', text: 'Scan the counter QR and the registration is done.', kind: 'share' },
  ] },
]

export default function MeetStory({ start = 'clinic', profile = DEFAULT_PROFILE }: { start?: string; profile?: MockProfile }) {
  const [pid, setPid] = useState(start)
  const [i, setI] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [reduced, setReduced] = useState(true)
  const path = PATHS.find(p => p.id === pid)!
  const timer = useRef<number | null>(null)

  useEffect(() => {
    const m = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    setReduced(!!m?.matches); setPlaying(!m?.matches)
  }, [])
  useEffect(() => {
    if (timer.current) window.clearInterval(timer.current)
    if (playing && !reduced) timer.current = window.setInterval(() => setI(x => (x + 1) % path.steps.length), 4200)
    return () => { if (timer.current) window.clearInterval(timer.current) }
  }, [playing, reduced, path.steps.length])

  useEffect(() => { setPid(start); setI(0) }, [start])
  const pick = (id: string) => { setPid(id); setI(0) }
  const step = path.steps[Math.min(i, path.steps.length - 1)]
  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-2" role="tablist">
        {PATHS.map(p => (
          <button key={p.id} role="tab" aria-selected={p.id === pid} onClick={() => pick(p.id)}
            className={`px-3 py-1.5 rounded-full border text-sm font-semibold ${p.id === pid ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-gray-700 border-gray-200'}`}>{p.label}{p.soon && <span className={`ml-1.5 text-[10px] font-bold uppercase ${p.id === pid ? 'text-teal-100' : 'text-amber-600'}`}>soon</span>}</button>
        ))}
      </div>
      <p className="text-sm text-gray-500 mb-4">{path.hint}</p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
        <ol className="space-y-2">
          {path.steps.map((s, n) => (
            <li key={s.title}>
              <button onClick={() => { setI(n); setPlaying(false) }} className={`w-full text-left rounded-xl border p-3 ${n === i ? 'border-teal-600 bg-teal-50' : 'border-gray-200 bg-white'}`}>
                <div className="flex gap-3">
                  <span className={`w-6 h-6 shrink-0 rounded-full text-xs font-bold grid place-items-center ${n === i ? 'bg-teal-600 text-white' : 'bg-gray-100 text-gray-600'}`}>{n + 1}</span>
                  <span><b className="text-navy-700 block">{s.title}</b>{n === i && <span className="text-sm text-gray-600">{s.text}</span>}</span>
                </div>
              </button>
            </li>
          ))}
          <li><button onClick={() => setPlaying(p => !p)} className="text-sm text-teal-700 font-semibold inline-flex items-center gap-1">{playing ? <><Pause className="w-4 h-4" /> Pause</> : <><Play className="w-4 h-4" /> Play</>}</button></li>
        </ol>
        <div aria-live="polite"><ProfileCtx.Provider value={profile}><Mock kind={step.kind} /></ProfileCtx.Provider><p className="text-xs text-gray-400 text-center mt-3">{profile === DEFAULT_PROFILE ? 'Illustration with sample names and numbers' : 'Illustration drawn with your name. Patients and numbers are samples.'}</p></div>
      </div>
    </div>
  )
}
