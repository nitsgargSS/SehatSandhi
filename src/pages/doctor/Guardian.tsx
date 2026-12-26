import { useEffect, useState } from 'react'
import { BIZ } from '../business/shared'
import { RELATIONS, type Guardian } from '../../../supabase/functions/_shared/abdm/guardian'

// A patient under 18: a parent or guardian consents for them. ABDM words no rule for this; it is ours.

const field: React.CSSProperties = { padding: '8px 10px', borderRadius: 8, border: `1px solid ${BIZ.border}`, background: '#fff', fontSize: 13 }

export function GuardianFields({ name, relation, onName, onRelation }: { name: string; relation: string; onName: (v: string) => void; onRelation: (v: string) => void }) {
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <input style={{ ...field, width: 240 }} maxLength={80} placeholder="Parent or guardian's name" aria-label="Parent or guardian's name" value={name} onChange={e => onName(e.target.value)} />
      <select style={field} aria-label="Relation to the patient" value={relation} onChange={e => onRelation(e.target.value)}>
        <option value="">Relation…</option>
        {RELATIONS.map(r => <option key={r} value={r}>{r}</option>)}
      </select>
    </div>
  )
}

/** Shown once ABDM's date of birth says the patient is under 18, before anything is linked. */
export function GuardianConfirm({ patient, initial, onChange }: { patient: string; initial?: Guardian | null; onChange: (g: Guardian | null) => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [relation, setRelation] = useState(initial?.relation ?? '')
  const [agreed, setAgreed] = useState(false)
  const complete = name.trim().length >= 2 && !!relation
  useEffect(() => { onChange(agreed && complete ? { name: name.trim(), relation } : null) }, [agreed, complete, name, relation, onChange])
  return (
    <div style={{ display: 'grid', gap: 8, padding: 12, borderRadius: 8, background: '#f9eeda', color: '#6b4400', fontSize: 13 }}>
      <b>{patient} is under 18. A parent or guardian must agree.</b>
      <GuardianFields name={name} relation={relation} onName={v => { setName(v); setAgreed(false) }} onRelation={v => { setRelation(v); setAgreed(false) }} />
      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: BIZ.ink }}>
        <input type="checkbox" checked={agreed} disabled={!complete} onChange={e => setAgreed(e.target.checked)} style={{ marginTop: 3 }} />
        <span>I, <b>{complete ? name.trim() : 'the parent or guardian'}</b>, the {relation ? relation.toLowerCase() : 'parent or guardian'} of {patient}, agree on their behalf to this ABHA being linked and their health records being kept here.</span>
      </label>
    </div>
  )
}
