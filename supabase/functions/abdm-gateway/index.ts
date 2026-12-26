// abdm-gateway — Sehatsandhi's side of the ABDM gateway (M1 now; M2 and M3 later).
//
// Two kinds of caller, told apart by the route:
//   • ABDM's gateway, calling back under this URL (no Supabase login):
//       POST /api/v3/hip/patient/share   Scan & Share: a patient shares their ABHA at a counter (0360)
//   • Sehatsandhi staff, from the app (a signed-in session; actions below):
//       { action: 'ping' }               are the credentials accepted? (Sehatsandhi admin only)
//       { action: 'certificate' }        can we load ABDM's public key? (admin only)
//       { action: 'link-facility', businessId }   link its HFR id to our client id (admin only; sandbox)
//       { action: 'bridge-check' }       what callback URL and services does ABDM hold for us? (admin only; read-only)
//       ABHA creation by Aadhaar OTP (any staff of a clinic ABDM is switched on for):
//       { action: 'abha-otp', businessId, aadhaar, consent, consentVersion }   send the OTP
//       { action: 'abha-enrol', businessId, txnId, otp, mobile? }              create / find the ABHA
//       { action: 'abha-suggest', businessId, txnId }                          address suggestions
//       { action: 'abha-claim', businessId, txnId, abhaAddress }               choose the address
//       { action: 'abha-save', businessId, memberId, txnId }                   link it to the patient, verified
//       Verifying an EXISTING ABHA (mode: 'abha-number-mobile' | 'abha-number-aadhaar' | 'aadhaar'):
//       { action: 'abha-login-otp', businessId, mode, value, consent?, consentVersion? }
//       { action: 'abha-login-verify', businessId, mode, txnId, otp, memberId }  → profile (+ who it is already linked to here)
//       { action: 'abha-cmobile-otp' | 'abha-cmobile-verify', businessId, txnId, mobile? | otp, mobileTxnId? }   verify the communication mobile (CRT_ABHA_109)
//       { action: 'abha-addr-search', businessId, value }   which ways in an ABHA address offers; modes address-mobile / address-aadhaar use abha-login-otp/verify
//       { action: 'abha-find', businessId, mobile }                  every ABHA on a mobile, masked
//       { action: 'abha-find-otp', businessId, txnId, index }        OTP for the chosen one
//       { action: 'abha-find-verify', businessId, txnId, otp, memberId }
//       { action: 'abha-card', businessId, txnId, download? }   the ABHA card, as image/PDF base64 (CRT_ABHA_114)
//       { action: 'abha-match', businessId, txnId, mobile? }   is this person already a patient here? (CRT_ABHA_116)
//       { action: 'share-link', businessId, shareId, memberId }   link a received share to a patient (0360)
//       then abha-save links it, as above.
//
// Deploy with --no-verify-jwt: ABDM's callbacks carry no Supabase token. Every
// staff action checks the caller itself. Nothing here returns or logs a token,
// a secret or a patient identifier.
//
// The callback URL given to the portal is
//   https://<project>.supabase.co/functions/v1/abdm-gateway

import { corsHeaders, json } from '../_shared/cors.ts'
import { caller } from '../_shared/caller.ts'
import { checkSession, abdmPublicKey, abhaCall, abhaCallRaw, gatewayCall, gatewayRequest, linkFacility, abdmJwks, jwksSource, config, isConfigured } from '../_shared/abdm/client.ts'
import { otpWaitMinutes, type OtpSeries } from '../_shared/abdm/otpLimit.ts'
import { parseShare, buildOnShare, verifyJwt, type Jwk } from '../_shared/abdm/share.ts'
import { encryptForAbdm } from '../_shared/abdm/crypto.ts'
import { isUnder18, readGuardian } from '../_shared/abdm/guardian.ts'
import {
  CONSENT, requestAadhaarOtp, enrolByAadhaar, suggestAddresses, claimAddress,
  loginRequestOtp, loginVerify, verifyScope, FIND_VERIFY_SCOPE, findAbhaByMobile, findAbhaSendOtp, getProfile, usesAadhaar, getCard, createMobileSendOtp, createMobileVerify, updateMobileSendOtp, updateMobileVerify, searchAddress, isAddressMode, verifyPath, type LoginMode, type Deps, type AbhaProfile } from '../_shared/abdm/abha.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const path = new URL(req.url).pathname.replace(/^\/(functions\/v1\/)?abdm-gateway/, '') || '/'

  // Open: is this deployed and configured? (The portal and monitors can hit it.)
  if (req.method === 'GET' && (path === '/' || path === '/health')) {
    return json({ ok: true, service: 'abdm-gateway', configured: isConfigured() })
  }

  // ── ABDM calling back ──
  if (path === '/api/v3/hip/patient/share' && req.method === 'POST') return await patientShare(req)
  if (path.startsWith('/api/v3/hip/')) {
    // The M2 callbacks are built later. Say so rather than acknowledge what we did not do.
    return json({ error: 'not_implemented', message: 'This callback is not built yet.' }, 501)
  }

  // ── Staff actions ──
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const who = caller(req)
  if (!who) return json({ error: 'Please sign in.' }, 401)
  let body: Record<string, unknown> = {}
  try { body = await req.json() } catch { return json({ error: 'invalid JSON' }, 400) }

  // ABHA creation: staff of a clinic with ABDM switched on.
  if (typeof body.action === 'string' && (body.action.startsWith('abha-') || body.action.startsWith('share-'))) {
    // Anything thrown (ABDM's server down, say) must still come back with our CORS headers and words
    // a person can act on; uncaught, the browser only says "Failed to send a request".
    try { return await abhaAction(who, body) } catch (e) {
      console.error('abha action failed:', body.action, (e as Error).message)
      return json({ error: `ABDM is not answering just now. Try again in a few minutes. (${(e as Error).message})` }, 502)
    }
  }

  const { data: isAdmin } = await who.asCaller.rpc('sehat_is_admin')
  if (!who.isServiceRole && isAdmin !== true) return json({ error: 'Admins only.' }, 403)

  if (body.action === 'ping') {
    const c = config()
    return json({ configured: isConfigured(), gateway: c.gateway, abha: c.abha, cmId: c.cmId, session: await checkSession() })
  }
  if (body.action === 'jwks') {
    try {
      const keys = (await abdmJwks(true)) as Jwk[]
      return json({ ok: true, source: jwksSource(), keys: keys.map(k => ({ kid: String(k.kid ?? '').slice(0, 12), kty: k.kty })) })
    } catch (e) { return json({ ok: false, error: (e as Error).message }) }
  }
  if (body.action === 'certificate') {
    try {
      const key = await abdmPublicKey()
      const alg = key.algorithm as RsaHashedKeyAlgorithm
      return json({ ok: true, algorithm: alg.name, hash: (alg.hash as { name: string }).name, modulusBits: alg.modulusLength })
    } catch (e) { return json({ ok: false, error: (e as Error).message }) }
  }
  // The callback URL ABDM calls (the "bridge"). Only ever OUR own function URL, never one from the request.
  const ourUrl = `${(Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '')}/functions/v1/abdm-gateway`
  // Confirmed on the sandbox 22 Dec 2026: GET /api/hiecm/gateway/v3/bridge-services answers { bridge: { url, active }, services: [] }.
  // (Setting the URL needs no code: it is already registered. Services, i.e. the HFR facility id, come once a facility exists.)
  const BRIDGE_READ = ['/api/hiecm/gateway/v3/bridge-services']
  if (body.action === 'bridge-check') {
    const tried: { path: string; status: number }[] = []
    for (const path of BRIDGE_READ) {
      const r = await gatewayRequest('GET', path).catch(() => ({ status: 0, body: {} as unknown }))
      tried.push({ path, status: r.status })
      if (r.status >= 200 && r.status < 300) return json({ ok: true, ourUrl, path, abdm: r.body, tried })
    }
    return json({ ok: false, ourUrl, tried })
  }
  // Link a clinic's saved Facility ID to our client id. The id and name come from our database, never from the request.
  if (body.action === 'link-facility') {
    const { data: b } = await who.asService.from('businesses').select('name, hfr_id, abdm_enabled').eq('id', String(body.businessId ?? '')).maybeSingle()
    if (!b?.abdm_enabled || !b.hfr_id) return json({ error: 'That clinic has no Facility ID saved, or ABDM is off for it.' }, 400)
    try { return json({ facilityId: b.hfr_id, ...(await linkFacility(b.hfr_id, b.name)) }) } catch (e) { return json({ error: (e as Error).message }, 502) }
  }
  return json({ error: 'unknown action' }, 400)
})


// ── ABHA creation ───────────────────────────────────────────────────────────
// deno-lint-ignore no-explicit-any
async function abhaAction(who: any, body: Record<string, unknown>): Promise<Response> {
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '')
  const businessId = str('businessId')
  if (!businessId) return json({ error: 'businessId required' }, 400)
  if (!isConfigured()) return json({ error: 'ABDM is not connected on this server yet.' }, 503)

  const { error: chk } = await who.asCaller.rpc('sehat_abdm_staff_check', { p_business: businessId })
  if (chk) return json({ error: chk.message }, 403)
  const { data: u } = await who.asCaller.auth.getUser()
  const uid: string | undefined = u?.user?.id
  if (!uid) return json({ error: 'Please sign in again.' }, 401)

  const db = who.asService
  const deps: Deps = { call: (path, init) => abhaCall(path, init), encrypt: async (plain) => encryptForAbdm(await abdmPublicKey(), plain) }
  // For a child the record says who agreed for them.
  const consentDetail = () => {
    const g = readGuardian(body.guardian)
    return `terms; declarations 1,3,4,5; staff and ${g ? `guardian confirmations (${g.relation}: ${g.name})` : 'beneficiary confirmations'}`
  }
  const log = (kind: string, extra: Record<string, unknown> = {}) =>
    db.from('abdm_abha_events').insert({ business_id: businessId, kind, created_by: uid, ...extra }).then(() => undefined, () => undefined)
  // Steps after the first need the flow this person started, for this clinic, still within its 30 minutes.
  const flow = async () => {
    const { data } = await db.from('abdm_flows').select('*').eq('txn_id', str('txnId')).maybeSingle()
    return data && data.business_id === businessId && data.created_by === uid && new Date(data.expires_at) > new Date() ? data : null
  }
  await db.from('abdm_flows').delete().lt('expires_at', new Date().toISOString())

  const memberId = str('memberId') || null
  // Per patient: an OTP and two resends, then 30 minutes. At the desk before a patient exists, only the staff limit applies.
  const patientLocked = async (series: OtpSeries): Promise<Response | null> => {
    if (!memberId) return null
    const { data } = await db.from('abdm_abha_events').select('kind, detail, created_at')
      .eq('business_id', businessId).eq('patient_member_id', memberId)
      .in('kind', ['otp_requested', 'abha_created', 'abha_existing', 'linked'])
      .gte('created_at', new Date(Date.now() - 60 * 60_000).toISOString())
      .order('created_at', { ascending: false }).limit(20)
    const mins = otpWaitMinutes(data ?? [], series, Date.now())
    return mins ? json({ error: `Maximum OTP resend attempts reached for this patient. Please try again after ${mins} min${mins === 1 ? '' : 's'}.` }, 429) : null
  }
  switch (body.action) {
    case 'abha-otp': {
      // The terms must have been shown and accepted (CRT_ABHA_102): the screen says which version it showed.
      if (body.consent !== true || body.declarationsOk !== true || str('consentVersion') !== CONSENT.version) {
        return json({ error: 'Please read and accept the terms first.' }, 400)
      }
      // A patient whose ABHA ABDM has confirmed is not given a second one, from another Aadhaar or otherwise.
      if (memberId) {
        const { data: m } = await db.from('patient_members').select('abha_confirmed_number').eq('id', memberId).maybeSingle()
        if (m?.abha_confirmed_number) return json({ error: `This patient already has ABHA ${m.abha_confirmed_number}. Verify it instead of creating one.` }, 409)
      }
      const since = new Date(Date.now() - 10 * 60_000).toISOString()
      const { count } = await db.from('abdm_abha_events').select('id', { count: 'exact', head: true }).eq('created_by', uid).eq('kind', 'otp_requested').gte('created_at', since)
      if ((count ?? 0) >= 6) return json({ error: 'Too many OTP requests. Try again in 10 minutes.' }, 429)
      const locked = await patientLocked('main')
      if (locked) return locked
      await log('consent', { consent_code: CONSENT.code, consent_version: CONSENT.version, patient_member_id: memberId, detail: consentDetail() })
      const r = await requestAadhaarOtp(deps, str('aadhaar'))
      if (!r.ok) { await log('failed', { detail: `otp_request ${r.status}` }); return json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502) }
      await log('otp_requested', { patient_member_id: memberId })
      return json({ ok: true, txnId: r.txnId, message: r.message })
    }
    case 'abha-enrol': {
      const r = await enrolByAadhaar(deps, { txnId: str('txnId'), otp: str('otp'), mobile: str('mobile') || undefined })
      if (!r.ok) { await log('failed', { detail: `enrol ${r.why ?? r.status}` }); return json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502) }
      // The user's ABDM token stays here; the browser gets the profile only.
      await db.from('abdm_flows').upsert({ txn_id: r.txnId, business_id: businessId, created_by: uid, x_token: r.xToken,
        abha_number: r.profile.abhaNumber, profile: r.profile, expires_at: new Date(Date.now() + 30 * 60_000).toISOString() })
      await log(r.isNew ? 'abha_created' : 'abha_existing', { patient_member_id: memberId })
      return json({ ok: true, txnId: r.txnId, isNew: r.isNew, profile: r.profile })
    }
    case 'abha-mobile-otp':
    case 'abha-mobile-verify': {
      const f = await flow()
      if (!f || !f.x_token) return json({ error: 'This ABHA session has ended. Verify the ABHA again.' }, 409)
      if (body.action === 'abha-mobile-otp') {
        const since = new Date(Date.now() - 10 * 60_000).toISOString()
        const { count } = await db.from('abdm_abha_events').select('id', { count: 'exact', head: true }).eq('created_by', uid).eq('kind', 'otp_requested').gte('created_at', since)
        if ((count ?? 0) >= 6) return json({ error: 'Too many OTP requests. Try again in 10 minutes.' }, 429)
        const locked = await patientLocked('mobile')
        if (locked) return locked
        const r = await updateMobileSendOtp(deps, { xToken: f.x_token as string, mobile: str('mobile') })
        if (!r.ok) { await log('failed', { detail: `mobile_otp ${r.status}` }); return json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502) }
        await log('otp_requested', { patient_member_id: memberId, detail: 'update mobile' })
        return json({ ok: true, mobileTxnId: r.txnId, message: r.message })
      }
      const v = await updateMobileVerify(deps, { xToken: f.x_token as string, txnId: str('mobileTxnId'), otp: str('otp') })
      if (!v.ok) { await log('failed', { detail: `mobile_verify ${v.status}` }); return json({ error: v.error }, v.status >= 400 && v.status < 600 ? v.status : 502) }
      return json({ ok: true })
    }
    case 'abha-addr-search': {
      const r = await searchAddress(deps, str('value'), config().cmId === 'sbx' ? 'sbx' : 'abdm')
      return r.ok ? json({ ok: true, address: r.address, ways: r.ways, others: r.others }) : json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502)
    }
    case 'abha-login-otp': {
      const mode = str('mode') as LoginMode
      // The Aadhaar-based ways send an OTP to the Aadhaar-linked mobile: NHA's terms apply to them.
      if (usesAadhaar(mode) && (body.consent !== true || body.declarationsOk !== true || str('consentVersion') !== CONSENT.version)) {
        return json({ error: 'Please read and accept the terms first.' }, 400)
      }
      const since = new Date(Date.now() - 10 * 60_000).toISOString()
      const { count } = await db.from('abdm_abha_events').select('id', { count: 'exact', head: true }).eq('created_by', uid).eq('kind', 'otp_requested').gte('created_at', since)
      if ((count ?? 0) >= 6) return json({ error: 'Too many OTP requests. Try again in 10 minutes.' }, 429)
      const locked = await patientLocked('main')
      if (locked) return locked
      if (usesAadhaar(mode)) await log('consent', { consent_code: CONSENT.code, consent_version: CONSENT.version, patient_member_id: memberId, detail: consentDetail() })
      const r = await loginRequestOtp(deps, { mode, value: str('value'), domain: config().cmId === 'sbx' ? 'sbx' : 'abdm' })
      if (!r.ok) { await log('failed', { detail: `login_otp ${r.status}` }); return json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502) }
      await log('otp_requested', { patient_member_id: memberId, detail: `verify:${mode}` })
      return json({ ok: true, txnId: r.txnId, message: r.message })
    }
    case 'abha-find': {
      const r = await findAbhaByMobile(deps, str('mobile'))
      if (!r.ok && r.why) await log('failed', { patient_member_id: memberId, detail: `find_mobile ${r.why}` })
      return r.ok ? json({ ok: true, txnId: r.txnId, found: r.found }) : json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502)
    }
    case 'abha-find-otp': {
      const since = new Date(Date.now() - 10 * 60_000).toISOString()
      const { count } = await db.from('abdm_abha_events').select('id', { count: 'exact', head: true }).eq('created_by', uid).eq('kind', 'otp_requested').gte('created_at', since)
      if ((count ?? 0) >= 6) return json({ error: 'Too many OTP requests. Try again in 10 minutes.' }, 429)
      const locked = await patientLocked('main')
      if (locked) return locked
      const r = await findAbhaSendOtp(deps, { txnId: str('txnId'), index: Number(body.index) })
      if (!r.ok) { await log('failed', { detail: `find_otp ${r.status}` }); return json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502) }
      await log('otp_requested', { patient_member_id: memberId, detail: 'verify:find' })
      return json({ ok: true, txnId: r.txnId, message: r.message })
    }
    case 'abha-login-verify':
    case 'abha-find-verify': {
      const scope = body.action === 'abha-find-verify' ? FIND_VERIFY_SCOPE : verifyScope(str('mode') as LoginMode)
      if (!scope) return json({ error: 'Unknown way of verifying' }, 400)
      const viaAddress = body.action === 'abha-login-verify' && isAddressMode(str('mode') as LoginMode)
      const v = await loginVerify(deps, { scope, txnId: str('txnId'), otp: str('otp'), path: body.action === 'abha-login-verify' ? verifyPath(str('mode') as LoginMode) : undefined })
      if (!v.ok) { await log('failed', { detail: `verify ${v.status}` }); return json({ error: v.error }, v.status >= 400 && v.status < 600 ? v.status : 502) }
      const p = await getProfile(deps, v.xToken, viaAddress)
      if (!p.ok) return json({ error: p.error }, p.status >= 400 && p.status < 600 ? p.status : 502)
      // The user's token stays here, under the txnId the person started with.
      await db.from('abdm_flows').upsert({ txn_id: str('txnId'), business_id: businessId, created_by: uid, x_token: v.xToken,
        abha_number: p.profile.abhaNumber, abha_address: p.profile.addresses[0] ?? null, profile: p.profile,
        expires_at: new Date(Date.now() + 30 * 60_000).toISOString() })
      await log('abha_existing', { patient_member_id: memberId })
      // Already on a patient of THIS clinic? (VRFY_ABHA_308: no duplicate registration.)
      const { data: hit } = await db.from('patient_members').select('id, full_name').eq('abha_number', p.profile.abhaNumber).eq('status', 'active')
      let linkedTo: { memberId: string; name: string } | null = null
      for (const h of (hit ?? []) as { id: string; full_name: string }[]) {
        if (h.id === memberId) continue
        const { data: bp } = await db.from('business_patients').select('patient_member_id').eq('business_id', businessId).eq('patient_member_id', h.id).maybeSingle()
        if (bp) { linkedTo = { memberId: h.id, name: h.full_name }; break }
      }
      return json({ ok: true, txnId: str('txnId'), profile: p.profile, linkedTo })
    }
    case 'abha-match': {
      const f = await flow()
      if (!f) return json({ error: 'This ABHA session has ended. Start again.' }, 409)
      const pr = (f.profile ?? {}) as { abhaNumber?: string; name?: string; gender?: string; dob?: string }
      const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(pr.dob ?? '')
      const dob = m ? `${m[3]}-${m[2]}-${m[1]}` : null
      const { data, error } = await who.asCaller.rpc('sehat_abdm_match_patient', {
        p_business: businessId, p_abha: pr.abhaNumber ?? f.abha_number, p_name: pr.name ?? '', p_gender: pr.gender ?? null, p_dob: dob, p_mobile: str('mobile') || null, p_mrn: str('mrn') || null,
      })
      if (error) return json({ error: error.message }, 409)
      return json({ ok: true, ...(data as Record<string, unknown>) })
    }
    case 'abha-card': {
      const f = await flow()
      if (!f || !f.x_token) return json({ error: 'This ABHA session has ended. Verify the ABHA again to see the card.' }, 409)
      const r = await getCard({ raw: (path, init) => abhaCallRaw(path, init) }, { xToken: f.x_token as string, download: body.download === true })
      return r.ok ? json({ ok: true, contentType: r.contentType, data: r.base64 }) : json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502)
    }
    case 'share-link': {
      const shareId = str('shareId')
      if (!shareId || !memberId) return json({ error: 'shareId and memberId required' }, 400)
      const { data, error } = await db.rpc('sehat_abdm_link_share', { p_business: businessId, p_share: shareId, p_member: memberId, p_by: uid })
      if (error) return json({ error: error.message }, 409)
      await log('linked', { patient_member_id: memberId, detail: 'scan and share' })
      return json({ ok: true, ...(data as Record<string, unknown>) })
    }
    case 'abha-cmobile-otp':
    case 'abha-cmobile-verify': {
      // The communication mobile of a NEW ABHA, proved by OTP when it is not the Aadhaar-linked one (CRT_ABHA_109).
      if (!(await flow())) return json({ error: 'This ABHA session has ended. Start again.' }, 409)
      if (body.action === 'abha-cmobile-otp') {
        const since = new Date(Date.now() - 10 * 60_000).toISOString()
        const { count } = await db.from('abdm_abha_events').select('id', { count: 'exact', head: true }).eq('created_by', uid).eq('kind', 'otp_requested').gte('created_at', since)
        if ((count ?? 0) >= 6) return json({ error: 'Too many OTP requests. Try again in 10 minutes.' }, 429)
        const locked = await patientLocked('mobile')
        if (locked) return locked
        const r = await createMobileSendOtp(deps, { txnId: str('txnId'), mobile: str('mobile') })
        if (!r.ok) { await log('failed', { detail: `cmobile_otp ${r.status}` }); return json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502) }
        await log('otp_requested', { patient_member_id: memberId, detail: 'communication mobile' })
        return json({ ok: true, txnId: r.txnId, message: r.message })
      }
      const v = await createMobileVerify(deps, { txnId: str('mobileTxnId') || str('txnId'), otp: str('otp') })
      if (!v.ok) { await log('failed', { detail: `cmobile_verify ${v.status}` }); return json({ error: v.error }, v.status >= 400 && v.status < 600 ? v.status : 502) }
      return json({ ok: true })
    }
    case 'abha-suggest': {
      if (!(await flow())) return json({ error: 'This ABHA session has ended. Start again.' }, 409)
      const r = await suggestAddresses(deps, str('txnId'))
      return r.ok ? json({ ok: true, addresses: r.addresses }) : json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502)
    }
    case 'abha-claim': {
      if (!(await flow())) return json({ error: 'This ABHA session has ended. Start again.' }, 409)
      const r = await claimAddress(deps, { txnId: str('txnId'), name: str('abhaAddress') })
      if (!r.ok) return json({ error: r.error }, r.status >= 400 && r.status < 600 ? r.status : 502)
      await db.from('abdm_flows').update({ abha_address: r.address, abha_number: r.abhaNumber || undefined }).eq('txn_id', str('txnId'))
      await log('address_claimed', { patient_member_id: memberId })
      return json({ ok: true, abhaNumber: r.abhaNumber, address: r.address })
    }
    case 'abha-save': {
      const f = await flow()
      if (!f) return json({ error: 'This ABHA session has ended. Start again.' }, 409)
      if (!memberId) return json({ error: 'memberId required' }, 400)
      // Under 18 by ABDM's own date of birth: nothing is linked without a parent or guardian.
      const child = isUnder18((f.profile as Partial<AbhaProfile> | null)?.dob)
      const guardian = readGuardian(body.guardian)
      if (child && !guardian) return json({ error: 'This patient is under 18. Add the parent or guardian and their agreement first.' }, 400)
      if (child && guardian) await log('consent', { consent_code: CONSENT.code, consent_version: CONSENT.version, patient_member_id: memberId, detail: `guardian agreed to linking (${guardian.relation}: ${guardian.name})` })
      const { data, error } = await db.rpc('sehat_abdm_save_abha', { p_business: businessId, p_member: memberId, p_number: f.abha_number, p_address: f.abha_address ?? (Array.isArray(f.profile?.addresses) ? f.profile.addresses[0] ?? null : null), p_by: uid })
      if (error) return json({ error: error.message }, 409)
      // Name, date of birth, gender and photo are ABDM's, from the flow. The browser supplies only the editable fields.
      const pf = (f.profile ?? {}) as Partial<AbhaProfile>
      const born = /^(\d{2})-(\d{2})-(\d{4})$/.exec(pf.dob ?? '')
      const sent = body.details && typeof body.details === 'object' ? body.details as Record<string, unknown> : null
      const { error: perr } = await db.rpc('sehat_abdm_save_profile', {
        p_business: businessId, p_member: memberId, p_name: pf.name ?? null, p_gender: pf.gender ?? null,
        p_dob: born ? `${born[3]}-${born[2]}-${born[1]}` : null, p_photo: pf.photo || null,
        p_details: sent ?? { address: pf.address, pinCode: pf.pinCode, email: pf.email, mobile: pf.mobile, state: pf.stateName, district: pf.districtName, city: pf.city }, p_by: uid,
      })
      if (perr) return json({ error: `The ABHA is linked, but its details were not saved: ${perr.message}` }, 409)
      await log('linked', { patient_member_id: memberId })
      // The flow (and the user's ABDM token in it) stays until it expires, 30 minutes after it began, so the card can still be shown.
      return json({ ok: true, ...(data as Record<string, unknown>) })
    }
  }
  return json({ error: 'unknown action' }, 400)
}

// ── Scan & Share: ABDM calls us when a patient scans the counter QR and shares their profile ──
// Order matters: prove it is ABDM, answer 200 straight away, then issue the token and reply
// to ABDM (the patient's app waits only 30 seconds). Nothing is logged that identifies the patient.
async function patientShare(req: Request): Promise<Response> {
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  try {
    const v = await verifyJwt(bearer, (await abdmJwks()) as Jwk[], Date.now(), 'account')
    if (!v.ok) { console.error('abdm share rejected:', v.reason); return json({ error: 'unauthorized' }, 401) }
  } catch (e) { console.error('abdm share: keys unavailable', (e as Error).message); return json({ error: 'unauthorized' }, 401) }
  let body: Record<string, unknown> = {}
  try { body = await req.json() } catch { return json({ error: 'invalid JSON' }, 400) }
  const s = parseShare(body)
  const requestId = req.headers.get('REQUEST-ID') ?? ''
  if (!s || !requestId) return json({ error: 'invalid share' }, 400)

  const t0 = Date.now()
  const work = (async () => {
    const db = caller(new Request('http://x', { headers: { Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}` } }))!.asService
    const { data, error } = await db.rpc('sehat_abdm_receive_share', {
      p_hip: s.hipId, p_counter: s.counter, p_request: requestId, p_address: s.abhaAddress, p_number: s.abhaNumber,
      p_name: s.name, p_gender: s.gender, p_year: s.year, p_month: s.month, p_day: s.day, p_phone: s.phone,
    })
    const tRpc = Date.now() - t0
    const reply = !error && data
      ? buildOnShare(requestId, s, (data as { token_number: number }).token_number)
      : buildOnShare(requestId, null, null, { code: 'ABDM-9999', message: error ? 'Could not register the share' : 'This facility is not set up for Scan & Share' })
    const r = await gatewayCall('/api/hiecm/patient-share/v3/on-share', reply).catch(() => ({ status: 0, body: {} }))
    if (data) await db.from('abdm_shares').update({ reply_status: String(r.status) }).eq('request_id', requestId)
    // The shared address, kept with the scan; a trigger copies it to the patient's record (0381).
    if (data && s.details) await db.from('abdm_shares').update({ details: s.details }).eq('request_id', requestId)
    // Timing only, nothing that identifies the patient. ABDM expects the profile-on-share answer within 10 seconds of the callback.
    console.log(`abdm share: saved in ${tRpc} ms, on-share answered in ${Date.now() - t0} ms (HTTP ${r.status})`)
  })()
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime
  if (rt?.waitUntil) rt.waitUntil(work); else await work
  return json({ ok: true })
}
