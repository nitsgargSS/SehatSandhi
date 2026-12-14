// event-register — the doctors' meet registration and survey (0367).
//
// Called from the public /meet page by anyone (no session). Deploy with --no-verify-jwt.
// The row is written with the service key; the table cannot be read by anyone else.
//
// ABUSE: a honeypot field; at most 15 submissions per address an hour and 600 an hour overall
// (sehat_rate_hit); every text is length-limited and stored as text, never rendered as HTML here.
// Filling the form again with the same mobile updates that doctor's row.
//
// POST { event?, name, phone, email?, speciality?, clinic_name?, city?, doctors?, staff?, beds?,
//        current_system?, system_name?, years_using?, rate_ease|speed|support|price?, gaps?[],
//        attending? 'yes'|'maybe'|'no', guests? (0-20), source? (the ?ref= tag),
//        gaps_other?, wishes?, marketing_channels?[], marketing_tool?, marketing_wish?, interests?[], question?, consent: true, lang?, website? (honeypot) }
//   → { ok: true }  |  { ok: false, error }

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'
import { clientIp } from '../_shared/clientIp.ts'

// The first group are the solutions the form offers; the rest are older answers still accepted.
const GAPS = ['found', 'referral', 'places', 'sections', 'international', 'whatsapp', 'records', 'abha', 'queue', 'billing', 'followup', 'pharmacy', 'lab', 'reach', 'reports', 'staff', 'other']
const INTERESTS = ['demo', 'free_month', 'quote', 'abha_updates', 'setup_for_me']
const CHANNELS = ['website', 'google', 'social', 'whatsapp', 'listing', 'ads', 'none']
const SYSTEMS = ['none', 'paper', 'software', 'partial', 'other']
const EVENTS = new Set(['doctors-meet'])

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const longText = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const int = (v: unknown, lo: number, hi: number): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null
}
const pick = (v: unknown, allowed: string[]) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && allowed.includes(x)))] : [])
function normalisePhone(raw: string): string | null {
  const d = raw.replace(/\D/g, '').replace(/^0+/, '')
  const ten = d.length === 12 && d.startsWith('91') ? d.slice(2) : d
  return /^[6-9]\d{9}$/.test(ten) ? `91${ten}` : null
}
async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  let b: Record<string, unknown>
  try { b = await req.json() } catch { return json({ ok: false, error: 'Could not read the form.' }, 400) }

  if (clean(b.website, 200)) return json({ ok: true })           // a bot filled the hidden field

  const event = EVENTS.has(clean(b.event, 40)) ? clean(b.event, 40) : 'doctors-meet'
  const name = clean(b.name, 100)
  const phone = normalisePhone(clean(b.phone, 20))
  const email = clean(b.email, 200).toLowerCase()
  if (name.length < 2) return json({ ok: false, error: 'Please tell us your name.' }, 400)
  if (!phone) return json({ ok: false, error: 'Please give a 10-digit Indian mobile number.' }, 400)
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ ok: false, error: 'That email address does not look right.' }, 400)
  if (b.consent !== true) return json({ ok: false, error: 'Please tick the box to let us contact you.' }, 400)

  const url = Deno.env.get('SUPABASE_URL')!
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const ip = clientIp(req)
  const [okIp, okAll] = await Promise.all([
    db.rpc('sehat_rate_hit', { p_key: `meet:ip:${ip}`, p_limit: 15, p_window_seconds: 3600 }),
    db.rpc('sehat_rate_hit', { p_key: 'meet:all', p_limit: 600, p_window_seconds: 3600 }),
  ])
  if (okIp.data === false || okAll.data === false) return json({ ok: false, error: 'Too many submissions. Please try again in a little while.' }, 429)

  const sys = clean(b.current_system, 10)
  const row = {
    event, name, phone,
    email: email || null,
    speciality: clean(b.speciality, 80) || null,
    clinic_name: clean(b.clinic_name, 120) || null,
    city: clean(b.city, 80) || null,
    doctors: int(b.doctors, 0, 500), staff: int(b.staff, 0, 5000), beds: int(b.beds, 0, 5000),
    current_system: SYSTEMS.includes(sys) ? sys : null,
    system_name: clean(b.system_name, 80) || null,
    years_using: int(b.years_using, 0, 60),
    rate_ease: int(b.rate_ease, 1, 5), rate_speed: int(b.rate_speed, 1, 5),
    rate_support: int(b.rate_support, 1, 5), rate_price: int(b.rate_price, 1, 5),
    gaps: pick(b.gaps, GAPS), gaps_other: clean(b.gaps_other, 200) || null,
    attending: ['yes', 'maybe', 'no'].includes(clean(b.attending, 8)) ? clean(b.attending, 8) : null,
    guests: int(b.guests, 0, 20),
    source: clean(b.source, 40).toLowerCase().replace(/[^a-z0-9_-]/g, '') || null,
    wishes: longText(b.wishes, 1500) || null,
    marketing_channels: pick(b.marketing_channels, CHANNELS),
    marketing_tool: clean(b.marketing_tool, 120) || null,
    marketing_wish: longText(b.marketing_wish, 600) || null,
    interests: pick(b.interests, INTERESTS),
    question: longText(b.question, 1500) || null,
    consent: true,
    lang: clean(b.lang, 5) || null,
    ip_hash: ip ? await sha256(`${url}|meet|${ip}`) : null,
    updated_at: new Date().toISOString(),
  }
  const { data: saved, error } = await db.from('event_leads').upsert(row, { onConflict: 'event,phone' }).select('demo_token').single()
  if (error) {
    console.error('event-register', error.message)
    return json({ ok: false, error: 'We could not save this just now. Please try again, or message us on WhatsApp.' }, 500)
  }
  // The doctor's own demo page (0372): a private link, no login.
  return json({ ok: true, demo: saved?.demo_token ?? null })
})
