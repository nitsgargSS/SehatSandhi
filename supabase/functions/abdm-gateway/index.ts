// abdm-gateway — Sehatsandhi's side of the ABDM gateway (M1 now; M2 and M3 later).
//
// Two kinds of caller, told apart by the route:
//   • ABDM's gateway, calling back under this URL (no Supabase login):
//       POST /api/v3/hip/patient/share   Scan & Share (built later: answers 501 until then)
//   • Sehatsandhi staff, from the app (a signed-in session; actions below):
//       { action: 'ping' }               are the credentials accepted? (Sehatsandhi admin only)
//       { action: 'certificate' }        can we load ABDM's public key? (admin only)
//
// Deploy with --no-verify-jwt: ABDM's callbacks carry no Supabase token. Every
// staff action checks the caller itself. Nothing here returns or logs a token,
// a secret or a patient identifier.
//
// The callback URL given to the portal is
//   https://<project>.supabase.co/functions/v1/abdm-gateway

import { corsHeaders, json } from '../_shared/cors.ts'
import { caller } from '../_shared/caller.ts'
import { checkSession, abdmPublicKey, config, isConfigured } from '../_shared/abdm/client.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const path = new URL(req.url).pathname.replace(/^\/(functions\/v1\/)?abdm-gateway/, '') || '/'

  // Open: is this deployed and configured? (The portal and monitors can hit it.)
  if (req.method === 'GET' && (path === '/' || path === '/health')) {
    return json({ ok: true, service: 'abdm-gateway', configured: isConfigured() })
  }

  // ── ABDM calling back ──
  if (path.startsWith('/api/v3/hip/')) {
    // Scan & Share and the M2 callbacks are built in later steps. Say so rather than acknowledge what we did not do.
    return json({ error: 'not_implemented', message: 'This callback is not built yet.' }, 501)
  }

  // ── Staff actions ──
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
  const who = caller(req)
  if (!who) return json({ error: 'Please sign in.' }, 401)
  const { data: isAdmin } = await who.asCaller.rpc('sehat_is_admin')
  if (!who.isServiceRole && isAdmin !== true) return json({ error: 'Admins only.' }, 403)

  let body: { action?: unknown } = {}
  try { body = await req.json() } catch { return json({ error: 'invalid JSON' }, 400) }

  if (body.action === 'ping') {
    const c = config()
    return json({ configured: isConfigured(), gateway: c.gateway, abha: c.abha, cmId: c.cmId, session: await checkSession() })
  }
  if (body.action === 'certificate') {
    try {
      const key = await abdmPublicKey()
      const alg = key.algorithm as RsaHashedKeyAlgorithm
      return json({ ok: true, algorithm: alg.name, hash: (alg.hash as { name: string }).name, modulusBits: alg.modulusLength })
    } catch (e) { return json({ ok: false, error: (e as Error).message }) }
  }
  return json({ error: 'unknown action' }, 400)
})
