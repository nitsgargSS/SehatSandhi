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
  kycVerified?: boolean
  photo: string; address: string; pinCode: string; email: string; city: string
}

/** ABDM's profile reduced to what the screen and the patient record need: no token. */
export function summarise(p: Record<string, unknown>): AbhaProfile {
  const s = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '')
  const first = s('firstName'), mid = s('middleName'), last = s('lastName')
  // enrolment returns dob whole; GET profile/account returns day, month and year apart.
  const dob = s('dob') || ((s('dayOfBirth') && s('monthOfBirth') && s('yearOfBirth')) ? `${s('dayOfBirth').padStart(2, '0')}-${s('monthOfBirth').padStart(2, '0')}-${s('yearOfBirth')}` : '')
  const addrs = Array.isArray(p.phrAddress) ? (p.phrAddress as unknown[]).filter((x): x is string => typeof x === 'string') : []
  if (!addrs.length && s('preferredAbhaAddress')) addrs.push(s('preferredAbhaAddress'))
  if (!addrs.length && s('abhaAddress')) addrs.push(s('abhaAddress'))
  return {
    abhaNumber: formatAbhaNumber(s('ABHANumber') || s('healthIdNumber') || s('abhaNumber')),
    name: [first, mid, last].filter(Boolean).join(' ') || s('name') || s('fullName'),
    firstName: first, middleName: mid, lastName: last,
    gender: s('gender'), dob, mobile: s('mobile'),
    stateName: s('stateName'), districtName: s('districtName'),
    addresses: addrs,
    photo: s('profilePhoto') || s('photo'),
    address: s('address'),
    pinCode: s('pincode') || s('pinCode'),
    email: s('email') || s('emailId'),
    city: s('townName') || s('villageName') || s('subDistrictName'),
    ...(typeof p.kycVerified === 'boolean' ? { kycVerified: p.kycVerified } : {}),
  }
}

// ── 2. Check the OTP and create (or find) the ABHA ──
export async function enrolByAadhaar(d: Deps, a: { txnId: string; otp: string; mobile?: string }):
  Promise<{ ok: true; txnId: string; isNew: boolean; profile: AbhaProfile; xToken: string } | (Failure & { why?: string })> {
  if (!a.txnId) return { ok: false, status: 400, error: 'Start again: the OTP request is missing.' }
  if (!isOtp(a.otp)) return { ok: false, status: 400, error: 'Enter the 6-digit OTP' }
  if (!a.mobile) return { ok: false, status: 400, error: 'Enter the 10-digit mobile number for ABHA messages' }
  if (!isMobile(a.mobile)) return { ok: false, status: 400, error: 'Mobile number is not valid' }
  const body = (mobile: string | undefined) => ({
    authData: { authMethods: ['otp'], otp: { txnId: a.txnId, otpValue: '', mobile } },
    consent: { code: CONSENT.code, version: CONSENT.version },
  })
  const send = async (mobile: string | undefined) => {
    const b = body(mobile); b.authData.otp.otpValue = await d.encrypt(a.otp)
    return d.call('/abha/api/v3/enrollment/enrol/byAadhaar', { method: 'POST', body: b })
  }
  // The docs disagree: the field table says plain 10 digits, the milestone page says mobiles are encrypted.
  // Sent plain, the sandbox accepted the call but linked no mobile (26 Dec), so encrypted first, then plain.
  let r = await send(await d.encrypt(a.mobile))
  const why400 = `${reason(r.body, '')} ${Object.keys(r.body ?? {}).join(' ')}`
  if (r.status === 400 && /mobile/i.test(why400)) r = await send(a.mobile)
  const profile = r.body.ABHAProfile as Record<string, unknown> | undefined
  const tokens = r.body.tokens as { token?: unknown } | undefined
  if (r.status === 200 && profile && typeof tokens?.token === 'string') {
    return { ok: true, txnId: typeof r.body.txnId === 'string' ? r.body.txnId : a.txnId, isNew: r.body.isNew === true, profile: summarise(profile), xToken: tokens.token }
  }
  // ABDM sometimes answers with one message per field instead of an error object. Show that, and keep it
  // for the audit with every long number removed.
  const fields = Object.entries(r.body ?? {}).filter(([k, v]) => k !== 'timestamp' && k !== 'message' && typeof v === 'string').map(([, v]) => v).join('. ')
  const why = `${r.status} ${JSON.stringify(r.body ?? {}).replace(/\d{5,}/g, '#').slice(0, 300)}`
  return { ...fail(r.status, r.body, fields.slice(0, 200) || 'The OTP was not accepted'), why }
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


// ═══ Verifying an EXISTING ABHA (ABDM M1 login / find) ═══════════════════════
//   POST profile/login/request/otp   scope, loginHint, loginId (encrypted), otpSystem
//   POST profile/login/verify        scope, authData.otp {txnId, otpValue (encrypted)} → token (the X-token), accounts[]
//   POST profile/account/abha/search {scope ["search-abha"], mobile (encrypted)} → txnId, ABHA[] (masked)
//   GET  profile/account             header X-token: Bearer <token>   → the full profile
// Paths and bodies checked against NHA's Postman collection (hiecm-m1.postman_collection.json, 9 Dec 2026).

export type LoginMode = 'abha-number-mobile' | 'abha-number-aadhaar' | 'aadhaar' | 'address-mobile' | 'address-aadhaar'
const PHR = { request: '/abha/api/v3/phr/web/login/abha/request/otp', verify: '/abha/api/v3/phr/web/login/abha/verify' }
const LOGIN: Record<LoginMode, { scope: string[]; hint: string; system: string; request?: string; verify?: string }> = {
  'address-mobile': { scope: ['abha-address-login', 'mobile-verify'], hint: 'abha-address', system: 'abdm', ...PHR },
  'address-aadhaar': { scope: ['abha-address-login', 'aadhaar-verify'], hint: 'abha-address', system: 'aadhaar', ...PHR },
  'abha-number-mobile': { scope: ['abha-login', 'mobile-verify'], hint: 'abha-number', system: 'abdm' },
  'abha-number-aadhaar': { scope: ['abha-login', 'aadhaar-verify'], hint: 'abha-number', system: 'aadhaar' },
  'aadhaar': { scope: ['abha-login', 'aadhaar-verify'], hint: 'aadhaar', system: 'aadhaar' },
}
export const isAbhaNumber = (s: string) => /^[0-9]{14}$/.test(s.replace(/-/g, ''))
/** True for the modes that send the OTP to the Aadhaar-linked mobile (NHA's terms apply). */
export const usesAadhaar = (m: LoginMode) => m === 'aadhaar' || m === 'abha-number-aadhaar' || m === 'address-aadhaar'
export const isAddressMode = (m: LoginMode) => m === 'address-mobile' || m === 'address-aadhaar'
export const verifyPath = (m: LoginMode) => LOGIN[m]?.verify ?? '/abha/api/v3/profile/login/verify'
/** name@abdm (or @sbx in the sandbox). A bare name gets the domain added. */
export const normaliseAddress = (s: string, domain: string) => {
  const v = s.trim().toLowerCase()
  const full = v.includes('@') ? v : `${v}@${domain}`
  return /^[a-z0-9][a-z0-9._]{2,31}@(abdm|sbx)$/.test(full) ? full : null
}

export async function loginRequestOtp(d: Deps, a: { mode: LoginMode; value: string; domain?: string }): Promise<{ ok: true; txnId: string; message: string } | Failure> {
  const m = LOGIN[a.mode]
  if (!m) return { ok: false, status: 400, error: 'Unknown way of verifying' }
  if (m.hint === 'abha-address') {
    const addr = normaliseAddress(a.value, a.domain ?? 'abdm')
    if (!addr) return { ok: false, status: 400, error: 'An ABHA address looks like name@abdm' }
    const r = await d.call(m.request!, { method: 'POST', body: { scope: m.scope, loginHint: m.hint, loginId: await d.encrypt(addr), otpSystem: m.system } })
    if (r.status === 200 && typeof r.body.txnId === 'string') return { ok: true, txnId: r.body.txnId, message: typeof r.body.message === 'string' ? r.body.message : 'OTP sent' }
    return fail(r.status, r.body, 'The OTP could not be sent')
  }
  const value = m.hint === 'aadhaar' ? a.value.replace(/\D/g, '') : formatAbhaNumber(a.value.replace(/[^0-9-]/g, ''))
  if (m.hint === 'aadhaar' ? !isAadhaar(value) : !isAbhaNumber(value)) {
    return { ok: false, status: 400, error: m.hint === 'aadhaar' ? 'Aadhaar Number is not valid' : 'ABHA number must have 14 digits' }
  }
  const r = await d.call('/abha/api/v3/profile/login/request/otp', {
    method: 'POST', body: { scope: m.scope, loginHint: m.hint, loginId: await d.encrypt(value), otpSystem: m.system },
  })
  if (r.status === 200 && typeof r.body.txnId === 'string') return { ok: true, txnId: r.body.txnId, message: typeof r.body.message === 'string' ? r.body.message : 'OTP sent' }
  return fail(r.status, r.body, 'The OTP could not be sent')
}

/** Check the OTP; on success the response token is the person's X-token. */
export async function loginVerify(d: Deps, a: { scope: string[]; txnId: string; otp: string; path?: string }):
  Promise<{ ok: true; xToken: string; accounts: { abhaNumber: string; name: string }[] } | Failure> {
  if (!a.txnId) return { ok: false, status: 400, error: 'Start again: the OTP request is missing.' }
  if (!isOtp(a.otp)) return { ok: false, status: 400, error: 'Enter the 6-digit OTP' }
  const r = await d.call(a.path ?? '/abha/api/v3/profile/login/verify', {
    method: 'POST', body: { scope: a.scope, authData: { authMethods: ['otp'], otp: { txnId: a.txnId, otpValue: await d.encrypt(a.otp) } } },
  })
  // A 200 can still carry a failed or expired OTP: read authResult.
  const failed = typeof r.body.authResult === 'string' && r.body.authResult.toLowerCase() !== 'success'
  // Number and Aadhaar logins answer with `token`; ABHA-address logins with `tokens.token`.
  const token = (r.body.tokens as { token?: unknown } | undefined)?.token ?? r.body.token
  if (r.status === 200 && !failed && typeof token === 'string') {
    const accounts = Array.isArray(r.body.accounts) ? (r.body.accounts as Record<string, unknown>[]).map(x => ({ abhaNumber: String(x.ABHANumber ?? ''), name: String(x.name ?? '') })) : []
    return { ok: true, xToken: token, accounts }
  }
  if (failed) return { ok: false, status: 422, error: reason(r.body, 'Invalid OTP. Please enter a valid OTP.') }
  return fail(r.status, r.body, 'Invalid OTP. Please enter a valid OTP.')
}
export const verifyScope = (m: LoginMode) => LOGIN[m].scope
export const FIND_VERIFY_SCOPE = ['abha-login', 'mobile-verify']

export interface FoundAbha { index: number; abhaNumber: string; name: string; gender: string; kycVerified: boolean }
/** Every ABHA linked to a mobile number: masked, to be chosen from before any OTP is sent (VRFY_ABHA_302). */
export async function findAbhaByMobile(d: Deps, mobile: string): Promise<{ ok: true; txnId: string; found: FoundAbha[] } | (Failure & { why?: string })> {
  if (!isMobile(mobile)) return { ok: false, status: 400, error: 'Please enter a valid mobile number.' }
  const r = await d.call('/abha/api/v3/profile/account/abha/search', { method: 'POST', body: { scope: ['search-abha'], mobile: await d.encrypt(mobile) } })
  const body = (Array.isArray(r.body) ? (r.body as unknown[])[0] : r.body) as Record<string, unknown>
  const list = body?.ABHA
  if (r.status === 200 && typeof body?.txnId === 'string' && Array.isArray(list)) {
    return { ok: true, txnId: body.txnId, found: (list as Record<string, unknown>[]).map(x => ({
      index: Number(x.index), abhaNumber: String(x.ABHANumber ?? ''), name: String(x.name ?? ''), gender: String(x.gender ?? ''), kycVerified: String(x.kycVerified) === 'true',
    })) }
  }
  // What ABDM said, kept for the audit: codes and words only, every long number removed.
  const why = `${r.status} ${JSON.stringify(body ?? {}).replace(/\d{5,}/g, '#').slice(0, 300)}`
  if (r.status === 404) return { ok: false, status: 404, why, error: 'ABHA details not found. We did not find any ABHA number linked to this mobile number. Please use an ABHA-linked mobile number.' }
  return { ...fail(r.status, body ?? {}, 'The search failed'), why }
}
/** The OTP goes only after a profile has been chosen, to the mobile linked with THAT profile (VRFY_ABHA_304). */
export async function findAbhaSendOtp(d: Deps, a: { txnId: string; index: number }): Promise<{ ok: true; txnId: string; message: string } | Failure> {
  if (!a.txnId || !Number.isInteger(a.index) || a.index < 0) return { ok: false, status: 400, error: 'Choose a profile first.' }
  const r = await d.call('/abha/api/v3/profile/login/request/otp', {
    method: 'POST', body: { scope: ['abha-login', 'search-abha', 'mobile-verify'], loginHint: 'index', loginId: await d.encrypt(String(a.index)), otpSystem: 'abdm', txnId: a.txnId },
  })
  if (r.status === 200 && typeof r.body.txnId === 'string') return { ok: true, txnId: r.body.txnId, message: typeof r.body.message === 'string' ? r.body.message : 'OTP sent' }
  return fail(r.status, r.body, 'The OTP could not be sent')
}

/** The full profile of the person who has just verified. */
export async function getProfile(d: Deps, xToken: string, viaAddress = false): Promise<{ ok: true; profile: AbhaProfile } | Failure> {
  const r = await d.call(viaAddress ? '/abha/api/v3/phr/web/login/profile/abha-profile' : '/abha/api/v3/profile/account', { method: 'GET', headers: { 'X-token': `Bearer ${xToken}` } })
  if (r.status === 200 && r.body && (r.body.ABHANumber || r.body.healthIdNumber || r.body.abhaNumber)) return { ok: true, profile: summarise(r.body) }
  return fail(r.status, r.body, 'The ABHA profile could not be read')
}

// ═══ The ABHA card (CRT_ABHA_114) ═════════════════════════════════════════════
//   GET profile/account/abha-card           the card as an image, to show in the app
//   GET profile/account/download-abha-card  the card as a file, to keep
// Both take the person's X-token. The docs do not say which image type comes back, so the content
// type is passed on as ABDM sends it. A card for an ABHA without KYC cannot be downloaded: ABDM
// answers with an error and its message is shown.
export interface RawDeps { raw(path: string, init: { headers: Record<string, string> }): Promise<{ status: number; contentType: string; base64: string; size: number }> }
export async function getCard(d: RawDeps, a: { xToken: string; download: boolean }):
  Promise<{ ok: true; contentType: string; base64: string } | Failure> {
  const headers = { 'X-token': `Bearer ${a.xToken}` }
  const isFile = (t: string) => /^(image\/|application\/pdf|application\/octet-stream)/i.test(t)
  const good = (x: { status: number; contentType: string; size: number }) => (x.status === 200 || x.status === 202) && x.size > 0 && isFile(x.contentType)
  let r = await d.raw(a.download ? '/abha/api/v3/profile/account/download-abha-card' : '/abha/api/v3/profile/account/abha-card', { headers })
  // A token from an ABHA-address login is only good for the PHR card.
  if (!good(r)) {
    const phr = await d.raw('/abha/api/v3/phr/web/login/profile/abha/phr-card', { headers })
    if (good(phr)) r = phr
  }
  if (good(r)) return { ok: true, contentType: r.contentType.split(';')[0], base64: r.base64 }
  // An error comes back as JSON: show ABDM's own message.
  let msg = 'The ABHA card is not available'
  try { const j = JSON.parse(atob(r.base64)) as Record<string, unknown>; msg = reason(j, msg) } catch { /* not JSON: keep the generic message */ }
  return { ok: false, status: r.status === 200 || r.status === 202 ? 502 : r.status, error: msg }
}

// ═══ ABHA-address login (VRFY_ABHA_102, VRFY_ABHA_202) ════════════════════════
// Search the address first: ABDM says which ways in it offers (authMethods). The screen shows those
// and no others. We support the two OTP ways; anything else is counted, not offered.
export type AddressWay = 'mobile' | 'aadhaar'
export async function searchAddress(d: Deps, address: string, domain: string): Promise<{ ok: true; address: string; ways: AddressWay[]; others: number } | Failure> {
  const addr = normaliseAddress(address, domain)
  if (!addr) return { ok: false, status: 400, error: 'An ABHA address looks like name@abdm' }
  const r = await d.call('/abha/api/v3/phr/web/login/abha/search', { method: 'POST', body: { abhaAddress: addr } })
  const raw = r.body.authMethods
  if (r.status === 200 && Array.isArray(raw)) {
    const ways = new Set<AddressWay>(); let others = 0
    for (const m of raw as unknown[]) {
      const t = String(m).toLowerCase()
      if (t.includes('mobile') && !t.includes('aadhaar')) ways.add('mobile')
      else if (t.includes('aadhaar') && t.includes('otp')) ways.add('aadhaar')
      else others++
    }
    if (!ways.size) return { ok: false, status: 422, error: 'This ABHA address does not offer an OTP login that can be used here.' }
    return { ok: true, address: addr, ways: [...ways], others }
  }
  if (r.status === 404) return { ok: false, status: 404, error: 'This ABHA address was not found.' }
  return fail(r.status, r.body, 'The ABHA address could not be searched')
}

// ═══ Update the mobile on an ABHA (offered when our record's mobile differs) ══════════════════
//   POST profile/account/request/otp   scope [abha-profile, mobile-verify], loginHint mobile, loginId (encrypted), otpSystem abdm
//   POST profile/account/verify        scope [abha-profile, mobile-verify], authData.otp {txnId, otpValue (encrypted)}
// Both with the person's X-token. Only ever shown as done when the verify call really succeeded.
export async function updateMobileSendOtp(d: Deps, a: { xToken: string; mobile: string }): Promise<{ ok: true; txnId: string; message: string } | Failure> {
  if (!isMobile(a.mobile)) return { ok: false, status: 400, error: 'Please enter a valid mobile number.' }
  const r = await d.call('/abha/api/v3/profile/account/request/otp', {
    method: 'POST', headers: { 'X-token': `Bearer ${a.xToken}` },
    body: { scope: ['abha-profile', 'mobile-verify'], loginHint: 'mobile', loginId: await d.encrypt(a.mobile), otpSystem: 'abdm' },
  })
  if (r.status === 200 && typeof r.body.txnId === 'string') return { ok: true, txnId: r.body.txnId, message: typeof r.body.message === 'string' ? r.body.message : 'OTP sent' }
  return fail(r.status, r.body, 'The OTP could not be sent')
}
export async function updateMobileVerify(d: Deps, a: { xToken: string; txnId: string; otp: string }): Promise<{ ok: true } | Failure> {
  if (!a.txnId) return { ok: false, status: 400, error: 'Start again: the OTP request is missing.' }
  if (!isOtp(a.otp)) return { ok: false, status: 400, error: 'Enter the 6-digit OTP' }
  const r = await d.call('/abha/api/v3/profile/account/verify', {
    method: 'POST', headers: { 'X-token': `Bearer ${a.xToken}` },
    body: { scope: ['abha-profile', 'mobile-verify'], authData: { authMethods: ['otp'], otp: { txnId: a.txnId, otpValue: await d.encrypt(a.otp) } } },
  })
  const failed = typeof r.body.authResult === 'string' && r.body.authResult.toLowerCase() !== 'success'
  if (r.status === 200 && !failed) return { ok: true }
  return fail(r.status, r.body, 'Invalid OTP. Please enter a valid OTP.')
}

// ═══ Verify the COMMUNICATION mobile after creation (NHA CRT_ABHA_108 / 109) ═══════════════════
// If the mobile typed for ABHA messages is not the Aadhaar-linked one, it must be proved by an OTP:
//   POST enrollment/request/otp   scope [abha-enrol, mobile-verify], loginHint mobile, loginId (encrypted), otpSystem abdm
//   POST enrollment/auth/byAbdm   scope [abha-enrol, mobile-verify], authData.otp {txnId, otpValue (encrypted)}
export async function createMobileSendOtp(d: Deps, a: { txnId: string; mobile: string }): Promise<{ ok: true; txnId: string; message: string } | Failure> {
  if (!isMobile(a.mobile)) return { ok: false, status: 400, error: 'Mobile number is not valid' }
  const r = await d.call('/abha/api/v3/enrollment/request/otp', {
    method: 'POST',
    body: { txnId: a.txnId, scope: ['abha-enrol', 'mobile-verify'], loginHint: 'mobile', loginId: await d.encrypt(a.mobile), otpSystem: 'abdm' },
  })
  if (r.status === 200 && typeof r.body.txnId === 'string') return { ok: true, txnId: r.body.txnId, message: typeof r.body.message === 'string' ? r.body.message : 'OTP sent' }
  return fail(r.status, r.body, 'The OTP could not be sent')
}
export async function createMobileVerify(d: Deps, a: { txnId: string; otp: string }): Promise<{ ok: true } | Failure> {
  if (!a.txnId) return { ok: false, status: 400, error: 'Start again: the OTP request is missing.' }
  if (!isOtp(a.otp)) return { ok: false, status: 400, error: 'Enter the 6-digit OTP' }
  const r = await d.call('/abha/api/v3/enrollment/auth/byAbdm', {
    method: 'POST',
    body: { scope: ['abha-enrol', 'mobile-verify'], authData: { authMethods: ['otp'], otp: { txnId: a.txnId, otpValue: await d.encrypt(a.otp) } } },
  })
  const failed = typeof r.body.authResult === 'string' && r.body.authResult.toLowerCase() !== 'success'
  if (r.status === 200 && !failed) return { ok: true }
  return fail(r.status, r.body, 'Invalid OTP. Please enter a valid OTP.')
}
