// patient-otp — a patient signs in to the Sehatsandhi app with a code sent to
// their WhatsApp (0196).
//
//   { action: 'request', phone }        → sends a 6-digit code on WhatsApp
//   { action: 'verify',  phone, code }  → { tokenHash } the app exchanges for a session
//
// Unlike clinic-otp this takes ANY Indian mobile: a patient has nothing to be
// registered against first. The login is a patient account only — a row in
// patient_app_accounts — and its synthetic address (91XXXXXXXXXX@patient.
// sehatsandhi.in) matches no business, practitioner or admin, so it can never
// reach a clinic's data.
//
// Deploy with --no-verify-jwt: the caller is not signed in yet.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//      AISENSY_API_KEY + AISENSY_PATIENT_LOGIN_CAMPAIGN (or AISENSY_LOGIN_CAMPAIGN)
//        — an approved authentication template taking the code as its one variable;
//      PATIENT_OTP_ECHO — sandbox only: returns the code when nothing could send it;
//      REVIEW_PATIENT_PHONE + REVIEW_PATIENT_CODE + REVIEW_LOGIN_UNTIL (YYYY-MM-DD)
//        — app-store review: that one number signs in with that fixed code, no
//          WhatsApp sent, until the date (0206 made its demo records and stops
//          it reaching real businesses). Unset, or past the date, it is off.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'
import { sendTemplate } from '../_shared/whatsapp.ts'
import { isTestNumber } from '../_shared/testNumbers.ts'
import { clientIp } from '../_shared/clientIp.ts'

const CODE_TTL_MINUTES = 10
const MAX_ATTEMPTS = 5
const RESEND_COOLDOWN_SECONDS = 60
const MAX_CODES_PER_HOUR = 5

function normalisePhone(raw: string): string | null {
  let d = (raw ?? '').replace(/\D/g, '')
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  return /^[6-9][0-9]{9}$/.test(d) ? `91${d}` : null
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

function generateCode(): string {
  const a = new Uint32Array(1)
  crypto.getRandomValues(a)
  return String(a[0] % 1_000_000).padStart(6, '0')
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

/** The app reviewer's number, while the review window is open; else null. */
function reviewLogin(phone: string): string | null {
  const p = normalisePhone(Deno.env.get('REVIEW_PATIENT_PHONE') ?? '')
  const code = (Deno.env.get('REVIEW_PATIENT_CODE') ?? '').replace(/\D/g, '')
  const until = Deno.env.get('REVIEW_LOGIN_UNTIL') ?? ''
  const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)
  if (!p || p !== phone || code.length !== 6 || !/^\d{4}-\d{2}-\d{2}$/.test(until) || today > until) return null
  return code
}

/** WhatsApp, as clinic-otp sends. null = not configured. */
async function sendCode(phone: string, code: string): Promise<boolean | null> {
  const r = await sendTemplate({
    campaignEnv: ['AISENSY_PATIENT_LOGIN_CAMPAIGN', 'AISENSY_LOGIN_CAMPAIGN'],
    to: phone, userName: 'Sehatsandhi', params: [code], otp: true,
  })
  if (r.ok) return true
  if (!r.provider) return null
  // Never log the code — it is a live credential.
  console.error(`patient-otp: ${r.provider} refused: ${r.error}`)
  return false
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  let body: { action?: string; phone?: string; code?: string }
  try { body = await req.json() } catch { return json({ error: 'invalid JSON' }, 400) }

  const phone = normalisePhone(String(body.phone ?? ''))
  if (!phone) return json({ error: 'Enter your 10-digit mobile number.' }, 400)

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  if (body.action === 'request') {
    // SECURITY (audit F-09): one address, at most 15 code requests an hour, and a platform-wide ceiling,
    // so these endpoints cannot be used to send unlimited paid WhatsApp messages.
    {
      const ip = clientIp(req)
      const [{ data: okIp }, { data: okAll }] = await Promise.all([
        db.rpc('sehat_rate_hit', { p_key: `otp:patient:ip:${ip}`, p_limit: 15, p_window_seconds: 3600 }),
        db.rpc('sehat_rate_hit', { p_key: `otp:patient:all`, p_limit: 1500, p_window_seconds: 3600 }),
      ])
      if (okIp === false || okAll === false) return json({ error: 'Too many requests. Please try again later.' }, 429)
    }
    const hourAgo = new Date(Date.now() - 3600_000).toISOString()
    const { data: recent } = await db.from('login_codes').select('created_at')
      .eq('phone', phone).gte('created_at', hourAgo).order('created_at', { ascending: false })
    const rows = (recent ?? []) as { created_at: string }[]
    if (rows.length) {
      const age = (Date.now() - new Date(rows[0].created_at).getTime()) / 1000
      if (age < RESEND_COOLDOWN_SECONDS) return json({ ok: true, retryInSeconds: Math.ceil(RESEND_COOLDOWN_SECONDS - age) })
    }
    if (rows.length >= MAX_CODES_PER_HOUR) return json({ error: 'Too many codes asked for. Try again in an hour.' }, 429)

    // App-store review: the fixed code, nothing sent. Verified like any other.
    const review = reviewLogin(phone)
    const code = review ?? generateCode()
    await db.from('login_codes').insert({
      phone, code_hash: await sha256Hex(code), business_id: null,
      expires_at: new Date(Date.now() + CODE_TTL_MINUTES * 60_000).toISOString(),
    })
    if (review) return json({ ok: true })
    // Sandbox QA test numbers: nothing is sent, the code goes to the screen.
    if (isTestNumber(phone)) return json({ ok: true, devCode: code, delivered: false })
    const sent = await sendCode(phone, code)
    if (!sent && Deno.env.get('PATIENT_OTP_ECHO') === 'true') return json({ ok: true, devCode: code, delivered: false })
    if (sent === null) return json({ error: 'DELIVERY_UNAVAILABLE', message: 'Sign-in codes cannot be sent just now. Please use WhatsApp to message us meanwhile.' }, 502)
    if (!sent) return json({ error: 'DELIVERY_FAILED', message: 'We could not send the code to this WhatsApp number. Check it is on WhatsApp and try again.' }, 502)
    return json({ ok: true })
  }

  if (body.action === 'verify') {
    const code = String(body.code ?? '').replace(/\D/g, '')
    if (code.length !== 6) return json({ error: 'Enter the 6-digit code.' }, 400)
    const { data: row } = await db.from('login_codes').select('*')
      .eq('phone', phone).is('consumed_at', null).is('business_id', null)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    const rec = row as { id: string; code_hash: string; expires_at: string; attempts: number } | null
    if (!rec || new Date(rec.expires_at) < new Date()) return json({ error: 'That code has expired. Ask for a new one.' }, 400)
    // SECURITY (audit H3): one attempt claimed atomically before the comparison.
    const { data: claimed } = await db.rpc('sehat_otp_claim_attempt', { p_table: 'login_codes', p_id: rec.id, p_max: MAX_ATTEMPTS })
    if (claimed === null || claimed === undefined) {
      await db.from('login_codes').update({ consumed_at: new Date().toISOString() }).eq('id', rec.id)
      return json({ error: 'Too many wrong tries. Ask for a new code.' }, 429)
    }
    if (!timingSafeEqual(await sha256Hex(code), rec.code_hash)) {
      return json({ error: 'That code is not right.' }, 400)
    }
    await db.from('login_codes').update({ consumed_at: new Date().toISOString() }).eq('id', rec.id)

    const email = `${phone}@patient.sehatsandhi.in`
    let userId: string | null = null
    const { data: existing } = await db.from('patient_app_accounts').select('auth_uid').eq('phone', phone).maybeSingle()
    userId = (existing as { auth_uid?: string } | null)?.auth_uid ?? null
    if (!userId) {
      const { data: created } = await db.auth.admin.createUser({ email, email_confirm: true, user_metadata: { phone, via: 'patient-otp' } })
      userId = created?.user?.id ?? null
    }
    const { data: link, error: linkErr } = await db.auth.admin.generateLink({ type: 'magiclink', email })
    if (!userId) userId = link?.user?.id ?? null
    if (linkErr || !userId || !link?.properties?.hashed_token) return json({ error: 'Could not start your session. Please try again.' }, 500)

    const { error: accErr } = await db.rpc('sehat_link_patient_account', { p_uid: userId, p_phone: phone })
    if (accErr) return json({ error: 'Could not start your session. Please try again.' }, 500)
    return json({ ok: true, tokenHash: link.properties.hashed_token })
  }

  return json({ error: 'unknown action' }, 400)
})
