import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { BIZ } from '../business/shared'
import { ABHA_CONSENT_TEXT } from '../../lib/abhaConsent'
import { GuardianFields } from './Guardian'
import type { Guardian } from '../../../supabase/functions/_shared/abdm/guardian'

// NHA CRT_ABHA_102: the terms word for word with an explicit "I agree", then five declarations
// each with its own checkbox, then two confirmations that name the logged-in staff member and the
// patient (filled in from the record; typed only when there is no record yet). Nothing proceeds until every required box is ticked.
// Declaration 2 (creating with a document other than Aadhaar) stays unticked in an Aadhaar flow;
// ticking it is refused here. A private entity removes the word "government" (this is a private product).

const DECLARATIONS: { text: string; required: boolean }[] = [
  { required: true, text: 'I am voluntarily sharing my Aadhaar Number / Virtual ID issued by the Unique Identification Authority of India (“UIDAI”), and my demographic information for the purpose of creating an Ayushman Bharat Health Account number (“ABHA number”) and Ayushman Bharat Health Account address (“ABHA Address”). I authorize NHA to use my Aadhaar number / Virtual ID for performing Aadhaar based authentication with UIDAI as per the provisions of the Aadhaar (Targeted Delivery of Financial and other Subsidies, Benefits and Services) Act, 2016 for the aforesaid purpose. I understand that UIDAI will share my e-KYC details, or response of “Yes” with NHA upon successful authentication.' },
  { required: false, text: 'I intend to create Ayushman Bharat Health Account Number (“ABHA number”) and Ayushman Bharat Health Account address (“ABHA Address”) using document other than Aadhaar.' },
  { required: true, text: 'I consent to usage of my ABHA address and ABHA number for linking of my legacy (past) health records and those which will be generated during this encounter.' },
  { required: true, text: 'I authorize the sharing of all my health records with healthcare provider(s) for the purpose of providing healthcare services to me during this encounter.' },
  { required: true, text: 'I consent to the anonymization and subsequent use of my health records for public health purposes.' },
]

export default function AbhaConsentPanel({ businessId, beneficiaryName, minorOnRecord, onReady, onGuardian }: {
  businessId: string; beneficiaryName: string; minorOnRecord?: boolean; onReady: (ready: boolean) => void; onGuardian: (g: Guardian | null) => void
}) {
  const [ticked, setTicked] = useState(false)
  const [gName, setGName] = useState('')
  const [gRelation, setGRelation] = useState('')
  const minor = !!minorOnRecord || ticked
  const guardianOk = gName.trim().length >= 2 && !!gRelation
  useEffect(() => { onGuardian(minor && guardianOk ? { name: gName.trim(), relation: gRelation } : null) }, [minor, guardianOk, gName, gRelation, onGuardian])
  const [agreed, setAgreed] = useState(false)
  const [boxes, setBoxes] = useState<boolean[]>([true, false, true, true, true])
  const [worker, setWorker] = useState(false)
  const [patient, setPatient] = useState(false)
  const [who, setWho] = useState('')
  useEffect(() => { supabase.rpc('sehat_mo_actor_name', { p_business: businessId }).then(({ data }) => setWho(typeof data === 'string' ? data : '')) }, [businessId])
  // Registering with ABHA there is no patient record yet, so staff give the name here first.
  const [typed, setTyped] = useState('')
  const name = beneficiaryName || typed.trim()
  const ready = agreed && boxes[0] && !boxes[1] && boxes[2] && boxes[3] && boxes[4] && worker && patient && !!name && (!minor || guardianOk)
  useEffect(() => { onReady(ready) }, [ready, onReady])
  const pt = name || 'the beneficiary'
  const row: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, color: BIZ.ink, lineHeight: 1.5 }
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div style={{ padding: 12, borderRadius: 8, background: '#fff', border: `1px solid ${BIZ.border}`, fontSize: 13, lineHeight: 1.55, color: BIZ.ink, whiteSpace: 'pre-wrap' }}>{ABHA_CONSENT_TEXT}</div>
      <label style={{ ...row, fontSize: 13.5 }}>
        <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} style={{ marginTop: 3 }} />
        <span><b>I agree</b> to the terms above. (Recorded with who confirmed it, and when.)</span>
      </label>
      <div style={{ fontSize: 13, fontWeight: 700, color: BIZ.ink }}>I hereby declare that:</div>
      {DECLARATIONS.map((d, i) => {
        // The second one is NHA's wording for an ABHA made without Aadhaar, which is not offered here: shown, not selectable.
        const notHere = i === 1
        return (
          <label key={i} style={notHere ? { ...row, color: BIZ.muted, cursor: 'default' } : row}>
            <input type="checkbox" disabled={notHere} checked={boxes[i]} onChange={e => setBoxes(b => b.map((x, j) => (j === i ? e.target.checked : x)))} style={{ marginTop: 3 }} />
            <span>{notHere && <b style={{ display: 'block' }}>Not needed. Only for an ABHA without Aadhaar, so it cannot be ticked.</b>}{d.text}</span>
          </label>
        )
      })}
      <label style={{ ...row, marginLeft: 22 }}>
        <input type="checkbox" checked={worker} onChange={e => setWorker(e.target.checked)} style={{ marginTop: 3 }} />
        <span>I, <b>{who || 'the staff member logged in'}</b>, confirm that I have duly informed and explained the beneficiary of the contents of consent for aforementioned purposes.</span>
      </label>
      {!beneficiaryName && (
        <label style={{ display: 'grid', gap: 4, marginLeft: 22, fontSize: 13, color: BIZ.ink }}>
          Patient's name (needed for their consent)
          <input value={typed} maxLength={80} onChange={e => { setTyped(e.target.value); setPatient(false) }}
            style={{ padding: '8px 10px', borderRadius: 8, border: `1px solid ${BIZ.border}`, maxWidth: 320 }} />
        </label>
      )}
      <label style={{ ...row, marginLeft: 22 }}>
        <input type="checkbox" checked={minor} disabled={!!minorOnRecord} onChange={e => { setTicked(e.target.checked); setPatient(false) }} style={{ marginTop: 3 }} />
        <span><b>The patient is under 18.</b> A parent or guardian consents for them.</span>
      </label>
      {minor && <div style={{ marginLeft: 22 }}><GuardianFields name={gName} relation={gRelation} onName={v => { setGName(v); setPatient(false) }} onRelation={v => { setGRelation(v); setPatient(false) }} /></div>}
      <label style={{ ...row, marginLeft: 22 }}>
        <input type="checkbox" checked={patient} disabled={!name || (minor && !guardianOk)} onChange={e => setPatient(e.target.checked)} style={{ marginTop: 3 }} />
        {minor
          ? <span>I, <b>{guardianOk ? gName.trim() : 'the parent or guardian'}</b>, the {gRelation ? gRelation.toLowerCase() : 'parent or guardian'} of <b>{pt}</b>, have been explained about the consent as stated above and hereby provide consent on their behalf for the aforementioned purposes.</span>
          : <span>I, <b>{pt}</b>, have been explained about the consent as stated above and hereby provide my consent for the aforementioned purposes.</span>}
      </label>
    </div>
  )
}
