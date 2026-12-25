// sandbox-email-code — SANDBOX QA ONLY: the signup email code for an autofill
// address, shown on screen. Those addresses have no inbox, so the code Supabase
// emails can never arrive.
//
// Deploy to the sandbox project and nowhere else. Three guards: never on the
// production project; only where OTP_TEST_PREFIXES is set (as for the on-screen
// phone codes, see _shared/testNumbers.ts); and only for the exact address
// shape the autofill button makes. The last one matters most: without it this
// would hand anyone a login for any account, the QA admin included.
//
// Request: { email }   Response: { ok: true, devCode }
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, OTP_TEST_PREFIXES

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders, json } from '../_shared/cors.ts'

const PRODUCTION_REF = 'tbmlhawtnrvvnemcljma'
const AUTOFILL_EMAIL = /^sandbox\+\d+@sehatsandhi\.test$/

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  const url = Deno.env.get('SUPABASE_URL')!
  if (url.includes(PRODUCTION_REF) || !Deno.env.get('OTP_TEST_PREFIXES')) {
    return json({ error: 'not available on this project' }, 403)
  }

  let email = ''
  try {
    const body = await req.json()
    email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  } catch { return json({ error: 'invalid JSON' }, 400) }
  if (!AUTOFILL_EMAIL.test(email)) return json({ error: 'only for autofill test addresses' }, 403)

  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  // Fails when the login already exists, which is fine.
  await db.auth.admin.createUser({ email, email_confirm: true })
  const { data, error } = await db.auth.admin.generateLink({ type: 'magiclink', email })
  const devCode = data?.properties?.email_otp
  if (error || !devCode) return json({ error: error?.message ?? 'no code' }, 500)
  return json({ ok: true, devCode })
})
