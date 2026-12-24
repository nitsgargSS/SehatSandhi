import { BIZ } from '../business/shared'
import type { AbhaDetailFields, AbhaProfile } from '../../lib/abdmApi'

// NHA VRFY_ABHA_101/201/305/306: photo and address from ABDM are shown; name, date of birth and gender
// are read-only; address, email, mobile, state, district and city can be corrected before saving.

export const detailsFrom = (p: AbhaProfile): AbhaDetailFields => ({
  address: p.address ?? '', pinCode: p.pinCode ?? '', email: p.email ?? '',
  mobile: /[*xX]/.test(p.mobile ?? '') ? '' : p.mobile ?? '',
  state: p.stateName ?? '', district: p.districtName ?? '', city: p.city ?? '',
})

export const photoSrc = (b64: string) => (b64.startsWith('data:') ? b64 : `data:image/${b64.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${b64}`)

export function AbhaPhoto({ photo }: { photo?: string | null }) {
  return photo ? <img src={photoSrc(photo)} alt="Photo from ABDM" style={{ width: 84, height: 100, objectFit: 'cover', borderRadius: 8, border: `1px solid ${BIZ.border}` }} /> : null
}

const FIELDS: [keyof AbhaDetailFields, string, number][] = [
  ['address', 'Address', 300], ['city', 'City / town / village', 80], ['district', 'District', 60], ['state', 'State', 60],
  ['pinCode', 'PIN code', 10], ['mobile', 'Mobile', 15], ['email', 'Email', 120],
]

export default function AbhaDetails({ value, onChange }: { value: AbhaDetailFields; onChange: (v: AbhaDetailFields) => void }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
      {FIELDS.map(([k, label, max]) => (
        <label key={k} style={{ fontSize: 12.5, fontWeight: 700, color: BIZ.ink, gridColumn: k === 'address' ? '1 / -1' : undefined }}>{label}
          <input value={value[k]} maxLength={max} onChange={e => onChange({ ...value, [k]: e.target.value })}
            style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 3, padding: '7px 10px', borderRadius: 8, border: `1px solid ${BIZ.border}`, fontSize: 13.5 }} />
        </label>
      ))}
    </div>
  )
}
