// The ABDM gateway client (M1): session token, the headers every call carries,
// and one place that talks to ABDM so nothing else handles the credentials.
//
// Env (sandbox project only until NHA issues production credentials):
//   ABDM_CLIENT_ID, ABDM_CLIENT_SECRET   issued on the sandbox portal
//   ABDM_GATEWAY_URL                     https://dev.abdm.gov.in   (sandbox)
//   ABDM_ABHA_URL                        optional, default https://abhasbx.abdm.gov.in
//   ABDM_CM_ID                           optional, default "sbx"
//
// Rules: the access token never leaves this module except as an Authorization
// header to ABDM; nothing here logs a token, a secret, a body or an identifier.

import { importAbdmPublicKey } from './crypto.ts'

const trim = (s: string) => s.replace(/\/+$/, '')
const env = (k: string) => Deno.env.get(k) ?? ''

export const config = () => ({
  clientId: env('ABDM_CLIENT_ID'),
  clientSecret: env('ABDM_CLIENT_SECRET'),
  // The portal shows ".../gateway"; the v3 docs put the session API at /api/hiecm/gateway/v3/sessions.
  gateway: trim(env('ABDM_GATEWAY_URL') || 'https://dev.abdm.gov.in').replace(/\/gateway$/, ''),
  abha: trim(env('ABDM_ABHA_URL') || 'https://abhasbx.abdm.gov.in'),
  cmId: env('ABDM_CM_ID') || 'sbx',
})
export const isConfigured = () => !!(config().clientId && config().clientSecret)

/** ABDM wants REQUEST-ID (uuid) and TIMESTAMP (ISO 8601 UTC) on every call. */
export const baseHeaders = (): Record<string, string> => ({
  'Content-Type': 'application/json',
  'REQUEST-ID': crypto.randomUUID(),
  'TIMESTAMP': new Date().toISOString(),
})

interface Token { value: string; expiresAt: number }
let cached: Token | null = null

/** A gateway access token, cached until shortly before it expires. Never returned to callers outside this module. */
async function token(force = false): Promise<string> {
  if (!force && cached && cached.expiresAt > Date.now() + 60_000) return cached.value
  const c = config()
  if (!c.clientId || !c.clientSecret) throw new Error('ABDM credentials are not set on this project.')
  const res = await fetch(`${c.gateway}/api/hiecm/gateway/v3/sessions`, {
    method: 'POST',
    headers: { ...baseHeaders(), 'X-CM-ID': c.cmId },
    body: JSON.stringify({ clientId: c.clientId, clientSecret: c.clientSecret, grantType: 'client_credentials' }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body?.accessToken) {
    throw new Error(`ABDM session refused (HTTP ${res.status}${body?.message ? `: ${String(body.message).slice(0, 120)}` : ''}).`)
  }
  const secs = Number(body.expiresIn) > 0 ? Number(body.expiresIn) : 600
  cached = { value: String(body.accessToken), expiresAt: Date.now() + secs * 1000 }
  return cached.value
}

/** Is the session API reachable and are the credentials accepted? Says nothing about the token itself. */
export async function checkSession(): Promise<{ ok: boolean; expiresInSeconds?: number; error?: string }> {
  try {
    await token(true)
    return { ok: true, expiresInSeconds: Math.max(0, Math.round(((cached?.expiresAt ?? 0) - Date.now()) / 1000)) }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** A call to the ABHA service (enrolment, login, profile). Retries once with a fresh token on 401. */
export async function abhaCall(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const c = config()
  const go = async (force: boolean) => {
    const res = await fetch(`${c.abha}${path}`, {
      method: init.method ?? 'POST',
      headers: { ...baseHeaders(), ...(init.headers ?? {}), Authorization: `Bearer ${await token(force)}` },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })
    return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> }
  }
  const first = await go(false)
  return first.status === 401 ? await go(true) : first
}

/** A call to the ABDM gateway itself (not the ABHA service): used to answer ABDM's callbacks. */
export async function gatewayCall(path: string, body: unknown) {
  const c = config()
  const go = async (force: boolean) => {
    const res = await fetch(`${c.gateway}${path}`, {
      method: 'POST',
      headers: { ...baseHeaders(), 'X-CM-ID': c.cmId, Authorization: `Bearer ${await token(force)}` },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> }
  }
  const first = await go(false)
  return first.status === 401 ? await go(true) : first
}

/** Any call to the ABDM gateway itself (GET/PATCH/PUT): the bridge URL and the services registered for it. Retries once on 401. */
export async function gatewayRequest(method: string, path: string, body?: unknown) {
  const c = config()
  const go = async (force: boolean) => {
    const res = await fetch(`${c.gateway}${path}`, {
      method,
      headers: { ...baseHeaders(), 'X-CM-ID': c.cmId, Authorization: `Bearer ${await token(force)}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => ({})) as unknown }
  }
  const first = await go(false)
  return first.status === 401 ? await go(true) : first
}

/**
 * Links a facility (HFR id) to OUR client id, so ABDM can route a patient's share to this bridge.
 * The path and body are NOT from official documentation (23 Dec 2026), so the caller returns ABDM's
 * answer as it came. Sandbox only. A refusal can arrive as HTTP 200 with an error inside.
 */
export async function linkFacility(facilityId: string, facilityName: string) {
  const c = config()
  if (c.cmId !== 'sbx') throw new Error('Linking a facility is built for the sandbox only.')
  const url = env('ABDM_FACILITY_LINK_URL') || 'https://apihspsbx.abdm.gov.in/v4/int/v1/bridges/MutipleHRPAddUpdateServices'
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...baseHeaders(), 'X-CM-ID': c.cmId, Authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ facilityId, facilityName, HRP: [{ bridgeId: c.clientId, hipName: facilityName, type: 'HIP', active: true }] }),
  })
  const text = (await res.text()).split(c.clientId).join('<client id>').slice(0, 1500)
  return { status: res.status, answer: text }
}

let jwksCache: { keys: unknown[]; at: number; source: string } | null = null
/**
 * ABDM's public signing keys, cached for an hour. CARE's ABDM plugin (ABDM's own reference
 * implementation) reads <gateway>/gateway/v3/certs with the standard headers; that address answers
 * 401 without a session and 404 on the bare host, so we try it WITH our session token first and fall
 * back to the public v0.5 address (which serves the same RS256 key). ABDM_JWKS_URL overrides both.
 */
export async function abdmJwks(force = false): Promise<unknown[]> {
  if (!force && jwksCache && Date.now() - jwksCache.at < 3_600_000) return jwksCache.keys
  const c = config()
  const tries: { url: string; auth: boolean }[] = env('ABDM_JWKS_URL')
    ? [{ url: env('ABDM_JWKS_URL'), auth: false }]
    : [{ url: `${c.gateway}/api/hiecm/gateway/v3/certs`, auth: true }, { url: `${c.gateway}/gateway/v0.5/certs`, auth: false }]
  let last = 'no source'
  for (const t of tries) {
    try {
      const headers: Record<string, string> = { ...baseHeaders(), 'X-CM-ID': c.cmId }
      if (t.auth) headers.Authorization = `Bearer ${await token()}`
      const res = await fetch(t.url, { headers })
      const j = await res.json().catch(() => ({}))
      if (res.ok && Array.isArray(j?.keys) && j.keys.length) { jwksCache = { keys: j.keys, at: Date.now(), source: new URL(t.url).pathname }; return jwksCache.keys }
      last = `HTTP ${res.status} at ${new URL(t.url).pathname}`
    } catch (e) { last = String((e as Error).message ?? e).slice(0, 80) }
  }
  throw new Error(`ABDM keys not available (${last})`)
}
export const jwksSource = () => jwksCache?.source ?? null

/** A call whose answer is a FILE (the ABHA card): returns the bytes as base64 and the content type. Retries once on 401. */
export async function abhaCallRaw(path: string, init: { headers?: Record<string, string> } = {}) {
  const c = config()
  const go = async (force: boolean) => {
    const res = await fetch(`${c.abha}${path}`, { method: 'GET', headers: { ...baseHeaders(), ...(init.headers ?? {}), Authorization: `Bearer ${await token(force)}` } })
    const buf = new Uint8Array(await res.arrayBuffer())
    let bin = ''
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
    return { status: res.status, contentType: res.headers.get('content-type') ?? '', base64: btoa(bin), size: buf.length }
  }
  const first = await go(false)
  return first.status === 401 ? await go(true) : first
}

let certCache: { key: CryptoKey; at: number } | null = null
/** ABDM's public key for encrypting Aadhaar, mobile and OTP values. Cached for an hour. */
export async function abdmPublicKey(): Promise<CryptoKey> {
  if (certCache && Date.now() - certCache.at < 3_600_000) return certCache.key
  const r = await abhaCall('/abha/api/v3/profile/public/certificate', { method: 'GET' })
  const pk = r.body?.publicKey
  if (r.status !== 200 || typeof pk !== 'string') throw new Error(`ABDM public key not available (HTTP ${r.status}).`)
  const key = await importAbdmPublicKey(pk)
  certCache = { key, at: Date.now() }
  return key
}
