import { useEffect, useRef, useState } from 'react'
import { BIZ } from './shared'
import { SPECIALITIES } from '../../types'
import { searchPractitioners, PractitionerMatch } from '../../lib/identityApi'
import { searchDoctorsByName, DoctorMatch } from '../../lib/registryLookup'
import { DraftPractitioner } from '../../lib/businessApi'
import { isValidEmail, isValidPhone, isValidRegNumber } from '../../lib/credentials'
import SpecialityChooser from '../../components/SpecialityChooser'

// "The owner is a doctor" (25 Dec 2026). Name, mobile and email were typed just
// above, so only what we do not know is asked. There is no Add button: the
// owner is in the doctors list as soon as the card is complete, and follows any
// later change to the fields above.

const input: React.CSSProperties = {
  padding: '11px 13px', borderRadius: 11, border: `1.5px solid ${BIZ.inputBorder}`,
  fontFamily: 'inherit', fontSize: 15, color: BIZ.ink, background: '#fff', width: '100%',
}

const bare = (name: string) => name.replace(/^\s*(dr|doctor)\b\.?\s*/i, '').trim()

export default function OwnerDoctorCard({ name, phone, email, suggestedSpeciality, value, onChange }: {
  name: string
  phone: string
  email: string
  suggestedSpeciality?: string
  value?: DraftPractitioner
  onChange: (d: DraftPractitioner | null) => void
}) {
  // Already on Sehatsandhi: linked as they are, nothing else to ask.
  const [linked, setLinked] = useState<DraftPractitioner | null>(value?.practitioner_id ? value : null)
  const [speciality, setSpeciality] = useState(value?.speciality ?? suggestedSpeciality ?? '')
  const [other, setOther] = useState<string[]>(value?.other_specialities ?? [])
  const [subs, setSubs] = useState<string[]>(value?.sub_specialities ?? [])
  const [qualification, setQualification] = useState(value?.qualification ?? '')
  const [reg, setReg] = useState(value?.reg_number ?? '')
  const [smcId, setSmcId] = useState(value?.smc_id)
  const [ours, setOurs] = useState<PractitionerMatch[]>([])
  const [register, setRegister] = useState<DoctorMatch[]>([])

  const query = bare(name)
  // A match picked for one name is not evidence for another.
  const pickedFor = useRef(query)
  useEffect(() => {
    if (pickedFor.current === query) return
    pickedFor.current = query
    setLinked(null)
    if (smcId) { setReg(''); setSmcId(undefined) }
  }, [query]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setOurs([]); setRegister([])
    if (query.length < 3) return
    let stale = false
    const t = setTimeout(async () => {
      const [a, b] = await Promise.all([searchPractitioners(query), searchDoctorsByName(query).catch(() => [])])
      if (stale) return
      setOurs(a.slice(0, 3))
      const known = new Set(a.map(o => (o.reg_number ?? '').toUpperCase()).filter(Boolean))
      setRegister(b.filter(d => !known.has(d.regNo.toUpperCase())).slice(0, 5))
    }, 400)
    return () => { stale = true; clearTimeout(t) }
  }, [query])

  const complete = linked
    ? linked
    : name.trim() && speciality && isValidRegNumber(reg) && isValidPhone(phone) && isValidEmail(email)
      ? {
          name: name.trim(), speciality, phone: phone.trim(), email: email.trim(),
          other_specialities: other.filter(x => x !== speciality), sub_specialities: subs,
          qualification: qualification.trim() || undefined, reg_number: reg.trim(), smc_id: smcId,
        }
      : null
  const key = JSON.stringify(complete)
  useEffect(() => { onChange(complete) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const option = (id: string, checked: boolean, pick: () => void, title: string, detail: string) => (
    <label key={id} style={{ display: 'flex', gap: 9, alignItems: 'flex-start', cursor: 'pointer', padding: '7px 0' }}>
      <input type="radio" name="owner-match" checked={checked} onChange={pick} style={{ marginTop: 3, accentColor: BIZ.green }} />
      <span style={{ fontSize: 14, color: BIZ.ink }}>
        <strong>{title}</strong> <span style={{ color: BIZ.mutedWarm, fontSize: 12.5 }}>{detail}</span>
      </span>
    </label>
  )

  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontSize: 14, color: BIZ.ink, overflowWrap: 'anywhere' }}>
        <strong>{name.trim()}</strong>{phone && ` · ${phone}`}{email && ` · ${email}`}
        <span style={{ color: BIZ.mutedWarm, fontSize: 12.5 }}> (from above)</span>
      </div>

      {(ours.length > 0 || register.length > 0) && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>Is this you?</div>
          {ours.map(m => option(m.id, linked?.practitioner_id === m.id, () => setLinked({
            practitioner_id: m.id, name: m.full_name, speciality: m.speciality ?? 'GEN',
            qualification: m.qualification ?? undefined, reg_number: m.reg_number ?? undefined,
            smc_id: m.smc_id ?? undefined, phone: '',
          }), m.full_name, `already on Sehatsandhi${m.reg_number ? ` · Reg ${m.reg_number}` : ''}`))}
          {register.map(d => option(`${d.smcId}-${d.regNo}`, !linked && smcId === d.smcId && reg === d.regNo,
            () => { setLinked(null); setReg(d.regNo); setSmcId(d.smcId) },
            d.name, `${d.council} · Reg ${d.regNo}${d.year ? ` · ${d.year}` : ''}`))}
          {option('none', !linked && !smcId, () => { setLinked(null); setReg(''); setSmcId(undefined) },
            'None of these', "I'll type my registration number")}
        </div>
      )}

      {linked ? (
        <p style={{ fontSize: 12.5, color: BIZ.chipText, margin: '8px 0 0' }}>
          ✓ Your profile on Sehatsandhi will be linked. Nothing more to fill in.
        </p>
      ) : (
        <>
          <div className="grid gap-2.5 grid-cols-1 sm:grid-cols-3" style={{ marginTop: 10 }}>
            <select aria-label="Your speciality" value={speciality} onChange={e => setSpeciality(e.target.value)} style={input}>
              <option value="">Your speciality *</option>
              {SPECIALITIES.map(sp => <option key={sp.id} value={sp.id}>{sp.en}</option>)}
            </select>
            <input placeholder="Qualification — e.g. MBBS, MD" value={qualification}
              onChange={e => setQualification(e.target.value)} style={input} />
            <input placeholder="Registration number *" value={reg}
              onChange={e => { setReg(e.target.value); setSmcId(undefined) }} style={input} />
          </div>
          {speciality && (
            <div style={{ marginTop: 12 }}>
              <SpecialityChooser main={speciality} other={other} subs={subs}
                onChange={(o, s) => { setOther(o); setSubs(s) }} />
            </div>
          )}
        </>
      )}
    </div>
  )
}
