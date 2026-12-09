import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { BIZ } from '../business/shared'
import type { AbhaProfile } from '../../lib/abdmApi'

// NHA VRFY_ABHA_308: an ABHA already linked here is not registered a second time. Say so in NHA's
// words and show the ABHA's details beside the record this clinic already holds.

type Rec = { full_name: string; gender: string | null; date_of_birth: string | null; age_years: number | null; patients: { phone: string | null } | null }
const dobHere = (r: Rec) => r.date_of_birth ? r.date_of_birth.split('-').reverse().join('-') : r.age_years != null ? `${r.age_years} years` : '—'
const cell: React.CSSProperties = { padding: '4px 10px', fontSize: 13, borderBottom: `1px solid ${BIZ.border}` }

export default function AbhaCompare({ memberId, profile }: { memberId: string; profile: AbhaProfile }) {
  const [rec, setRec] = useState<Rec | null>(null)
  useEffect(() => {
    supabase.from('patient_members').select('full_name, gender, date_of_birth, age_years, patients(phone)').eq('id', memberId).maybeSingle()
      .then(({ data }) => setRec((data as unknown as Rec) ?? null))
  }, [memberId])
  const g = (x: string | null | undefined) => (x ? x : '—')
  const rows: [string, string, string][] = [
    ['Name', g(profile.name), g(rec?.full_name)],
    ['Date of birth', g(profile.dob), rec ? dobHere(rec) : '—'],
    ['Gender', g(profile.gender), g(rec?.gender)],
    ['Mobile', g(profile.mobile), g(rec?.patients?.phone)],
  ]
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div style={{ fontSize: 13.5, color: '#b3261e', fontWeight: 700 }}>This ABHA profile is already linked to HMIS Beneficiary ID {memberId.slice(0, 8).toUpperCase()}. No second registration is created.</div>
      <table style={{ borderCollapse: 'collapse', background: '#fff', border: `1px solid ${BIZ.border}`, borderRadius: 8 }}>
        <thead><tr><th style={{ ...cell, textAlign: 'left' }} /><th style={{ ...cell, textAlign: 'left' }}>From the ABHA</th><th style={{ ...cell, textAlign: 'left' }}>In your records</th></tr></thead>
        <tbody>{rows.map(([k, a, b]) => <tr key={k}><td style={{ ...cell, fontWeight: 700 }}>{k}</td><td style={cell}>{a}</td><td style={cell}>{b}</td></tr>)}</tbody>
      </table>
    </div>
  )
}
