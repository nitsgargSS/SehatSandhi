// event-question — a question sent from an attendee's phone during the doctors' meet (0370).
//
// Public, no session (deploy --no-verify-jwt). The row is written with the service key; nobody can read the
// table. An admin decides which questions go on the big screen.
// ABUSE: honeypot; 10 questions an hour per address, 400 an hour overall; 400 characters at most.
//
// POST { question, name?, website? (honeypot) } → { ok: true } | { ok: false, error }

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'
import { clientIp } from '../_shared/clientIp.ts'

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  let b: Record<string, unknown>
  try { b = await req.json() } catch { return json({ ok: false, error: 'Could not read the question.' }, 400) }
  if (clean(b.website, 100)) return json({ ok: true })
  const question = clean(b.question, 400)
  if (question.length < 3) return json({ ok: false, error: 'Please type your question.' }, 400)
  const name = clean(b.name, 60)

  const url = Deno.env.get('SUPABASE_URL')!
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const ip = clientIp(req)
  const [a, c] = await Promise.all([
    db.rpc('sehat_rate_hit', { p_key: `meetq:ip:${ip}`, p_limit: 10, p_window_seconds: 3600 }),
    db.rpc('sehat_rate_hit', { p_key: 'meetq:all', p_limit: 400, p_window_seconds: 3600 }),
  ])
  if (a.data === false || c.data === false) return json({ ok: false, error: 'Too many questions just now. Please try again in a little while.' }, 429)

  const { error } = await db.from('event_questions').insert({ event: 'doctors-meet', name: name || null, question, ip_hash: ip ? await sha256(`${url}|meetq|${ip}`) : null })
  if (error) { console.error('event-question', error.message); return json({ ok: false, error: 'We could not save this just now. Please try again.' }, 500) }
  return json({ ok: true })
})
