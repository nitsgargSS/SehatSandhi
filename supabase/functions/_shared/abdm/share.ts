// Scan & Share (ABDM v3, "Scan and Register"): reading what ABDM sends us, checking it
// really came from ABDM, and shaping our reply. No network here except the JWKS fetch the
// caller passes in, so it is all testable offline.

export interface Share {
  details: { address: string; district: string; state: string; pinCode: string } | null
  hipId: string; counter: string; abhaAddress: string; abhaNumber: string | null
  name: string; gender: string; year: string; month: string; day: string; phone: string
}

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '')

/** Reads the PROFILE_SHARE body. Returns null when what must be there is not. */
/** The address in a shared profile: ABDM sends an object; a plain line is taken too. */
export function shareAddress(a: unknown): { address: string; district: string; state: string; pinCode: string } | null {
  const o = (a && typeof a === 'object' ? a : { line: a }) as Record<string, unknown>
  const out = { address: str(o.line), district: str(o.district), state: str(o.state), pinCode: str(o.pincode) || str(o.pinCode) }
  return Object.values(out).some(Boolean) ? out : null
}

export function parseShare(b: Record<string, unknown>): Share | null {
  const meta = (b?.metaData ?? {}) as Record<string, unknown>
  const p = (((b?.profile ?? {}) as Record<string, unknown>).patient ?? {}) as Record<string, unknown>
  const hipId = str(meta.hipId).toUpperCase()
  const counter = str(meta.context)
  const abhaAddress = str(p.abhaAddress).toLowerCase()
  if (b?.intent !== 'PROFILE_SHARE' || !hipId || !/^[A-Za-z0-9]{1,20}$/.test(counter) || !/^[a-z0-9._]{3,32}@[a-z]{2,8}$/.test(abhaAddress)) return null
  const digits = str(p.abhaNumber).replace(/\D/g, '')
  return {
    hipId, counter, abhaAddress, abhaNumber: digits.length === 14 ? digits : null,
    name: str(p.name), gender: str(p.gender).toUpperCase().slice(0, 1),
    details: shareAddress(p.address),
    year: str(p.yearOfBirth), month: str(p.monthOfBirth), day: str(p.dayOfBirth), phone: str(p.phoneNumber),
  }
}

/** The reply that gives the patient their token (success) or says why not (error). Never both. */
export function buildOnShare(requestId: string, s: { abhaAddress: string; counter: string } | null, token: number | null, error?: { code: string; message: string }) {
  const response = { requestId }
  if (error || token == null || !s) return { error: error ?? { code: 'ABDM-9999', message: 'Not accepted' }, response }
  return { acknowledgement: { status: 'SUCCESS', abhaAddress: s.abhaAddress, profile: { context: s.counter, tokenNumber: String(token), expiry: '3600' } }, response }
}

// ── Is the callback really from ABDM? A signed token (JWT, RS256) checked against ABDM's public keys. ──
export interface Jwk { kid?: string; kty: string; n: string; e: string }
const b64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0))

export async function verifyJwt(token: string, keys: Jwk[], nowMs = Date.now(), audience?: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const parts = token.split('.')
  if (parts.length !== 3) return { ok: false, reason: 'not a JWT' }
  let head: Record<string, unknown>, claims: Record<string, unknown>
  try { head = JSON.parse(new TextDecoder().decode(b64u(parts[0]))); claims = JSON.parse(new TextDecoder().decode(b64u(parts[1]))) } catch { return { ok: false, reason: 'unreadable' } }
  if (head.alg !== 'RS256') return { ok: false, reason: 'algorithm' }
  const key = keys.find(k => k.kty === 'RSA' && (!head.kid || k.kid === head.kid))
  if (!key) return { ok: false, reason: 'unknown key' }
  const k = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: key.n, e: key.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, b64u(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`))
  if (!valid) return { ok: false, reason: 'bad signature' }
  const exp = Number(claims.exp)
  if (!(exp > 0) || exp * 1000 < nowMs - 60_000) return { ok: false, reason: 'expired' }
  // CARE (ABDM's reference implementation) accepts only tokens whose audience is "account".
  if (audience) {
    const aud = claims.aud
    const list = Array.isArray(aud) ? aud : [aud]
    if (!list.includes(audience)) return { ok: false, reason: 'audience' }
  }
  return { ok: true }
}
