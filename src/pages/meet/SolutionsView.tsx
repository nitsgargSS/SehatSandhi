import { useMemo, useRef, useState } from 'react'
import { Mock, ProfileCtx, type MockProfile } from './Mocks'
import { SOLUTIONS, STATUS_LABEL, type Solution, type Status } from './solutions'

// The demo's front door: what the doctor wants to fix, not what the software has. Solutions matching what they
// ticked in the survey come first. Each opens as a short story with an honest status.

const CHIP: Record<Status, string> = { live: 'bg-green-100 text-green-700', launching: 'bg-amber-100 text-amber-700', testing: 'bg-amber-100 text-amber-700', soon: 'bg-gray-100 text-gray-500' }

export default function SolutionsView({ profile, gaps, onOpenTab, hasTab }: { profile: MockProfile; gaps: string[]; onOpenTab: (t: string) => void; hasTab: (t: string) => boolean }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [i, setI] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const mine = useMemo(() => new Set(gaps), [gaps])
  const ordered = useMemo(() => {
    const match = (s: Solution) => mine.has(s.id) || s.gaps.some(g => mine.has(g))
    return [...SOLUTIONS].sort((a, b) => Number(match(b)) - Number(match(a)))
  }, [mine])
  const open = SOLUTIONS.find(s => s.id === openId) ?? null
  const choose = (id: string) => { setOpenId(id); setI(0); setTimeout(() => panel.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50) }
  const step = open ? open.steps[Math.min(i, open.steps.length - 1)] : null

  return (
    <div className="space-y-4">
      {hasTab('yours') && (
        <button onClick={() => onOpenTab('yours')} className="w-full text-left bg-teal-50 border border-teal-200 rounded-2xl p-4">
          <b className="text-navy-700">Make this demo yours</b>
          <span className="block text-sm text-gray-600">Add your hours, fee and services, and tell us how you run today. It takes a few minutes, and the demo shows your own details.</span>
        </button>
      )}
      <div>
        <h2 className="text-xl font-bold text-navy-700">What do you want to fix?</h2>
        <p className="text-sm text-gray-500">Pick a problem. We show how it works for {profile.clinic}.</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {ordered.map(s => {
          const match = mine.has(s.id) || s.gaps.some(g => mine.has(g))
          return (
            <button key={s.id} onClick={() => choose(s.id)} className={`text-left bg-white rounded-2xl border p-4 ${openId === s.id ? 'border-teal-600 ring-1 ring-teal-600' : 'border-gray-200'}`}>
              <div className="flex items-start gap-2">
                <b className="text-navy-700 flex-1">{s.title}</b>
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${CHIP[s.status]}`}>{STATUS_LABEL[s.status]}</span>
              </div>
              <p className="text-sm text-gray-600 mt-2 italic">{s.problem}</p>
              {match && <p className="text-xs text-teal-700 font-semibold mt-2">You told us this matters to you</p>}
            </button>
          )
        })}
      </div>

      <div ref={panel}>
        {open && step && (
          <div className="bg-white rounded-2xl border border-teal-200 p-4 sm:p-5">
            <div className="flex items-start gap-2 flex-wrap">
              <h3 className="text-lg font-bold text-navy-700 flex-1">{open.title}</h3>
              <span className={`text-xs font-bold px-2 py-1 rounded-full ${CHIP[open.status]}`}>{STATUS_LABEL[open.status]}</span>
            </div>
            <p className="text-gray-600 italic mt-1">{open.problem}</p>
            <p className="mt-3"><b className="text-navy-700">What changes: </b>{open.change}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-center mt-4">
              <ol className="space-y-2">
                {open.steps.map((s, n) => (
                  <li key={s.title}>
                    <button onClick={() => setI(n)} className={`w-full text-left rounded-xl border p-3 ${n === i ? 'border-teal-600 bg-teal-50' : 'border-gray-200'}`}>
                      <div className="flex gap-3">
                        <span className={`w-6 h-6 shrink-0 rounded-full text-xs font-bold grid place-items-center ${n === i ? 'bg-teal-600 text-white' : 'bg-gray-100 text-gray-600'}`}>{n + 1}</span>
                        <span><b className="text-navy-700 block">{s.title}</b>{n === i && <span className="text-sm text-gray-600">{s.text}</span>}</span>
                      </div>
                    </button>
                  </li>
                ))}
                <li className="flex gap-2">
                  <button className="px-3 py-1.5 rounded-lg border text-sm disabled:opacity-40" disabled={i === 0} onClick={() => setI(x => x - 1)}>Back</button>
                  <button className="btn-teal text-sm py-1.5 px-4 disabled:opacity-40" disabled={i >= open.steps.length - 1} onClick={() => setI(x => x + 1)}>Next</button>
                </li>
              </ol>
              <div><ProfileCtx.Provider value={profile}><Mock kind={step.kind} /></ProfileCtx.Provider><p className="text-xs text-gray-400 text-center mt-3">Illustration with sample patients</p></div>
            </div>
            <p className="mt-4 text-teal-800 bg-teal-50 rounded-xl p-3"><b>The result: </b>{open.result}</p>
            <p className="mt-3 text-sm text-gray-500"><b>Where it stands: </b>{open.note}</p>
            {open.tab && hasTab(open.tab) && <button className="mt-3 px-4 py-2 rounded-lg border text-sm font-semibold" onClick={() => onOpenTab(open.tab as string)}>Try the working screen</button>}
          </div>
        )}
      </div>
    </div>
  )
}
