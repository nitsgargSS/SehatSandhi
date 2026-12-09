// ABHA creation by Aadhaar OTP (ABDM M1) — the steps as plain functions.
//
// Written against injected dependencies (`Deps`) so the gateway passes the real
// ABDM client and the tests pass a fake one. Paths and field names are those of
// docs.abdm.gov.in/docs/hiecm/v3/api/m1 (read 9 Dec 2026):
//   1. POST enrollment/request/otp      scope ["abha-enrol"], loginHint "aadhaar", loginId = encrypted Aadhaar
//   2. POST enrollment/enrol/byAadhaar  authData.otp {txnId, otpValue (encrypted), mobile}, consent {code, version}
//   3. GET  enrollment/enrol/suggestion header TRANSACTION_ID
//   4. POST enrollment/enrol/abha-address {txnId, abhaAddress, preferred: 1}
//
// Rules this file keeps: an Aadhaar number and an OTP exist only as the argument of one call and as
// ciphertext; neither is returned, logged or put in an error message. Errors give ABDM's own short
// message, never a request body. The user's ABDM token (tokens.token) is returned to the gateway
// only, never to the browser.

export const CONSENT = { code: 'abha-enrollment', version: '1.4' } as const

export interface Deps {
  /** A call to the ABHA service with the gateway token and headers already added. */
  call(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; body: Record<string, unknown> }>
  /** RSA-OAEP(SHA-1) with ABDM's public key, base64. */
  encrypt(plain: string): Promise<string>
}

// ── Validation (CRT_ABHA_104/105): shown to the user before anything is sent ──
export const isAadhaar = (s: string) => /^[0-9]{12}$/.test(s)
export const isOtp = (s: string) => /^[0-9]{6}$/.test(s)
export const isMobile = (s: string) => /^[1-9][0-9]{9}$/.test(s)
/** The part before @: 8 to 18 characters, letters and digits, at most one dot and one underscore, neither at an end (CRT_ABHA_112). */
export const isAddressName = (s: string) =>
  /^[a-z0-9][a-z0-9._]{6,16}[a-z0-9]$/i.test(s) && (s.match(/\./g) ?? []).length <= 1 && (s.match(/_/g) ?? []).length <= 1
/** 14 digits as ABDM prints them: NN-NNNN-NNNN-NNNN. */
export const formatAbhaNumber = (s: string) => {
  const d = s.replace(/\D/g, '')
  return d.length === 14 ? `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}-${d.slice(10)}` : s
}

export type Failure = { ok: false; status: number; error: string }

/** ABDM's own message from an error body, trimmed. Never the request. */
function reason(body: Record<string, unknown>, fallback: string): string {
  const err = body?.error as { message?: unknown } | undefined
  const m = (typeof err?.message === 'string' && err.message) || (typeof body?.message === 'string' && body.message) || fallback
  return String(m).slice(0, 200)
}
const fail = (status: number, body: Record<string, unknown>, fallback: string): Failure => ({ ok: false, status, error: reason(body, fallback) })

// ── 1. Send the OTP to the mobile linked with the Aadhaar ──
export async function requestAadhaarOtp(d: Deps, aadhaar: string): Promise<{ ok: true; txnId: string; message: string } | Failure> {
  if (!isAadhaar(aadhaar)) return { ok: false, status: 400, error: 'Aadhaar Number is not valid' }
  const r = await d.call('/abha/api/v3/enrollment/request/otp', {
    method: 'POST',
    body: { scope: ['abha-enrol'], loginHint: 'aadhaar', loginId: await d.encrypt(aadhaar), otpSystem: 'aadhaar' },
  })
  if (r.status === 200 && typeof r.body.txnId === 'string') {
    return { ok: true, txnId: r.body.txnId, message: typeof r.body.message === 'string' ? r.body.message : 'OTP sent' }
  }
  return fail(r.status, r.body, 'The OTP could not be sent')
}

export interface AbhaProfile {
  abhaNumber: string; name: string; firstName: string; middleName: string; lastName: string
  gender: string; dob: string; mobile: string; stateName: string; districtName: string; addresses: string[]
}

/** ABDM's profile reduced to what the screen and the patient record need: no photo, no token. */
export function summarise(p: Record<string, unknown>): AbhaProfile {
  const s = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '')
  const first = s('firstName'), mid = s('middleName'), last = s('lastName')
  return {
    abhaNumber: formatAbhaNumber(s('ABHANumber') || s('healthIdNumber')),
    name: [first, mid, last].filter(Boolean).join(' '),
    firstName: first, middleName: mid, lastName: last,
    gender: s('gender'), dob: s('dob'), mobile: s('mobile'),
    stateName: s('stateName'), districtName: s('districtName'),
    addresses: Array.isArray(p.phrAddress) ? (p.phrAddress as unknown[]).filter((x): x is string => typeof x === 'string') : [],
  }
}

// ── 2. Check the OTP and create (or find) the ABHA ──
export async function enrolByAadhaar(d: Deps, a: { txnId: string; otp: string; mobile?: string }):
  Promise<{ ok: true; txnId: string; isNew: boolean; profile: AbhaProfile; xToken: string } | Failure> {
  if (!a.txnId) return { ok: false, status: 400, error: 'Start again: the OTP request is missing.' }
  if (!isOtp(a.otp)) return { ok: false, status: 400, error: 'Enter the 6-digit OTP' }
  if (a.mobile && !isMobile(a.mobile)) return { ok: false, status: 400, error: 'Mobile number is not valid' }
  const body = (mobile: string | undefined) => ({
    authData: { authMethods: ['otp'], otp: { txnId: a.txnId, otpValue: '', mobile } },
    consent: { code: CONSENT.code, version: CONSENT.version },
  })
  const send = async (mobile: string | undefined) => {
    const b = body(mobile); b.authData.otp.otpValue = await d.encrypt(a.otp)
    return d.call('/abha/api/v3/enrollment/enrol/byAadhaar', { method: 'POST', body: b })
  }
  // The docs list the communication mobile as plain 10 digits in this call, while the milestone page says
  // mobile numbers are encrypted. Plain first; if ABDM rejects the mobile, once more encrypted.
  let r = await send(a.mobile)
  const mobileRejected = r.status === 400 && /mobile/i.test(reason(r.body, ''))
  if (mobileRejected && a.mobile) r = await send(await d.encrypt(a.mobile))
  const profile = r.body.ABHAProfile as Record<string, unknown> | undefined
  const tokens = r.body.tokens as { token?: unknown } | undefined
  if (r.status === 200 && profile && typeof tokens?.token === 'string') {
    return { ok: true, txnId: typeof r.body.txnId === 'string' ? r.body.txnId : a.txnId, isNew: r.body.isNew === true, profile: summarise(profile), xToken: tokens.token }
  }
  return fail(r.status, r.body, 'The OTP was not accepted')
}

// ── 3. ABHA address suggestions ──
export async function suggestAddresses(d: Deps, txnId: string): Promise<{ ok: true; addresses: string[] } | Failure> {
  const r = await d.call('/abha/api/v3/enrollment/enrol/suggestion', { method: 'GET', headers: { TRANSACTION_ID: txnId } })
  const list = r.body.abhaAddressList
  if (r.status === 200 && Array.isArray(list)) return { ok: true, addresses: list.filter((x): x is string => typeof x === 'string') }
  return fail(r.status, r.body, 'Suggestions are not available')
}

// ── 4. Claim the chosen address as the patient's default ──
export async function claimAddress(d: Deps, a: { txnId: string; name: string }):
  Promise<{ ok: true; abhaNumber: string; address: string } | Failure> {
  // The address goes without its @ ending.
  const name = a.name.trim().toLowerCase().replace(/@.*$/, '')
  if (!isAddressName(name)) {
    return { ok: false, status: 400, error: 'An ABHA address is 8 to 18 letters or digits, with at most one dot and one underscore, not at the start or end.' }
  }
  const r = await d.call('/abha/api/v3/enrollment/enrol/abha-address', { method: 'POST', body: { txnId: a.txnId, abhaAddress: name, preferred: 1 } })
  if (r.status === 200 && typeof r.body.preferredAbhaAddress === 'string') {
    return { ok: true, abhaNumber: formatAbhaNumber(String(r.body.healthIdNumber ?? '')), address: r.body.preferredAbhaAddress as string }
  }
  return fail(r.status, r.body, 'That ABHA address is not available')
}
