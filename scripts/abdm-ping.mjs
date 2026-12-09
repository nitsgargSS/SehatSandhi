// abdm-ping — asks the DEPLOYED sandbox abdm-gateway whether the ABDM credentials work.
// Signs in as the QA admin (sandbox only), calls the admin-only 'ping' and 'certificate' actions,
// and prints what ABDM answered. Prints no token and no secret.
//   node scripts/abdm-ping.mjs
import dotenv from 'dotenv'
const e1 = dotenv.config({ path: '.env', quiet: true }).parsed ?? {}
dotenv.config({ path: '.env.supabase', quiet: true })
const url = process.env.SANDBOX_SUPABASE_URL, anon = e1.VITE_SANDBOX_SUPABASE_ANON_KEY, pw = process.env.QA_PASSWORD
if (!url?.includes('xmsycnlztqmyvtcyxkmg') || !anon || !pw) throw new Error('needs the sandbox project, its anon key and QA_PASSWORD')
const s = await fetch(`${url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'qa-admin@sehatsandhi.test', password: pw }) }).then(r => r.json())
if (!s.access_token) throw new Error('admin sign-in failed')
const call = async (body) => {
  const r = await fetch(`${url}/functions/v1/abdm-gateway`, { method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${s.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => ({})) }
}
const health = await fetch(`${url}/functions/v1/abdm-gateway/health`, { headers: { apikey: anon } })
console.log('health      ', health.status, JSON.stringify(await health.json().catch(() => ({}))))
const ping = await call({ action: 'ping' }); console.log('ping        ', ping.status, JSON.stringify(ping.body))
const cert = await call({ action: 'certificate' }); console.log('certificate ', cert.status, JSON.stringify(cert.body))
