// clinic-otp — log a business in with a code sent to its WhatsApp number.
//
// The business wizard collects a phone number and no password, so this is the
// only way an owner reaches the dashboard where their reports, roster, GSTIN and
// appointments live.
//
// Two actions on one function so they cannot drift apart:
//   { action: 'request', phone }         → sends a code, always answers the same
//   { action: 'verify',  phone, code }   → returns a Supabase session
//
// Deploy with --no-verify-jwt: the caller is by definition not logged in yet.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//      AISENSY_API_KEY, AISENSY_LOGIN_CAMPAIGN   — the live sender
//      META_PHONE_NUMBER_ID, META_ACCESS_TOKEN                   (optional)
//      META_TEMPLATE_NAME, META_TEMPLATE_LANG                    (optional)
//      CLINIC_OTP_ECHO — sandbox only; returns the code in the response so the
//                        flow can be tested before any provider is wired up.
//
// WhatsApp only, by design: the number is collected at signup as a WhatsApp
// number and that is the one channel we know reaches this audience. There is no
// SMS fallback — a business whose number is not on WhatsApp cannot log in, so
// that case gets its own message rather than a silent failure.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'
import { sendTemplate } from '../_shared/whatsapp.ts'
import { ensureLoginFor } from '../_shared/loginAccount.ts'
import { isTestNumber } from '../_shared/testNumbers.ts'
import { clientIp } from '../_shared/clientIp.ts'

const CODE_TTL_MINUTES = 10
const MAX_ATTEMPTS = 5
const RESEND_COOLDOWN_SECONDS = 60

/** Digits only, with country code. Matches what the wizard stores. */
function normalisePhone(raw: string): string | null {
  const d = (raw ?? '').replace(/\D/g, '')
  if (d.length === 10) return `91${d}`
  if (d.length === 12 && d.startsWith('91')) return d
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`
  return null
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Six digits, from the CSPRNG. Math.random is not acceptable for a credential. */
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

/**
 * `sent` is whether a provider accepted the message. `unreachable` means the
 * number is not on WhatsApp — a permanent failure, distinct from "nothing is
 * configured", because retrying will never help and the caller must say so.
 */
type SendResult = {
  sent: boolean
  /** The number is not on WhatsApp. Permanent — retrying cannot fix it. */
  unreachable?: boolean
  /** No provider credentials at all, so nothing was even attempted. */
  unconfigured?: boolean
}

/**
 * WhatsApp delivery, through whichever provider is set up (_shared/whatsapp.ts).
 * Both are WhatsApp — there is no SMS path here. Never log `code`: it is a
 * live credential.
 */
async function sendCode(phone: string, code: string): Promise<SendResult> {
  const r = await sendTemplate({
    // From the main number, not the business one: login_code is approved only
    // in the main number's account, and Meta refuses it from the other (28 Oct
    // 2026, "(#100) Invalid parameter").
    campaignEnv: 'AISENSY_LOGIN_CAMPAIGN', to: phone, userName: 'Sehatsandhi', params: [code], otp: true,
  })
  if (r.ok) return { sent: true }
  // Nothing was even attempted: no provider has credentials. Worth separating
  // from a provider that tried and failed, because the fix is ours and the
  // business can do nothing about it.
  if (!r.provider) return { sent: false, unconfigured: true }
  console.error(`clinic-otp: ${r.provider} refused: ${r.error}`)
  return { sent: false, unreachable: r.unreachable }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  let body: { action?: string; phone?: string; code?: string }
  try { body = await req.json() } catch { return json({ error: 'invalid JSON' }, 400) }

  const phone = normalisePhone(String(body.phone ?? ''))
  if (!phone) return json({ error: 'Enter the 10-digit number you registered with.' }, 400)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // ── request ──────────────────────────────────────────────────────────────
  if (body.action === 'request') {
    // SECURITY (audit F-09): one address, at most 15 code requests an hour, and a platform-wide ceiling,
    // so these endpoints cannot be used to send unlimited paid WhatsApp messages.
    {
      const ip = clientIp(req)
      const [{ data: okIp }, { data: okAll }] = await Promise.all([
        supabase.rpc('sehat_rate_hit', { p_key: `otp:clinic:ip:${ip}`, p_limit: 15, p_window_seconds: 3600 }),
        supabase.rpc('sehat_rate_hit', { p_key: `otp:clinic:all`, p_limit: 1500, p_window_seconds: 3600 }),
      ])
      if (okIp === false || okAll === false) return json({ error: 'Too many requests. Please try again later.' }, 429)
    }
    // Match on the digits, however the number was typed at signup. Either side
    // of the model can log in: a business on its own number, and a doctor on
    // theirs — a visiting consultant has no listing of their own to be found by.
    const [{ data: listings }, { data: people }] = await Promise.all([
      supabase.from('businesses').select('id, name, phone').not('phone', 'is', null),
      supabase.from('practitioners').select('id, full_name, phone').not('phone', 'is', null),
    ])
    const match =
      (listings ?? []).find(d => normalisePhone(String(d.phone)) === phone)
      ?? (people ?? []).find(d => normalisePhone(String(d.phone)) === phone)

    // Answer identically whether or not the number is registered. Otherwise this
    // endpoint tells anyone which numbers belong to businesses on the platform.
    const sameAnswer = { ok: true, message: 'If that number is registered, a code is on its way.' }

    if (!match) return json(sameAnswer)

    // SECURITY (audit H3/F-09): at most 6 codes an hour per number, so new codes cannot be requested forever.
    const { count: lastHour } = await supabase.from('login_codes').select('id', { count: 'exact', head: true })
      .eq('phone', phone).gte('created_at', new Date(Date.now() - 3_600_000).toISOString())
    if ((lastHour ?? 0) >= 6) return json({ ...sameAnswer, retryInSeconds: 600 })

    const { data: recent } = await supabase
      .from('login_codes').select('created_at')
      .eq('phone', phone).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (recent) {
      const age = (Date.now() - new Date((recent as { created_at: string }).created_at).getTime()) / 1000
      // Cheap throttle. Without it this is a free SMS cannon pointed at any
      // number we hold, billed to us.
      if (age < RESEND_COOLDOWN_SECONDS) {
        return json({ ...sameAnswer, retryInSeconds: Math.ceil(RESEND_COOLDOWN_SECONDS - age) })
      }
    }

    const code = generateCode()
    await supabase.from('login_codes').insert({
      phone,
      code_hash: await sha256Hex(code),
      business_id: (listings ?? []).some(d => d.id === (match as { id: string }).id)
        ? (match as { id: string }).id : null,
      expires_at: new Date(Date.now() + CODE_TTL_MINUTES * 60_000).toISOString(),
    })

    // Sandbox QA test numbers: nothing is sent, the code goes to the screen.
    if (isTestNumber(phone)) return json({ ...sameAnswer, devCode: code, delivered: false })

    const result = await sendCode(phone, code)

    // The one place this endpoint stops answering identically. With no SMS
    // fallback, a number that is not on WhatsApp can never log in, and "a code
    // is on its way" would leave them waiting for something that will never
    // arrive. Saying so does tell a prober that this number is registered —
    // accepted deliberately, and narrowed to numbers that already matched a
    // listing AND that WhatsApp positively rejected.
    if (result.unreachable) {
      return json({ error: 'WHATSAPP_UNREACHABLE' }, 422)
    }

    // Sandbox convenience only, and gated on an env var that production must
    // never carry: returns the code so the flow is testable before Meta or
    // AISensy exist. Guarded again by refusing when a provider IS live.
    const echo = Deno.env.get('CLINIC_OTP_ECHO') === 'true' && !result.sent
    if (echo) return json({ ...sameAnswer, devCode: code, delivered: false })

    // Nothing was delivered and nothing is on screen. Saying "a code is on its
    // way" here is simply false, and it costs the business ten minutes of
    // waiting before they conclude something is broken. The distinction matters
    // to whoever reads the report: unconfigured is our outage, a failed send
    // might be transient.
    if (!result.sent) {
      console.error(
        result.unconfigured
          ? 'clinic-otp: no messaging provider configured — login code generated but not sent'
          : 'clinic-otp: every configured provider refused the send',
      )
      return json({ error: result.unconfigured ? 'DELIVERY_UNAVAILABLE' : 'DELIVERY_FAILED' }, 502)
    }

    return json(sameAnswer)
  }

  // ── verify ───────────────────────────────────────────────────────────────
  if (body.action === 'verify') {
    const code = String(body.code ?? '').replace(/\D/g, '')
    if (code.length !== 6) return json({ error: 'Enter the 6-digit code.' }, 400)

    const { data: row } = await supabase
      .from('login_codes').select('*')
      .eq('phone', phone).is('consumed_at', null)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()

    const rec = row as {
      id: string; code_hash: string; business_id: string | null
      expires_at: string; attempts: number
    } | null

    if (!rec) return json({ error: 'That code has expired. Ask for a new one.' }, 400)
    if (new Date(rec.expires_at) < new Date()) {
      return json({ error: 'That code has expired. Ask for a new one.' }, 400)
    }
    // SECURITY (audit H3): claim one attempt atomically BEFORE comparing, so parallel guesses
    // cannot all see attempts=0. No attempt left: burn the code.
    const { data: claimed } = await supabase.rpc('sehat_otp_claim_attempt', { p_table: 'login_codes', p_id: rec.id, p_max: MAX_ATTEMPTS })
    if (claimed === null || claimed === undefined) {
      await supabase.from('login_codes').update({ consumed_at: new Date().toISOString() }).eq('id', rec.id)
      return json({ error: 'Too many wrong tries. Ask for a new code.' }, 429)
    }
    if (!timingSafeEqual(await sha256Hex(code), rec.code_hash)) {
      return json({ error: 'That code is not right.' }, 400)
    }

    // Single use, consumed before the session is minted so a replay of the same
    // request cannot produce a second login.
    await supabase.from('login_codes').update({ consumed_at: new Date().toISOString() }).eq('id', rec.id)

    // The auth user's email is internal plumbing — RLS matches on auth_uid now,
    // not on this. It exists because Supabase needs an identifier to hang a
    // session off, and phone auth would require an SMS provider configured at
    // the project level, which is a separate dependency.
    const syntheticEmail = `${phone}@wa.sehatsandhi.in`

    // Everything on this number, so one login reaches all of it. Read before the
    // user is resolved: the auth_uid already on these rows is how a returning
    // clinic — or doctor — is recognised.
    const [{ data: allBiz }, { data: allPeople }] = await Promise.all([
      supabase.from('businesses').select('id, phone, email, auth_uid').not('phone', 'is', null),
      supabase.from('practitioners').select('id, phone, email, auth_uid').not('phone', 'is', null),
    ])
    const ours = (allBiz ?? []).filter(d => normalisePhone(String(d.phone)) === phone)
    const oursPeople = (allPeople ?? []).filter(d => normalisePhone(String(d.phone)) === phone)
    const mine = ours.map(d => d.id)
    const minePeople = oursPeople.map(d => d.id)

    // auth_uid is deliberately not unique (0024) — one number may own a clinic and
    // a pharmacy — so take the first non-null rather than expecting a single row.
    // A doctor whose only row is a practitioner is recognised the same way.
    let userId: string | null =
      (ours.find(d => d.auth_uid) as { auth_uid?: string } | undefined)?.auth_uid
      ?? (oursPeople.find(d => d.auth_uid) as { auth_uid?: string } | undefined)?.auth_uid
      ?? null

    // Not linked yet, but registered with an email: that address's login, the
    // same one an emailed code would sign into. Without this, the first WhatsApp
    // login made a separate phone-number account and moved the listing onto it,
    // away from the email login.
    if (!userId) {
      const registered = [...ours, ...oursPeople]
        .map(d => String((d as { email?: string | null }).email ?? '').trim().toLowerCase())
        .find(e => e)
      if (registered) userId = await ensureLoginFor(supabase, registered)
    }

    if (!userId) {
      const { data: created } = await supabase.auth.admin.createUser({
        email: syntheticEmail, email_confirm: true, user_metadata: { phone, via: 'clinic-otp' },
      })
      userId = created?.user?.id ?? null
    }

    // No auth_uid on any listing and createUser refused: the auth user exists but
    // nothing points at it — a clinic that logged in before 0024 linked listings,
    // or a row whose auth_uid was cleared by the on-delete-set-null FK. The
    // synthetic email is derived from the phone, so generateLink below finds them
    // by email regardless; it is the id we cannot get that way. Listing every auth
    // user to search for it does not scale, and used to cap this at 200 accounts.
    if (!userId) {
      const { data: link } = await supabase.auth.admin.generateLink({
        type: 'magiclink', email: syntheticEmail,
      })
      userId = link?.user?.id ?? null
    }

    if (!userId) return json({ error: 'Could not start your session. Please try again.' }, 500)

    // Re-link on every login, not just the first: it repairs the rows above and
    // picks up listings registered on this number since last time.
    if (mine.length) await supabase.from('businesses').update({ auth_uid: userId }).in('id', mine)
    if (minePeople.length) await supabase.from('practitioners').update({ auth_uid: userId }).in('id', minePeople)

    // A magic-link token the browser exchanges for a real session. Supabase has
    // no "mint a session" admin call; this is the supported way. It must name
    // the login's own address: the synthetic one would sign an email user into a
    // different, empty account. generateLink sends nothing, so this works when
    // email delivery is down — which is the point of offering WhatsApp.
    const { data: owner } = await supabase.auth.admin.getUserById(userId)
    const { data: link, error: linkErr } = await supabase.auth.admin.generateLink({
      type: 'magiclink', email: owner?.user?.email ?? syntheticEmail,
    })
    if (linkErr || !link?.properties?.hashed_token) {
      return json({ error: 'Could not start your session. Please try again.' }, 500)
    }

    return json({
      ok: true,
      tokenHash: link.properties.hashed_token,
      listings: mine.length,
    })
  }

  return json({ error: 'unknown action' }, 400)
})
