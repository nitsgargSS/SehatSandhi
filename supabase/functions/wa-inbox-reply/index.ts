// wa-inbox-reply — an admin answers a person from the admin "WhatsApp inbox" (0379).
//
// The reply goes out from the bot number as ordinary text. WhatsApp allows that only within 24 hours of the
// person's last message to us; after that a template is needed, so this refuses and says why.
// Only an active admin (not a manager) may send; the message is kept in the thread as "Us".
//
// POST { phone, text } with the admin's session → { ok: true } | { ok: false, error }
// Deploy WITH jwt verification off is NOT needed: a signed-in admin's token is checked here against admin_users.
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, META_ACCESS_TOKEN, WA_BOT_PHONE_IDS (first id) or META_PHONE_NUMBER_ID

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'
import { graphSend } from '../_shared/whatsapp.ts'

const DAY_MS = 24 * 3600e3

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
  if (!bearer) return json({ ok: false, error: 'Please sign in.' }, 401)
  const { data: { user } } = await db.auth.getUser(bearer)
  if (!user) return json({ ok: false, error: 'Please sign in.' }, 401)
  const { data: admin } = await db.from('admin_users').select('email, is_active, role').eq('auth_uid', user.id).maybeSingle()
  if (!admin || admin.is_active === false) return json({ ok: false, error: 'Admins only.' }, 403)
  if (admin.role === 'manager') return json({ ok: false, error: 'Managers cannot reply from here.' }, 403)

  let b: Record<string, unknown>
  try { b = await req.json() } catch { return json({ ok: false, error: 'Could not read the request.' }, 400) }
  const phone = String(b.phone ?? '').replace(/\D/g, '')
  const text = String(b.text ?? '').trim().slice(0, 1000)
  if (!/^91\d{10}$/.test(phone)) return json({ ok: false, error: 'That number is not valid.' }, 400)
  if (text.length < 1) return json({ ok: false, error: 'Please type a message.' }, 400)

  const { data: th } = await db.from('wa_inbox_threads').select('last_in_at').eq('phone', phone).maybeSingle()
  if (!th) return json({ ok: false, error: 'There is no conversation with this number.' }, 404)
  if (!th.last_in_at || Date.now() - Date.parse(th.last_in_at) > DAY_MS) {
    return json({ ok: false, error: 'It has been more than 24 hours since they last wrote, so WhatsApp will not deliver a free message. Call them instead, or ask them to message us again.' }, 409)
  }

  const from = (Deno.env.get('WA_BOT_PHONE_IDS') ?? '').split(',').map(x => x.trim()).filter(Boolean)[0] || undefined
  const sent = await graphSend({ to: phone, type: 'text', text: { body: text, preview_url: false } }, from)
  if (!sent.ok) {
    console.error('wa-inbox-reply', sent.error)
    return json({ ok: false, error: 'WhatsApp did not accept the message. Please try again, or call them.' }, 502)
  }
  const now = new Date().toISOString()
  await db.from('wa_inbox_messages').insert({ phone, direction: 'out', body: text, by_admin: true })
  await db.from('wa_inbox_threads').update({ updated_at: now }).eq('phone', phone)
  return json({ ok: true })
})
