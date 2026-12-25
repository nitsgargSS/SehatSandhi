import { useRef } from 'react'
import { BIZ } from '../business/shared'
import { lookupPin } from '../../lib/pinLookup'
import type { AbhaDetailFields, AbhaProfile, CurrentAddress } from '../../lib/abdmApi'

// NHA VRFY_ABHA_101/201/305/306: photo and address from ABDM are shown; name, date of birth and gender
// are read-only; current address, email and mobile can be set before saving.

export const detailsFrom = (p: AbhaProfile): AbhaDetailFields => ({
  address: p.address ?? '', pinCode: p.pinCode ?? '', email: p.email ?? '',
  mobile: /[*xX]/.test(p.mobile ?? '') ? '' : p.mobile ?? '',
  state: p.stateName ?? '', district: p.districtName ?? '', city: p.city ?? '',
})

export const photoSrc = (b64: string) => (b64.startsWith('data:') ? b64 : `data:image/${b64.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${b64}`)

export function AbhaPhoto({ photo }: { photo?: string | null }) {
  return photo ? <img src={photoSrc(photo)} alt="Photo from ABDM" style={{ width: 84, height: 100, objectFit: 'cover', borderRadius: 8, border: `1px solid ${BIZ.border}` }} /> : null
}

const NOWHERE: CurrentAddress = { address: '', city: '', district: '', state: '', pinCode: '' }
const HERE: [keyof CurrentAddress, string, number][] = [
  ['address', 'Current address', 300], ['pinCode', 'PIN code', 6], ['city', 'City / town / village', 80], ['district', 'District', 60], ['state', 'State', 60],
]
const box: React.CSSProperties = { display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 3, padding: '7px 10px', borderRadius: 8, border: `1px solid ${BIZ.border}`, fontSize: 13.5 }
const label: React.CSSProperties = { fontSize: 12.5, fontWeight: 700, color: BIZ.ink }

export const addressLine = (a: { address?: string | null; city?: string | null; district?: string | null; state?: string | null; pinCode?: string | null }) =>
  [a.address, a.city, a.district, a.state, a.pinCode].filter(Boolean).join(', ')

// VRFY_ABHA_306: the address is auto-filled and can be changed. 0386: a change is the patient's current
// address at this clinic; what ABDM sent stays as it is. Mobile and email are corrected in place.
export default function AbhaDetails({ value, onChange }: { value: AbhaDetailFields; onChange: (v: AbhaDetailFields) => void }) {
  const here = value.current
  // A PIN fills district and state, and the town if that box is empty or was filled this way before.
  const latest = useRef(value)
  latest.current = value
  const filledCity = useRef('')
  const setHere = (k: keyof CurrentAddress, v: string) => {
    onChange({ ...value, current: { ...here!, [k]: v } })
    if (k !== 'pinCode') return
    lookupPin(v).then(found => {
      const now = latest.current.current
      if (!found || !now || now.pinCode !== v) return
      const city = !now.city || now.city === filledCity.current ? found.city : now.city
      filledCity.current = found.city
      onChange({ ...latest.current, current: { ...now, city, district: found.district, state: found.state } })
    })
  }
  const fromAbha = addressLine(value)
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div style={{ fontSize: 13, color: BIZ.ink }}>
        <b>Address from ABHA:</b> {fromAbha || <span style={{ color: BIZ.mutedWarm }}>none</span>}
      </div>
      <label style={{ ...label, display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
        <input type="checkbox" checked={!here} onChange={e => onChange({ ...value, current: e.target.checked ? null : NOWHERE })} />
        Current address is the same as the ABHA address
      </label>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
        {here && HERE.map(([k, text, max]) => (
          <label key={k} style={{ ...label, gridColumn: k === 'address' ? '1 / -1' : undefined }}>{text}
            <input value={here[k]} maxLength={max} style={box} inputMode={k === 'pinCode' ? 'numeric' : undefined} onChange={e => setHere(k, k === 'pinCode' ? e.target.value.replace(/\D/g, '') : e.target.value)} />
          </label>
        ))}
        {([['mobile', 'Mobile', 15], ['email', 'Email', 120]] as const).map(([k, text, max]) => (
          <label key={k} style={label}>{text}
            <input value={value[k]} maxLength={max} style={box} onChange={e => onChange({ ...value, [k]: e.target.value })} />
          </label>
        ))}
      </div>
    </div>
  )
}
