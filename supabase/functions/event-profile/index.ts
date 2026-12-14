// event-profile — a doctor adds more about their clinic from their own demo page (0374).
//
// Public, no session (deploy --no-verify-jwt). The demo link's token is the key: it names one registration and
// nothing else, and only the fields below can be changed. The mobile is never touched.
// ABUSE: 60 saves an hour per token and per address; every text is length-limited; lists are allowlisted.
//
// POST { token, ...any of: email, doctors, staff, hours, fee, services[{name,fee}], system_name, years_using,
//        rate_ease|speed|support|price, marketing_channels[], marketing_tool, marketing_wish, wishes,
//        interests[], question }  → { ok: true } | { ok: false, error }

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'
import { clientIp } from '../_shared/clientIp.ts'

const CHANNELS = ['website', 'google', 'social', 'whatsapp', 'listing', 'ads', 'none']
const INTERESTS = ['demo', 'free_month', 'quote', 'abha_updates', 'setup_for_me']
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const longText = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const int = (v: unknown, lo: number, hi: number): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null
}
const pick = (v: unknown, allowed: string[]) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && allowed.includes(x)))] : [])

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  let b: Record<string, unknown>
  try { b = await req.json() } catch { return json({ ok: false, error: 'Could not read the form.' }, 400) }
  const token = clean(b.token, 40)
  if (token.length < 16) return json({ ok: false, error: 'This link is not valid.' }, 400)

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const ip = clientIp(req)
  const [a, c] = await Promise.all([
    db.rpc('sehat_rate_hit', { p_key: `meetp:tok:${token}`, p_limit: 60, p_window_seconds: 3600 }),
    db.rpc('sehat_rate_hit', { p_key: `meetp:ip:${ip}`, p_limit: 60, p_window_seconds: 3600 }),
  ])
  if (a.data === false || c.data === false) return json({ ok: false, error: 'Too many saves just now. Please try again in a little while.' }, 429)

  const { data: lead } = await db.from('event_leads').select('id, profile').eq('demo_token', token).maybeSingle()
  if (!lead) return json({ ok: false, error: 'This link is not valid.' }, 404)

  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k)
  const set: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (has('email')) {
    const e = clean(b.email, 200).toLowerCase()
    if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return json({ ok: false, error: 'That email address does not look right.' }, 400)
    set.email = e || null
  }
  if (has('doctors')) set.doctors = int(b.doctors, 0, 500)
  if (has('staff')) set.staff = int(b.staff, 0, 5000)
  if (has('years_using')) set.years_using = int(b.years_using, 0, 60)
  for (const k of ['rate_ease', 'rate_speed', 'rate_support', 'rate_price']) if (has(k)) set[k] = int(b[k], 1, 5)
  if (has('system_name')) set.system_name = clean(b.system_name, 80) || null
  if (has('marketing_channels')) set.marketing_channels = pick(b.marketing_channels, CHANNELS)
  if (has('marketing_tool')) set.marketing_tool = clean(b.marketing_tool, 120) || null
  if (has('marketing_wish')) set.marketing_wish = longText(b.marketing_wish, 600) || null
  if (has('wishes')) set.wishes = longText(b.wishes, 1500) || null
  if (has('interests')) set.interests = pick(b.interests, INTERESTS)
  if (has('question')) set.question = longText(b.question, 1500) || null

  // Things the demo shows back as the doctor's own: hours, fee, services.
  const profile: Record<string, unknown> = { ...((lead.profile as Record<string, unknown>) ?? {}) }
  if (has('hours')) { const h = clean(b.hours, 120); if (h) profile.hours = h; else delete profile.hours }
  if (has('fee')) { const f = int(b.fee, 0, 1000000); if (f !== null) profile.fee = f; else delete profile.fee }
  if (has('services')) {
    const list = Array.isArray(b.services) ? b.services : []
    profile.services = list.slice(0, 8).map((s) => {
      const o = (s ?? {}) as Record<string, unknown>
      return { name: clean(o.name, 40), fee: int(o.fee, 0, 1000000) ?? 0 }
    }).filter((s) => s.name)
  }
  set.profile = profile

  const { error } = await db.from('event_leads').update(set).eq('id', lead.id)
  if (error) { console.error('event-profile', error.message); return json({ ok: false, error: 'We could not save this just now. Please try again.' }, 500) }
  return json({ ok: true })
})
